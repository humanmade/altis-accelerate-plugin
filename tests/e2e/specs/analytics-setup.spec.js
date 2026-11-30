const { spawnSync, execFileSync } = require( 'child_process' );
const fs = require( 'fs' );
const path = require( 'path' );

const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	CLICKHOUSE_CONTAINER,
	clickhouse,
} = require( '../utils' );

/**
 * Database the setup script runs in. It is dropped and created again for each
 * run, so the developer's own analytics database is never rebuilt.
 */
const DATABASE = 'e2e_rollup_setup';

/**
 * Rollup rows written to the developer's own database, to check the script
 * run in the test database leaves it alone.
 */
const SENTINEL_APP_ID = 'e2e-rollup-sentinel';
const SENTINEL_VIEWS = 7;

const EXTRA_APP_ID = 'e2e-rollup-extra';

const SEED_APP_ID = 'e2e-analytics-setup';
const STUB_DIR = '/tmp/e2e-stub';
const STUB_FILE = path.resolve( __dirname, '../support/clickhouse-client-stub.sh' );

const SECONDS_PER_DAY = 86400;
const SECONDS_PER_HOUR = 3600;

/**
 * Seeded events, as seconds before now and the blog they belong to. Page views
 * fall in four hours across two blogs, all inside the last 90 days.
 */
const PAGE_VIEWS = [
	[ ( 5 * SECONDS_PER_DAY ), '1' ],
	[ ( 5 * SECONDS_PER_DAY ) + 30, '1' ],
	[ ( 5 * SECONDS_PER_DAY ) + ( 2 * SECONDS_PER_HOUR ), '1' ],
	[ 20 * SECONDS_PER_DAY, '1' ],
	[ 40 * SECONDS_PER_DAY, '2' ],
	[ ( 40 * SECONDS_PER_DAY ) + 60, '2' ],
];

/**
 * Seeded `_session.stop` events with engaged milliseconds, as seconds before
 * now, blog and engaged time.
 */
const SESSION_STOPS = [
	[ 5 * SECONDS_PER_DAY, '1', 1500 ],
	[ 20 * SECONDS_PER_DAY, '1', 2500 ],
	[ 40 * SECONDS_PER_DAY, '2', 4000 ],
];

/**
 * Run a command inside the ClickHouse container.
 *
 * @param {string[]} command Command and arguments.
 * @param {string} [input] Text to pass on standard input.
 * @return {{status: number|null, output: string}} Exit status and combined output.
 */
const runInContainer = ( command, input ) => {
	const result = spawnSync( 'docker', [ 'exec', '-i', CLICKHOUSE_CONTAINER, ...command ], {
		input,
		encoding: 'utf8',
	} );
	return {
		status: result.status,
		output: `${ result.stdout }${ result.stderr }`,
	};
};

/**
 * Run the rollup setup script in the test database, optionally with the stub
 * client ahead of the real one on PATH.
 *
 * @param {string} [interrupt] Where the stub stops the run: the `daily` or `hourly` backfill part way, or `views` after the table and view file. The real client is used if left out.
 * @return {{status: number|null, output: string}} Exit status and combined output.
 */
const runSetup = interrupt => runInContainer( [
	'sh',
	'-c',
	`ANALYTICS_DATABASE=${ DATABASE } ${ interrupt ? `E2E_STUB_INTERRUPT=${ interrupt } PATH=${ STUB_DIR }:$PATH ` : '' }sh /.setup/setup-analytics-rollups.sh`,
] );

/**
 * Run a statement in the test database.
 *
 * @param {string} statement SQL with `{name:Type}` placeholders.
 * @param {Object<string, string>} [params] Placeholder values.
 * @return {Promise<string>} Response body.
 */
const query = ( statement, params ) => clickhouse( statement, params, { database: DATABASE } );

/**
 * Run a query that returns one number.
 *
 * @param {string} statement SQL with `{name:Type}` placeholders.
 * @param {Object<string, string>} [params] Placeholder values.
 * @param {Object} [options] Options for `clickhouse()`.
 * @return {Promise<number>} The number.
 */
const number = async ( statement, params, options ) => Number( await clickhouse( statement, params, options ) );

/**
 * Insert page views straight into the raw table. The materialized views copy
 * them into the rollups as they go in.
 *
 * @param {Array<[number, string]>} views Seconds before now and blog of each page view.
 */
