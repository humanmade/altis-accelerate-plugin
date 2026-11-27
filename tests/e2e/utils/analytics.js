const { execFileSync } = require( 'child_process' );
const path = require( 'path' );

const { WORDPRESS_CONTAINER } = require( './site' );

/**
 * Value of the `e2e_seed` event attribute on every seeded event. Cleanup only
 * removes events that carry it.
 */
const SEED_MARKER = 'e2e-analytics-screens';

/**
 * ClickHouse HTTP endpoint published by docker-compose.yml, with the default
 * user that the local stack uses.
 */
const CLICKHOUSE_URL = 'http://localhost:8123/';

const ENV_FILE = path.resolve( __dirname, '../../../.wp-env' );
const DOCKER_NETWORK = 'accelerate_default';
const PHP_VERSION = process.env.PHP_VERSION || '8.4';

const SECONDS_PER_DAY = 86400;

/**
 * Seed events are sent at 12:00 UTC on each seeded day. Each batch spans one
 * minute, and the engaged time of its page views ends well inside the hour, so
 * a batch only ever touches its own hour of the hourly rollup.
 */
const SEED_HOUR_UTC = 12;
const BATCH_SECONDS = 59;

const REFERRER_URL = 'https://referrer.example.com/e2e-analytics';
const UTM_CAMPAIGN = 'e2e-spring-sale';

/**
 * Posts to create and the events to send for each, as days before today.
 *
 * Alpha leads the 7 and 90 day periods, Bravo leads the 30 day period and
 * Charlie only has views in the 90 day period. The block gets block views.
 * Alpha's page views on day 3 come from the referrer and the campaign. Every
 * batch is its own visitor.
 */
const SEED_POSTS = {
	alpha: {
		title: 'E2E Analytics Alpha',
		type: 'post',
		batches: [
			{
				daysAgo: 3,
				count: 5,
				referer: REFERRER_URL,
				campaign: UTM_CAMPAIGN,
			},
			{
				daysAgo: 20,
				count: 1,
			},
			{
				daysAgo: 45,
				count: 5,
			},
		],
	},
	bravo: {
		title: 'E2E Analytics Bravo',
		type: 'page',
		batches: [
			{
				daysAgo: 3,
				count: 2,
			},
			{
				daysAgo: 20,
				count: 7,
			},
		],
	},
	charlie: {
		title: 'E2E Analytics Charlie',
		type: 'post',
		batches: [
			{
				daysAgo: 45,
				count: 4,
			},
		],
	},
	block: {
		title: 'E2E Analytics Block',
		type: 'wp_block',
		batches: [
			{
				daysAgo: 3,
				count: 3,
			},
		],
	},
};

const REST_ROUTES = {
	post: '/wp/v2/posts',
	page: '/wp/v2/pages',
	wp_block: '/wp/v2/blocks',
};

/**
 * Epoch seconds of the seed time on a day before today, in UTC.
 *
 * @param {number} daysAgo Days before today.
 * @return {number} Epoch seconds.
 */
const seedTimestamp = daysAgo => {
	const today = Math.floor( Date.now() / 1000 / SECONDS_PER_DAY ) * SECONDS_PER_DAY;
	return today - ( daysAgo * SECONDS_PER_DAY ) + ( SEED_HOUR_UTC * 3600 );
};

/**
 * Number of views each seeded post has in the last `days` days.
 *
 * @param {string} key Key in SEED_POSTS.
 * @param {number} days Length of the period in days.
 * @return {number} View count.
 */
const seededViews = ( key, days ) => SEED_POSTS[ key ].batches
	.filter( ( { daysAgo } ) => daysAgo < days )
	.reduce( ( total, { count } ) => total + count, 0 );

/**
 * Run PHP through `wp eval` in a throwaway container on the stack's network,
 * set up like `composer cli-no-tty`. Values reach the code as environment
 * variables.
 *
 * @param {string} code PHP code.
 * @param {Object<string, string>} [env] Environment variables to pass in.
 * @return {string} Standard output.
 */
const wpEval = ( code, env = {} ) => execFileSync( 'docker', [
	'run',
	'--rm',
	'--user',
	'33:33',
	'-e',
	'HOME=/tmp',
	...Object.entries( env ).flatMap( ( [ name, value ] ) => [ '-e', `${ name }=${ value }` ] ),
	'--volumes-from',
	WORDPRESS_CONTAINER,
	'--env-file',
	ENV_FILE,
	'--network',
	DOCKER_NETWORK,
	`wordpress:cli-php${ PHP_VERSION }`,
	'wp',
	'eval',
	code,
], { encoding: 'utf8' } );

