const { expect } = require( '@wordpress/e2e-test-utils-playwright' );

/**
 * Port the local analytics tracker listens on, from docker-compose.yml.
 */
const TRACKER_PORT = '3399';

/**
 * Open a page as a visitor in a fresh browser context.
 *
 * By default the visitor is logged out, with no cookies or local storage shared
 * with the admin or other visitors. Pass the admin's storage state to browse
 * as a logged-in user.
 *
 * Analytics requests are answered by the test, so nothing reaches the tracker.
 * Every event the page sends is added to the returned `events` array and every
 * request body to `payloads`. The page also counts its beacon calls and the
 * event types it records, which tells a page that stays silent apart from one
 * whose events have not arrived yet.
 *
 * @param {import('@playwright/test').Browser} browser Browser.
 * @param {string} baseURL Site URL.
 * @param {Object} [options] Visitor options.
 * @param {Object} [options.storageState] Cookies and local storage the visitor starts with.
 * @param {Object<string, string>} [options.cookies] Cookies to set for the site before the first page load.
 * @return {Promise<{context: import('@playwright/test').BrowserContext, page: import('@playwright/test').Page, events: Object[], payloads: Object[], beaconCount: Function, recordedTypes: Function}>} Visitor context, page, captured events and request bodies, and page counters.
 */
const newVisitor = async ( browser, baseURL, options = {} ) => {
	const {
		storageState = {
			cookies: [],
			origins: [],
		},
		cookies = {},
	} = options;

	const context = await browser.newContext( {
		baseURL,
		storageState,
	} );
	await context.addCookies( Object.entries( cookies ).map( ( [ name, value ] ) => ( {
		name,
		value,
		url: baseURL,
	} ) ) );
	const page = await context.newPage();
	const events = [];
	const payloads = [];

	await page.addInitScript( () => {
		window.e2eBeacons = 0;
		window.e2eRecorded = [];
		const sendBeacon = navigator.sendBeacon.bind( navigator );
		navigator.sendBeacon = ( ...args ) => {
			window.e2eBeacons++;
			return sendBeacon( ...args );
		};
		window.addEventListener( 'altis.analytics.record', ( { detail } ) => window.e2eRecorded.push( detail.EventType ) );
	} );

	await page.route( url => url.port === TRACKER_PORT, async ( route, request ) => {
		const payload = JSON.parse( request.postData() || '{}' );
		payloads.push( payload );
		const batches = Object.values( payload.events?.BatchItem || {} );
		batches.forEach( ( { Events = {} } ) => events.push( ...Object.values( Events ) ) );
		await route.fulfill( {
			status: 200,
			body: '',
		} );
	} );

	return {
		context,
		page,
		events,
		payloads,
		beaconCount: () => page.evaluate( () => window.e2eBeacons ),
		recordedTypes: () => page.evaluate( () => window.e2eRecorded ),
	};
};

/**
 * Send the events the page has queued instead of waiting for its timer.
 *
 * @param {import('@playwright/test').Page} page Page.
 */
const flushTracker = async page => {
	await page.evaluate( () => window.Altis.Analytics.updateEndpoint() );
};

let markerCount = 0;

/**
 * Wait until every event the page has recorded so far has reached the tracker.
 *
 * Events are queued as they are recorded, and recording takes a few
 * microtasks. After two animation frames all earlier records are queued. An
 * unqueued record then flushes the whole queue with the marker, so once the
 * marker has arrived anything recorded earlier has been captured. Use it
 * before asserting an event was not sent.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {Object[]} events Events captured from the page.
 */
const settleTracker = async ( page, events ) => {
	const marker = `e2e-marker-${ ++markerCount }`;

	await page.evaluate( () => new Promise( resolve => {
		requestAnimationFrame( () => requestAnimationFrame( resolve ) );
	} ) );
	await page.evaluate(
		id => window.Altis.Analytics.record( 'e2eMarker', { attributes: { marker: id } }, {}, false ),
		marker
	);

	await expect.poll( () => events.some( ( { EventType, Attributes } ) => (
		EventType === 'e2eMarker' && Attributes.marker === marker
	) ) ).toBe( true );
};

module.exports = {
	newVisitor,
	flushTracker,
	settleTracker,
};
