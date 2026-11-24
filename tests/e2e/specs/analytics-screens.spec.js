const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	REFERRER_URL,
	UTM_CAMPAIGN,
	SEED_POSTS,
	seededViews,
	seedAnalytics,
	cleanUpAnalytics,
	removeSeededAnalytics,
} = require( '../utils' );

const REFERRER_HOST = new URL( REFERRER_URL ).host;
const SEED_TITLE_PREFIX = 'E2E Analytics';

/**
 * Periods the tests open, with the number of days each covers. Every period
 * ends today and starts at the beginning of the day `days - 1` days ago.
 */
const PERIODS = {
	week: {
		days: 7,
		dashboardTab: '7 Days',
		explorerTab: '7',
	},
	month: {
		days: 30,
		dashboardTab: '30 Days',
		explorerTab: '30',
	},
	quarter: {
		days: 90,
		dashboardTab: '90 Days',
		explorerTab: '90',
	},
};

/**
 * Page views and visitors the seed adds to a period. Every seeded batch is one
 * visitor, and only page views count, so block views are left out.
 *
 * @param {number} days Length of the period in days.
 * @return {{views: number, visitors: number}} Seeded totals.
 */
const seededTotals = days => {
	const pageKeys = Object.keys( SEED_POSTS ).filter( key => SEED_POSTS[ key ].type !== 'wp_block' );
	return {
		views: pageKeys.reduce( ( total, key ) => total + seededViews( key, days ), 0 ),
		visitors: pageKeys.reduce( ( total, key ) => total + SEED_POSTS[ key ].batches.filter( ( { daysAgo } ) => daysAgo < days ).length, 0 ),
	};
};

/**
 * Start and end of a period as the screens request them, in UTC.
 *
 * @param {number} days Length of the period in days.
 * @return {{start: string, end: string}} ISO timestamps.
 */
const periodWindow = days => {
	const now = new Date();
	const year = now.getUTCFullYear();
	const month = now.getUTCMonth();
	const day = now.getUTCDate();
	return {
		start: new Date( Date.UTC( year, month, day - ( days - 1 ) ) ).toISOString(),
		end: new Date( Date.UTC( year, month, day, 23, 59, 59, 999 ) ).toISOString(),
	};
};

/**
 * Page views and visitors for a period, as the stats endpoint reports them.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {number} days Length of the period in days.
 * @return {Promise<{views: number, visitors: number}>} Totals.
 */
const fetchTotals = async ( requestUtils, days ) => {
	const { stats } = await requestUtils.rest( {
		path: '/accelerate/v1/stats',
		params: {
			...periodWindow( days ),
			interval: 'P1D',
		},
	} );
	return {
		views: stats.summary.views,
		visitors: stats.summary.visitors,
	};
};

/**
 * Totals for each period once they have stopped changing. Page views from
 * earlier specs can reach ClickHouse after those specs end, so the totals are
 * read repeatedly until they are the same on three polls in a row.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {number[]} periodDays Length of each period in days.
 * @return {Promise<Object<number, {views: number, visitors: number}>>} Totals by period length.
 */
const fetchSettledTotals = async ( requestUtils, periodDays ) => {
	const read = async () => Object.fromEntries( await Promise.all( periodDays.map( async days => [ days, await fetchTotals( requestUtils, days ) ] ) ) );

	const deadline = Date.now() + 60000;
	let totals = await read();
	let stablePolls = 1;
	while ( stablePolls < 3 ) {
		if ( Date.now() > deadline ) {
			throw new Error( `Analytics totals were still changing after 60 seconds: ${ JSON.stringify( totals ) }` );
		}
		await new Promise( resolve => setTimeout( resolve, 2000 ) );
		const next = await read();
		stablePolls = JSON.stringify( next ) === JSON.stringify( totals ) ? stablePolls + 1 : 1;
		totals = next;
	}
	return totals;
};

/**
 * Views of each content item, by ID, as the top endpoint reports them.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {number} days Length of the period in days.
 * @return {Promise<Object<number, number>>} Views by post ID.
 */
const fetchViews = async ( requestUtils, days ) => {
	const posts = await requestUtils.rest( {
		path: '/accelerate/v1/top',
		params: {
			...periodWindow( days ),
			interval: 'P1D',
		},
	} );
	return Object.fromEntries( posts.map( ( { id, views } ) => [ id, views ] ) );
};

/**
 * Record server errors from the plugin's REST API.
 *
 * @param {import('@playwright/test').Page} page Page to watch.
 * @return {string[]} Array that receives a line for each 5xx response.
 */
const watchRestErrors = page => {
	const errors = [];
	page.on( 'response', response => {
		if ( response.status() >= 500 && decodeURIComponent( response.url() ).includes( '/accelerate/v1/' ) ) {
			errors.push( `${ response.status() } ${ response.url() }` );
		}
	} );
	return errors;
};

/**
 * Open a period on the dashboard, where it is a row of buttons.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {string} name Button label, such as "30 Days".
 */
const selectDashboardPeriod = async ( page, name ) => {
	await page.getByRole( 'button', {
		name,
		exact: true,
	} ).click();
};