/**
 * Run a ClickHouse statement. Values go in as typed placeholders
 * (`{name:Type}`), never into the query text.
 *
 * @param {string} query SQL with `{name:Type}` placeholders.
 * @param {Object<string, string>} [params] Placeholder values.
 * @param {Object} [options] Options.
 * @param {string} [options.database] Database to run in, instead of the default one.
 * @return {Promise<string>} Response body.
 */
const clickhouse = async ( query, params = {}, { database } = {} ) => {
	const url = new URL( CLICKHOUSE_URL );
	if ( database ) {
		url.searchParams.set( 'database', database );
	}
	Object.entries( params ).forEach( ( [ name, value ] ) => url.searchParams.set( `param_${ name }`, value ) );
	url.searchParams.set( 'mutations_sync', '2' );

	const response = await fetch( url, {
		method: 'POST',
		// A kept-alive connection can be closed by the server while the seeding step is running.
		headers: { Connection: 'close' },
		body: query,
	} );
	const body = await response.text();
	if ( ! response.ok ) {
		throw new Error( `ClickHouse query failed (${ response.status }): ${ body }` );
	}
	return body;
};

/**
 * Remove every seeded event, including any left by an earlier run that was
 * stopped part way. The rollup tables are fed by materialized views and have
 * no marker, so the app, blog and hour (or day) groups the seeded events fall
 * in are the only rollup rows touched: those rows are deleted and rebuilt from
 * the events that remain. Rollup rows for other groups are left alone. The
 * rollups are fixed before the raw events go, so a run that stops in between
 * is finished by the next one.
 */
const removeSeededAnalytics = async () => {
	const params = { marker: SEED_MARKER };

	const seeded = Number( await clickhouse(
		'SELECT count() FROM analytics WHERE attributes[\'e2e_seed\'] = {marker:String}',
		params
	) );

	if ( seeded === 0 ) {
		return;
	}

	// Groups of (app, blog, hour) and (app, blog, day) that hold seeded events.
	const seededHours = `SELECT app_id, blog_id, toUnixTimestamp( toStartOfHour( event_timestamp ) )
		FROM analytics WHERE attributes['e2e_seed'] = {marker:String}`;
	const seededDays = `SELECT app_id, blog_id, toUInt16( toDate( event_timestamp ) )
		FROM analytics WHERE attributes['e2e_seed'] = {marker:String}`;

	// analytics_hourly: delete the affected groups, then rebuild them.
	await clickhouse(
		`ALTER TABLE analytics_hourly DELETE WHERE ( app_id, blog_id, toUnixTimestamp( hour ) ) IN ( ${ seededHours } )`,
		params
	);

	await clickhouse(
		`INSERT INTO analytics_hourly ( app_id, blog_id, hour, views, unique_visitors, returning_visitors, bounce_visitors )
		SELECT
			app_id,
			blog_id,
			toStartOfHour( event_timestamp ) AS hour,
			count() AS views,
			uniqCombined64State( endpoint_id ) AS unique_visitors,
			uniqCombined64StateIf( endpoint_id, endpoint_sessions > 1 ) AS returning_visitors,
			uniqCombined64StateIf( endpoint_id, endpoint_views < 2 ) AS bounce_visitors
		FROM analytics
		WHERE event_type = 'pageView'
			AND attributes['e2e_seed'] != {marker:String}
			AND ( app_id, blog_id, toUnixTimestamp( toStartOfHour( event_timestamp ) ) ) IN ( ${ seededHours } )
		GROUP BY app_id, blog_id, hour`,
		params
	);

	await clickhouse(
		`INSERT INTO analytics_hourly ( app_id, blog_id, hour, engaged_ms, engaged_reads, engaged_sessions )
		SELECT
			app_id,
			blog_id,
			toStartOfHour( event_timestamp ) AS hour,
			sum( metrics['engaged'] ) AS engaged_ms,
			uniqCombined64State( page_session_id ) AS engaged_reads,
			uniqCombined64State( session_id ) AS engaged_sessions
		FROM analytics
		WHERE event_type = '_session.stop' AND metrics['engaged'] > 0
			AND attributes['e2e_seed'] != {marker:String}
			AND ( app_id, blog_id, toUnixTimestamp( toStartOfHour( event_timestamp ) ) ) IN ( ${ seededHours } )
		GROUP BY app_id, blog_id, hour`,
		params
	);

	// analytics_daily: same again, by day.
	await clickhouse(
		`ALTER TABLE analytics_daily DELETE WHERE ( app_id, blog_id, toUInt16( day ) ) IN ( ${ seededDays } )`,
		params
	);

	await clickhouse(
		`INSERT INTO analytics_daily
		SELECT
			app_id,
			blog_id,
			toDate( event_timestamp ) AS day,
			count() AS views,
			uniqCombined64State( endpoint_id ) AS unique_visitors,
			uniqCombined64StateIf( endpoint_id, endpoint_sessions > 1 ) AS returning_visitors,
			uniqCombined64StateIf( endpoint_id, endpoint_views < 2 ) AS bounce_visitors
		FROM analytics
		WHERE event_type = 'pageView'
			AND attributes['e2e_seed'] != {marker:String}
			AND ( app_id, blog_id, toUInt16( toDate( event_timestamp ) ) ) IN ( ${ seededDays } )
		GROUP BY app_id, blog_id, day`,
		params
	);

	await clickhouse(
		'ALTER TABLE analytics DELETE WHERE attributes[\'e2e_seed\'] = {marker:String}',
		params
	);
};