const insertPageViews = views => query(
	`INSERT INTO analytics ( app_id, event_type, event_timestamp, attributes, endpoint_id, session_id )
	SELECT
		{app:String},
		'pageView',
		now64( 3 ) - toIntervalSecond( event.1 ),
		map( 'blogId', event.2, 'session', toString( generateUUIDv4() ), 'pageSession', toString( generateUUIDv4() ) ),
		generateUUIDv4(),
		generateUUIDv4()
	FROM ( SELECT arrayJoin( arrayZip( {ages:Array(UInt32)}, {blogs:Array(String)} ) ) AS event )`,
	{
		app: SEED_APP_ID,
		ages: `[${ views.map( ( [ age ] ) => age ).join( ',' ) }]`,
		blogs: `[${ views.map( ( [ , blog ] ) => `'${ blog }'` ).join( ',' ) }]`,
	}
);

/**
 * Seed page views and engaged time straight into the raw table.
 */
const seedEvents = async () => {
	const params = {
		app: SEED_APP_ID,
	};

	await insertPageViews( PAGE_VIEWS );

	await query(
		`INSERT INTO analytics ( app_id, event_type, event_timestamp, attributes, metrics, endpoint_id, session_id )
		SELECT
			{app:String},
			'_session.stop',
			now64( 3 ) - toIntervalSecond( event.1 ),
			map( 'blogId', event.2, 'session', toString( generateUUIDv4() ), 'pageSession', toString( generateUUIDv4() ) ),
			map( 'engaged', toFloat64( event.3 ) ),
			generateUUIDv4(),
			generateUUIDv4()
		FROM ( SELECT arrayJoin( arrayZip( {ages:Array(UInt32)}, {blogs:Array(String)}, {engaged:Array(UInt32)} ) ) AS event )`,
		{
			...params,
			ages: `[${ SESSION_STOPS.map( ( [ age ] ) => age ).join( ',' ) }]`,
			blogs: `[${ SESSION_STOPS.map( ( [ , blog ] ) => `'${ blog }'` ).join( ',' ) }]`,
			engaged: `[${ SESSION_STOPS.map( ( [ , , engaged ] ) => engaged ).join( ',' ) }]`,
		}
	);
};

/**
 * Add a rollup row for a sentinel app to each rollup table in the developer's
 * own database.
 */
const addSentinelRows = async () => {
	const params = {
		app: SENTINEL_APP_ID,
		views: String( SENTINEL_VIEWS ),
	};

	await clickhouse(
		'INSERT INTO analytics_hourly ( app_id, blog_id, hour, views ) SELECT {app:String}, \'1\', toStartOfHour( now() - INTERVAL 1 DAY ), {views:UInt64}',
		params
	);
	await clickhouse(
		'INSERT INTO analytics_daily ( app_id, blog_id, day, views ) SELECT {app:String}, \'1\', toDate( now() - INTERVAL 1 DAY ), {views:UInt64}',
		params
	);
};

/**
 * Remove the sentinel rows from the developer's own rollup tables.
 */
const removeSentinelRows = async () => {
	for ( const table of [ 'analytics_hourly', 'analytics_daily' ] ) {
		await clickhouse( `ALTER TABLE ${ table } DELETE WHERE app_id = {app:String}`, { app: SENTINEL_APP_ID } );
	}
};

/**
 * Views the sentinel app has in each rollup table of the developer's own database.
 *
 * @return {Promise<{hourly: number, daily: number}>} Sentinel views.
 */
const sentinelViews = async () => {
	const params = { app: SENTINEL_APP_ID };
	return {
		hourly: await number( 'SELECT sum( views ) FROM analytics_hourly WHERE app_id = {app:String}', params ),
		daily: await number( 'SELECT sum( views ) FROM analytics_daily WHERE app_id = {app:String}', params ),
	};
};

/**
 * Raw and rolled-up totals in the test database. Hourly totals cover the whole
 * hours after the 90 day backfill cutoff, which is where the hourly rollup is
 * complete.
 *
 * @return {Promise<Object<string, number>>} Page views and engaged time by source.
 */
const readTotals = async () => {
	const since = await number( 'SELECT toUnixTimestamp( toStartOfHour( now() - INTERVAL 90 DAY ) + INTERVAL 1 HOUR )' );
	const params = { since: String( since ) };
	const options = { database: DATABASE };

	return {
		rawViews: await number(
			'SELECT count() FROM analytics WHERE event_type = \'pageView\'',
			params,
			options
		),
		rawWindowViews: await number(
			'SELECT count() FROM analytics WHERE event_type = \'pageView\' AND event_timestamp >= toDateTime( {since:UInt32} )',
			params,
			options
		),
		rawWindowEngaged: await number(
			'SELECT sum( metrics[\'engaged\'] ) FROM analytics WHERE event_type = \'_session.stop\' AND metrics[\'engaged\'] > 0 AND event_timestamp >= toDateTime( {since:UInt32} )',
			params,
			options
		),
		hourlyViews: await number(
			'SELECT sum( views ) FROM analytics_hourly WHERE hour >= toDateTime( {since:UInt32} )',
			params,
			options
		),
		hourlyEngaged: await number(
			'SELECT sum( engaged_ms ) FROM analytics_hourly WHERE hour >= toDateTime( {since:UInt32} )',
			params,
			options
		),
		dailyViews: await number( 'SELECT sum( views ) FROM analytics_daily', {}, options ),
	};
};

