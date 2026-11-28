const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	deleteItems,
	installConsentControls,
	newVisitor,
	paragraph,
	removeConsentControls,
	settleTracker,
} = require( '../utils' );

const runId = Date.now().toString( 36 );

/**
 * Endpoint objects sent with the captured requests.
 *
 * @param {Object[]} payloads Request bodies captured from the page.
 * @return {Object[]} Endpoints.
 */
const endpointsIn = payloads => payloads.flatMap( payload => (
	Object.values( payload.events?.BatchItem || {} ).map( ( { Endpoint } ) => Endpoint )
) );

test.describe( 'Analytics consent on the front end', () => {
	let pageId;
	let pageLink;
	let adminId;

	test.beforeAll( async ( { requestUtils } ) => {
		installConsentControls();
		const page = await requestUtils.rest( {
			path: '/wp/v2/pages',
			method: 'POST',
			data: {
				title: `E2E consent page ${ runId }`,
				status: 'publish',
				content: paragraph( `Consent page body ${ runId }` ),
			},
		} );
		pageId = page.id;
		pageLink = page.link;
		adminId = String( ( await requestUtils.rest( { path: '/wp/v2/users/me' } ) ).id );
	} );

	test.afterAll( async ( { requestUtils } ) => {
		removeConsentControls();
		await deleteItems( requestUtils, [ [ '/wp/v2/pages', pageId ] ] );
	} );

	/**
	 * Open the page with the given consent configuration and consent cookies.
	 *
	 * @param {import('@playwright/test').Browser} browser Browser.
	 * @param {string} baseURL Site URL.
	 * @param {Object} [options] Visit options.
	 * @param {string} [options.mode] Consent configuration set by the test mu-plugin.
	 * @param {Object<string, string>} [options.cookies] Consent cookies to start with.
	 * @param {Object} [options.storageState] Logged-in state to browse with.
	 * @return {Promise<Object>} Visitor context, page, captured events and page counters.
	 */
	const visit = async ( browser, baseURL, { mode, cookies = {}, storageState } = {} ) => {
		const visitor = await newVisitor( browser, baseURL, {
			storageState,
			cookies: {
				...( mode ? { e2e_consent_mode: mode } : {} ),
				...cookies,
			},
		} );
		await visitor.page.goto( pageLink );
		await visitor.page.waitForFunction( () => window.Altis?.Analytics?.Loaded );
		return visitor;
	};

	/**
	 * Tell the page the visitor changed their consent, as the WP Consent API does.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {Object<string, string>} detail Consent category values.
	 */
	const changeConsent = ( page, detail ) => page.evaluate(
		changed => document.dispatchEvent( new CustomEvent( 'wp_listen_for_consent_change', { detail: changed } ) ),
		detail
	);

	/**
	 * Wait for the page view to reach the tracker.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {Object[]} events Events captured from the page.
	 */
	const expectPageView = async ( page, events ) => {
		await expect.poll( () => page.evaluate( () => window.Altis.Analytics.Ready ) ).toBe( true );
		await settleTracker( page, events );
		await expect.poll( () => events.some( ( { EventType } ) => EventType === 'pageView' ) ).toBe( true );
	};

	/**
	 * Record an event, ask the page to send it, and check nothing was sent.
	 *
	 * @param {Object} visitor Visitor from `visit()`.
	 */
	const expectSilent = async visitor => {
		const { page, events } = visitor;
		await page.evaluate( () => window.Altis.Analytics.record( 'e2eProbe', {}, {}, false ) );
		await expect.poll( () => visitor.recordedTypes() ).toContain( 'e2eProbe' );
		await page.evaluate( () => window.Altis.Analytics.updateEndpoint() );
		expect( await page.evaluate( () => window.Altis.Analytics.Ready ) ).toBe( false );
		expect( await visitor.recordedTypes() ).not.toContain( 'pageView' );
		expect( await visitor.beaconCount() ).toBe( 0 );
		expect( events ).toHaveLength( 0 );
	};

	test.describe( 'with no consent configuration', () => {
		test( 'tracks the visit', async ( { browser, baseURL } ) => {
			const visitor = await visit( browser, baseURL );

			expect( await visitor.page.evaluate( () => window.Altis.Analytics.Consent.Enabled ) ).toBe( false );
			await expectPageView( visitor.page, visitor.events );

			await visitor.context.close();
		} );
	} );

	test.describe( 'with consent support enabled', () => {
		test( 'tracks the visit without asking for consent', async ( { browser, baseURL } ) => {
			const visitor = await visit( browser, baseURL, { mode: 'enabled' } );

			const consent = await visitor.page.evaluate( () => window.Altis.Analytics.Consent );
			expect( consent.Enabled ).toBe( true );
			expect( consent.Allowed ).toContain( 'statistics-anonymous' );
			await expectPageView( visitor.page, visitor.events );

			await visitor.context.close();
		} );

		test( 'keeps the logged-in user out of the data without full consent', async ( { browser, baseURL, context } ) => {
			const visitor = await visit( browser, baseURL, {
				mode: 'enabled',
				storageState: await context.storageState(),
			} );

			await expectPageView( visitor.page, visitor.events );
			expect( await visitor.page.evaluate( () => window.Altis.Analytics.Data.Endpoint.User?.UserId ) ).toBe( adminId );
			const endpoints = endpointsIn( visitor.payloads );
			expect( endpoints.length ).toBeGreaterThan( 0 );
			endpoints.forEach( endpoint => expect( endpoint ).not.toHaveProperty( 'User' ) );

			await visitor.context.close();
		} );

		test( 'sends the logged-in user with full consent', async ( { browser, baseURL, context } ) => {
			const visitor = await visit( browser, baseURL, {
				mode: 'enabled',
				cookies: { 'wp_consent_statistics': 'allow' },
				storageState: await context.storageState(),
			} );

			await expectPageView( visitor.page, visitor.events );
			const endpoints = endpointsIn( visitor.payloads );
			expect( endpoints.length ).toBeGreaterThan( 0 );
			endpoints.forEach( endpoint => expect( endpoint.User.UserId ).toBe( adminId ) );

			await visitor.context.close();
		} );
	} );

	test.describe( 'with consent required', () => {
		test( 'sends nothing until the visitor consents', async ( { browser, baseURL } ) => {
			const visitor = await visit( browser, baseURL, { mode: 'required' } );

			const consent = await visitor.page.evaluate( () => window.Altis.Analytics.Consent );
			expect( consent.Enabled ).toBe( true );
			expect( consent.Allowed ).not.toContain( 'statistics-anonymous' );
			await expectSilent( visitor );

			// Consent to other categories, or refusing statistics, does not start tracking.
			await changeConsent( visitor.page, { marketing: 'allow' } );
			await changeConsent( visitor.page, { statistics: 'deny' } );
			await changeConsent( visitor.page, { 'statistics-anonymous': 'deny' } );
			await expectSilent( visitor );

			await changeConsent( visitor.page, { 'statistics-anonymous': 'allow' } );
			await expectPageView( visitor.page, visitor.events );

			await visitor.context.close();
		} );

		test( 'starts tracking when the visitor gives full consent', async ( { browser, baseURL } ) => {
			const visitor = await visit( browser, baseURL, { mode: 'required' } );

			await expectSilent( visitor );
			await changeConsent( visitor.page, { statistics: 'allow' } );
			await expectPageView( visitor.page, visitor.events );

			await visitor.context.close();
		} );

		test( 'stays silent when the consent cookies refuse statistics', async ( { browser, baseURL } ) => {
			const visitor = await visit( browser, baseURL, {
				mode: 'required',
				cookies: {
					'wp_consent_statistics': 'deny',
					'wp_consent_statistics-anonymous': 'deny',
					'wp_consent_marketing': 'allow',
				},
			} );

			await expectSilent( visitor );

			await visitor.context.close();
		} );

		for ( const category of [ 'statistics-anonymous', 'statistics' ] ) {
			test( `tracks from the first page view when the ${ category } cookie allows it`, async ( { browser, baseURL } ) => {
				const visitor = await visit( browser, baseURL, {
					mode: 'required',
					cookies: { [ `wp_consent_${ category }` ]: 'allow' },
				} );

				await expectPageView( visitor.page, visitor.events );

				await visitor.context.close();
			} );
		}

		test( 'sends the logged-in user only after full consent', async ( { browser, baseURL, context } ) => {
			const storageState = await context.storageState();
			const anonymous = await visit( browser, baseURL, {
				mode: 'required',
				cookies: { 'wp_consent_statistics-anonymous': 'allow' },
				storageState,
			} );

			await expectPageView( anonymous.page, anonymous.events );
			endpointsIn( anonymous.payloads ).forEach( endpoint => expect( endpoint ).not.toHaveProperty( 'User' ) );
			await anonymous.context.close();

			const full = await visit( browser, baseURL, {
				mode: 'required',
				storageState,
			} );

			await expectSilent( full );
			await changeConsent( full.page, { statistics: 'allow' } );
			await expectPageView( full.page, full.events );
			endpointsIn( full.payloads ).forEach( endpoint => expect( endpoint.User.UserId ).toBe( adminId ) );
			await full.context.close();
		} );
	} );
} );