/**
 * Value of a headline figure on the dashboard. The newest chart is last while
 * two are on the page during the cross fade between periods.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {string} label Figure label, such as "Page views".
 * @return {import('@playwright/test').Locator} Locator for the value.
 */
const figure = ( page, label ) => page
	.locator( '[tremor-id="tremor-raw"]' )
	.filter( { has: page.getByText( new RegExp( `^${ label }$`, 'i' ) ) } )
	.last()
	.locator( 'p.tabular-nums > span' )
	.first();

/**
 * List of ranked items in a dashboard tile.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {string} heading Tile heading, such as "Top content".
 * @return {import('@playwright/test').Locator} Locator for the tile's list items.
 */
const tileItems = ( page, heading ) => page
	.getByText( heading, { exact: true } )
	.last()
	.locator( 'xpath=ancestor::*[.//ul][1]' )
	.locator( 'li' );

/**
 * Titles and views of the seeded content with views in the dashboard's top
 * content tile. The tile also lists content without views when few items have
 * any.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @return {Promise<Array<[string, number]>>} Titles and views, in the order shown.
 */
const dashboardSeededContent = async page => tileItems( page, 'Top content' ).evaluateAll(
	( items, prefix ) => items
		.map( item => [ item.querySelector( '[title]' )?.getAttribute( 'title' ), Number( item.querySelector( '.tabular-nums' )?.textContent ) ] )
		.filter( ( [ title, views ] ) => title?.startsWith( prefix ) && views > 0 ),
	SEED_TITLE_PREFIX
);

/**
 * Titles and views of the seeded content in the Content Explorer list.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @return {Promise<Array<[string, number]>>} Titles and views, in the order shown.
 */
const explorerSeededContent = async page => page.locator( '.List tbody tr' ).evaluateAll(
	( rows, prefix ) => rows
		.map( row => [
			row.querySelector( '.record-name__title' )?.textContent,
			Number( row.querySelector( '.record-traffic__numbers .record-cell-text-pri' )?.textContent.replace( /,/g, '' ) ),
		] )
		.filter( ( [ title ] ) => title?.startsWith( prefix ) ),
	SEED_TITLE_PREFIX
);