/**
 * Check the rollups hold the same page views and engaged time as the raw
 * events, which are the seeded ones and any page views added since.
 *
 * @param {number} [extraViews] Page views added to the seeded ones.
 */
const expectRollupsToAgree = async ( extraViews = 0 ) => {
	const totals = await readTotals();

	expect( totals.rawWindowViews ).toBe( PAGE_VIEWS.length + extraViews );
	expect( totals.rawWindowEngaged ).toBe( SESSION_STOPS.reduce( ( sum, [ , , engaged ] ) => sum + engaged, 0 ) );
	expect( totals.hourlyViews ).toBe( totals.rawWindowViews );
	expect( totals.hourlyEngaged ).toBe( totals.rawWindowEngaged );
	expect( totals.dailyViews ).toBe( totals.rawViews );
};

/**
 * Number of marker rows in the test database.
 *
 * @param {string} state Marker state, `started` or `completed`.
 * @param {string} [rollup] Rollup name, `daily` or `hourly`. All rollups if left out.
 * @return {Promise<number>} Marker count.
 */
const markerCount = ( state, rollup = '' ) => number(
	'SELECT count() FROM analytics_rollup_markers WHERE state = {state:String} AND ( {rollup:String} = \'\' OR rollup = {rollup:String} )',
	{
		state,
		rollup,
	},
	{ database: DATABASE }
);

/**
 * Delete all markers, so the next setup run has to decide what to do with each rollup.
 */
const clearMarkers = async () => {
	await query( 'ALTER TABLE analytics_rollup_markers DELETE WHERE 1' );
	expect( await markerCount( 'started' ) + await markerCount( 'completed' ) ).toBe( 0 );
};

/**
 * Number of rows the extra hourly row added by `addExtraHourlyRow()` has.
 *
 * @return {Promise<number>} Row count.
 */
const extraHourlyRows = () => number(
	'SELECT count() FROM analytics_hourly WHERE app_id = {app:String}',
	{ app: EXTRA_APP_ID },
	{ database: DATABASE }
);

/**
 * Add an hourly rollup row that has no raw events behind it, which a rebuild
 * of the hourly rollup would remove.
 */
const addExtraHourlyRow = () => query(
	'INSERT INTO analytics_hourly ( app_id, blog_id, hour, views ) SELECT {app:String}, \'1\', toStartOfHour( now() - INTERVAL 2 DAY ), 5',
	{ app: EXTRA_APP_ID }
);