/**
 * Send batches of page views or block views with the plugin's `wp accelerate traffic-generator posts` command, which posts them to the local tracker. All views in a batch come from one visitor.
 *
 * @param {Array<{postId: number, postType: string, batch: Object}>} jobs Batches from SEED_POSTS and the post they are for.
 */
const generateTraffic = jobs => {
	const commands = jobs.map( ( { postId, postType, batch: { daysAgo, count, referer = '', campaign = '' } } ) => {
		const from = seedTimestamp( daysAgo );
		const attributes = [ `e2e_seed=${ SEED_MARKER }` ];
		if ( campaign ) {
			attributes.push( `qv_utm_campaign=${ campaign }` );
		}

		return {
			posts: String( postId ),
			post_types: postType,
			count: String( count ),
			'per-user': String( count ),
			from: `@${ from }`,
			to: `@${ from + BATCH_SECONDS }`,
			referers: referer,
			attributes: attributes.join( ',' ),
		};
	} );

	wpEval(
		'foreach ( json_decode( getenv( "E2E_TRAFFIC" ), true ) as $args ) { WP_CLI::runcommand( "accelerate traffic-generator posts " . WP_CLI\\Utils\\assoc_args_to_str( $args ) ); }',
		{ E2E_TRAFFIC: JSON.stringify( commands ) }
	);
};

/**
 * Create the seed content and send its page and block views.
 *
 * Seeded events from an earlier run are removed first, so the counts are
 * always exactly those in SEED_POSTS. Content is added to `created` as it is
 * made, so cleanup can remove it even if seeding fails part way.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object<string, {id: number, title: string, route: string}>} created Object that receives the created content by key in SEED_POSTS.
 * @return {Promise<Object<string, {id: number, title: string, route: string}>>} The `created` object.
 */
const seedAnalytics = async ( requestUtils, created ) => {
	await removeSeededAnalytics();

	const jobs = [];
	for ( const [ key, { title, type, batches } ] of Object.entries( SEED_POSTS ) ) {
		const route = REST_ROUTES[ type ];
		const { id } = await requestUtils.rest( {
			path: route,
			method: 'POST',
			data: {
				title,
				status: 'publish',
				content: '<!-- wp:paragraph --><p>Seeded for analytics screen tests.</p><!-- /wp:paragraph -->',
			},
		} );
		created[ key ] = {
			id,
			title,
			route,
		};
		batches.forEach( batch => jobs.push( {
			postId: id,
			postType: type,
			batch,
		} ) );
	}
	generateTraffic( jobs );

	return created;
};

/**
 * Wait until the number of seeded events in ClickHouse is the same on two polls
 * in a row, so events the tracker is still writing are included in cleanup.
 *
 * @param {number} [timeout] Longest time to wait, in milliseconds.
 */
const waitForSeededEventsToSettle = async ( timeout = 30000 ) => {
	const count = async () => clickhouse(
		'SELECT count() FROM analytics WHERE attributes[\'e2e_seed\'] = {marker:String}',
		{ marker: SEED_MARKER }
	);

	const deadline = Date.now() + timeout;
	let previous = await count();
	while ( Date.now() < deadline ) {
		await new Promise( resolve => setTimeout( resolve, 1000 ) );
		const current = await count();
		if ( current === previous ) {
			return;
		}
		previous = current;
	}
};

/**
 * Delete content created by `seedAnalytics` and remove all seeded events.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object<string, {id: number, route: string}>} [created] Content collected by `seedAnalytics`, if any.
 */
const cleanUpAnalytics = async ( requestUtils, created = {} ) => {
	try {
		await Promise.allSettled( Object.values( created ).map( ( { id, route } ) => requestUtils.rest( {
			path: `${ route }/${ id }`,
			method: 'DELETE',
			params: { force: true },
		} ) ) );
	} finally {
		await waitForSeededEventsToSettle();
		await removeSeededAnalytics();
	}
};

module.exports = {
	SEED_MARKER,
	SEED_POSTS,
	clickhouse,
	REFERRER_URL,
	UTM_CAMPAIGN,
	seededViews,
	seedTimestamp,
	seedAnalytics,
	cleanUpAnalytics,
	removeSeededAnalytics,
};