test.describe( 'Analytics screens with seeded data', () => {
	const created = {};
	const baseline = {};
	let restErrors;

	test.beforeAll( async ( { requestUtils } ) => {
		test.setTimeout( 180000 );

		await removeSeededAnalytics();
		Object.assign( baseline, await fetchSettledTotals( requestUtils, Object.values( PERIODS ).map( ( { days } ) => days ) ) );

		await seedAnalytics( requestUtils, created );

		// Wait until the stats and top endpoints report every seeded event.
		for ( const { days } of Object.values( PERIODS ) ) {
			const expected = seededTotals( days );
			await expect.poll( () => fetchTotals( requestUtils, days ), { timeout: 30000 } ).toEqual( {
				views: baseline[ days ].views + expected.views,
				visitors: baseline[ days ].visitors + expected.visitors,
			} );
			await expect.poll( async () => {
				const views = await fetchViews( requestUtils, days );
				return Object.fromEntries( Object.keys( SEED_POSTS ).map( key => [ key, views[ created[ key ].id ] ?? 0 ] ) );
			}, { timeout: 30000 } ).toEqual( Object.fromEntries( Object.keys( SEED_POSTS ).map( key => [ key, seededViews( key, days ) ] ) ) );
		}
	} );

	test.afterAll( async ( { requestUtils } ) => {
		await cleanUpAnalytics( requestUtils, created );
	} );

	test.beforeEach( ( { page } ) => {
		restErrors = watchRestErrors( page );
	} );

	test.afterEach( () => {
		expect( restErrors, 'The plugin REST API returned server errors' ).toEqual( [] );
	} );

	test( 'dashboard shows the seeded totals for the selected period', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'index.php' );

		const { views, visitors } = seededTotals( PERIODS.week.days );
		await expect( figure( page, 'Page views' ) ).toHaveText( String( baseline[ PERIODS.week.days ].views + views ) );
		await expect( figure( page, 'Unique visitors' ) ).toHaveText( String( baseline[ PERIODS.week.days ].visitors + visitors ) );

		// The referrer and the campaign only appear in the seed.
		await expect( tileItems( page, 'Top referrers' ).filter( { has: page.getByTitle( REFERRER_HOST, { exact: true } ) } ).locator( '.tabular-nums' ).first() ).toHaveText( '5' );
		await expect( tileItems( page, 'UTM' ).filter( { has: page.getByTitle( UTM_CAMPAIGN, { exact: true } ) } ).locator( '.tabular-nums' ).first() ).toHaveText( '5' );

		await expect.poll( () => dashboardSeededContent( page ) ).toEqual( [
			[ SEED_POSTS.alpha.title, 5 ],
			[ SEED_POSTS.bravo.title, 2 ],
		] );
	} );

	test( 'dashboard numbers follow the selected date range', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'index.php' );
		await expect( figure( page, 'Page views' ) ).toHaveText( String( baseline[ PERIODS.week.days ].views + seededTotals( PERIODS.week.days ).views ) );

		const expectedContent = {
			month: [
				[ SEED_POSTS.bravo.title, 9 ],
				[ SEED_POSTS.alpha.title, 6 ],
			],
			quarter: [
				[ SEED_POSTS.alpha.title, 11 ],
				[ SEED_POSTS.bravo.title, 9 ],
				[ SEED_POSTS.charlie.title, 4 ],
			],
		};

		for ( const key of [ 'month', 'quarter' ] ) {
			const { days, dashboardTab } = PERIODS[ key ];
			const { views, visitors } = seededTotals( days );

			await selectDashboardPeriod( page, dashboardTab );
			await expect( figure( page, 'Page views' ) ).toHaveText( String( baseline[ days ].views + views ) );
			await expect( figure( page, 'Unique visitors' ) ).toHaveText( String( baseline[ days ].visitors + visitors ) );
			await expect.poll( () => dashboardSeededContent( page ) ).toEqual( expectedContent[ key ] );
		}
	} );

	test( 'dashboard drill down narrows the totals', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'index.php' );

		await tileItems( page, 'Top referrers' ).filter( { has: page.getByTitle( REFERRER_HOST, { exact: true } ) } ).click();

		await expect( figure( page, 'Page views' ) ).toHaveText( '5' );
		await expect( figure( page, 'Unique visitors' ) ).toHaveText( '1' );
		await expect.poll( () => dashboardSeededContent( page ) ).toEqual( [
			[ SEED_POSTS.alpha.title, 5 ],
		] );
	} );

	test( 'dashboard shows empty states for a period with no data', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'index.php' );

		// The referrer only appears in the seed, on a day before yesterday.
		await tileItems( page, 'Top referrers' ).filter( { has: page.getByTitle( REFERRER_HOST, { exact: true } ) } ).click();
		await expect( figure( page, 'Page views' ) ).toHaveText( '5' );

		await selectDashboardPeriod( page, 'Yesterday' );

		await expect( figure( page, 'Page views' ) ).toHaveText( '0' );
		await expect( figure( page, 'Unique visitors' ) ).toHaveText( '0' );
		await expect( page.getByText( 'No referrers', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'No country data', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'No utm-tagged traffic', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'No device data', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'No engaged reads yet', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'Unable to load', { exact: false } ) ).toHaveCount( 0 );
	} );

	test( 'content explorer lists the seeded content by views', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'admin.php?page=accelerate' );

		// Charlie has no views in a 7 day period and is listed after the viewed content, if at all.
		await expect.poll( async () => ( await explorerSeededContent( page ) ).filter( ( [ , views ] ) => views > 0 ) ).toEqual( [
			[ SEED_POSTS.alpha.title, 5 ],
			[ SEED_POSTS.block.title, 3 ],
			[ SEED_POSTS.bravo.title, 2 ],
		] );
	} );

	test( 'content explorer ranking follows the selected date range', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'admin.php?page=accelerate' );

		const expected = {
			month: [
				[ SEED_POSTS.bravo.title, 9 ],
				[ SEED_POSTS.alpha.title, 6 ],
				[ SEED_POSTS.block.title, 3 ],
			],
			quarter: [
				[ SEED_POSTS.alpha.title, 11 ],
				[ SEED_POSTS.bravo.title, 9 ],
				[ SEED_POSTS.charlie.title, 4 ],
				[ SEED_POSTS.block.title, 3 ],
			],
		};

		for ( const key of [ 'month', 'quarter' ] ) {
			await page.locator( '.table-filter__period' ).getByRole( 'button', {
				name: PERIODS[ key ].explorerTab,
				exact: true,
			} ).click();

			await expect.poll( async () => ( await explorerSeededContent( page ) ).filter( ( [ , views ] ) => views > 0 ) ).toEqual( expected[ key ] );
		}
	} );

	test( 'content explorer blocks filter narrows the list', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'admin.php?page=accelerate' );
		await expect.poll( async () => ( await explorerSeededContent( page ) ).length ).toBeGreaterThanOrEqual( 3 );

		await page.locator( '.table-filter__custom' ).getByRole( 'button', {
			name: 'Blocks',
			exact: true,
		} ).click();

		await expect.poll( () => explorerSeededContent( page ) ).toEqual( [
			[ SEED_POSTS.block.title, 3 ],
		] );

		await page.locator( '.table-filter__custom' ).getByRole( 'button', {
			name: 'All',
			exact: true,
		} ).click();

		await expect.poll( async () => ( await explorerSeededContent( page ) ).map( ( [ title ] ) => title ) ).toContain( SEED_POSTS.alpha.title );
	} );

	test( 'content explorer shows the empty state when nothing matches', async ( { page, admin } ) => {
		await admin.visitAdminPage( 'admin.php?page=accelerate' );

		await page.getByPlaceholder( 'Search Pages, Posts & Blocks' ).fill( 'e2e-no-content-has-this-title' );

		await expect( page.getByText( 'No content found', { exact: true } ) ).toBeVisible();
		await expect( page.getByText( 'Unable to load content', { exact: true } ) ).toHaveCount( 0 );
	} );
} );