test.describe( 'Analytics rollup setup', () => {
	test.describe.configure( { mode: 'serial' } );

	// Page views added to the seeded ones by tests.
	let addedViews = 0;

	test.beforeAll( async () => {
		await clickhouse( `DROP DATABASE IF EXISTS ${ DATABASE }` );
		await clickhouse( `CREATE DATABASE ${ DATABASE }` );

		const table = runInContainer( [ 'clickhouse-client', '--database', DATABASE, '--queries-file', '/.setup/create-analytics-table.sql' ] );
		expect( table.status, table.output ).toBe( 0 );
		const setup = runSetup();
		expect( setup.status, setup.output ).toBe( 0 );

		await seedEvents();

		// The views write to the rollups in the test database, not the developer's own.
		expect( await number( 'SELECT sum( views ) FROM analytics_hourly', {}, { database: DATABASE } ) ).toBe( PAGE_VIEWS.length );
		for ( const table of [ 'analytics_hourly', 'analytics_daily' ] ) {
			expect( await number( `SELECT count() FROM ${ table } WHERE app_id = {app:String}`, { app: SEED_APP_ID } ) ).toBe( 0 );
		}

		await removeSentinelRows();
		await addSentinelRows();
		expect( await sentinelViews() ).toEqual( {
			hourly: SENTINEL_VIEWS,
			daily: SENTINEL_VIEWS,
		} );

		runInContainer( [ 'mkdir', '-p', STUB_DIR ] );
		runInContainer( [ 'sh', '-c', `cat > ${ STUB_DIR }/clickhouse-client && chmod +x ${ STUB_DIR }/clickhouse-client` ], fs.readFileSync( STUB_FILE ) );
	} );

	test.afterAll( async () => {
		// Every step runs, and the first failure is reported at the end.
		const failures = [];
		const attempt = async step => {
			try {
				await step();
			} catch ( error ) {
				failures.push( error );
			}
		};

		await attempt( () => execFileSync( 'docker', [ 'exec', CLICKHOUSE_CONTAINER, 'rm', '-rf', STUB_DIR ] ) );
		await attempt( () => clickhouse( `DROP DATABASE IF EXISTS ${ DATABASE }` ) );
		await attempt( removeSentinelRows );

		if ( failures.length ) {
			throw failures[ 0 ];
		}
	} );

	test( 'a rebuild that stops part way leaves a started marker and no completed one', async () => {
		await clearMarkers();
		await query( 'TRUNCATE TABLE analytics_daily' );
		await query( 'TRUNCATE TABLE analytics_hourly' );

		const { status, output } = runSetup( 'hourly' );
		expect( status, output ).not.toBe( 0 );
		expect( output ).toContain( 'stopped at hourly' );

		// The daily rollup finished and the hourly rollup only has its page views.
		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'started', 'hourly' ) ).toBe( 1 );
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 0 );
		const totals = await readTotals();
		expect( totals.hourlyViews ).toBe( totals.rawWindowViews );
		expect( totals.hourlyEngaged ).toBeLessThan( totals.rawWindowEngaged );

		// The developer's own database was not touched.
		expect( await sentinelViews() ).toEqual( {
			hourly: SENTINEL_VIEWS,
			daily: SENTINEL_VIEWS,
		} );
	} );

	test( 'the next run finishes the rebuild', async () => {
		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		await expectRollupsToAgree();
	} );

	test( 'a run after that leaves the rollups and markers as they are', async () => {
		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		expect( await markerCount( 'started' ) ).toBe( 2 );
		await expectRollupsToAgree();
	} );

	test( 'a rollup filled before markers existed is adopted, not rebuilt', async () => {
		await clearMarkers();
		await addExtraHourlyRow();

		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await extraHourlyRows() ).toBe( 1 );
		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		expect( await markerCount( 'started' ) ).toBe( 0 );
	} );

	test( 'an empty rollup without markers is rebuilt', async () => {
		await clearMarkers();
		await query( 'TRUNCATE TABLE analytics_daily' );

		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'started', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'started', 'hourly' ) ).toBe( 0 );
		const totals = await readTotals();
		expect( totals.dailyViews ).toBe( totals.rawViews );
		expect( totals.dailyViews ).toBe( PAGE_VIEWS.length );
		expect( await extraHourlyRows() ).toBe( 1 );
	} );

	/**
	 * Start from a database with no rollup tables, views or markers, stop a
	 * setup run part way, let a page view reach the new hourly table through
	 * its view, and check the next run rebuilds both rollups.
	 *
	 * @param {string} interrupt Where the stub stops the first run, `daily` or `views`.
	 */
	const expectStoppedRunToBeFinished = async interrupt => {
		for ( const view of [ 'analytics_daily_mv', 'analytics_hourly_mv', 'analytics_hourly_engaged_mv' ] ) {
			await query( `DROP VIEW IF EXISTS ${ view }` );
		}
		for ( const table of [ 'analytics_daily', 'analytics_hourly', 'analytics_rollup_markers' ] ) {
			await query( `DROP TABLE IF EXISTS ${ table }` );
		}

		const stopped = runSetup( interrupt );
		expect( stopped.status, stopped.output ).not.toBe( 0 );
		expect( stopped.output ).toContain( `stopped at ${ interrupt }` );

		// A page view reaches the new hourly table through its view before the next run.
		await insertPageViews( [ [ 60, '1' ] ] );
		addedViews++;
		expect( await number( 'SELECT sum( views ) FROM analytics_hourly', {}, { database: DATABASE } ) ).toBe( 1 );

		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await markerCount( 'completed', 'daily' ) ).toBe( 1 );
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		await expectRollupsToAgree( addedViews );
	};

	test( 'a run stopped during the daily backfill of new rollup tables is finished by the next run', async () => {
		await expectStoppedRunToBeFinished( 'daily' );
	} );

	test( 'a run stopped after creating new rollup tables is finished by the next run', async () => {
		await expectStoppedRunToBeFinished( 'views' );
	} );

	test( 'a rollup table dropped after a completed run is rebuilt', async () => {
		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		for ( const view of [ 'analytics_hourly_mv', 'analytics_hourly_engaged_mv' ] ) {
			await query( `DROP VIEW IF EXISTS ${ view }` );
		}
		await query( 'DROP TABLE IF EXISTS analytics_hourly' );

		const { status, output } = runSetup();
		expect( status, output ).toBe( 0 );

		expect( await markerCount( 'completed', 'hourly' ) ).toBe( 1 );
		await expectRollupsToAgree( addedViews );
	} );
} );
