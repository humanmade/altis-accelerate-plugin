const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	deleteItems,
	getCanvas,
	newVisitor,
	paragraph,
	setEditorPreferences,
	settleTracker,
} = require( '../utils' );

const runId = Date.now().toString( 36 );

test.describe( 'Analytics in previews and the editor', () => {
	let publishedPage;
	let draftPage;
	let pattern;

	test.beforeAll( async ( { requestUtils } ) => {
		const createPage = ( title, status ) => requestUtils.rest( {
			path: '/wp/v2/pages',
			method: 'POST',
			data: {
				title: `${ title } ${ runId }`,
				status,
				content: paragraph( `${ title } body ${ runId }` ),
			},
		} );
		publishedPage = await createPage( 'E2E published page', 'publish' );
		draftPage = await createPage( 'E2E draft page', 'draft' );
		pattern = await requestUtils.rest( {
			path: '/wp/v2/blocks',
			method: 'POST',
			data: {
				title: `E2E preview pattern ${ runId }`,
				status: 'publish',
				content: paragraph( `Pattern body ${ runId }` ),
			},
		} );
	} );

	test.afterAll( async ( { requestUtils } ) => {
		await deleteItems( requestUtils, [
			[ '/wp/v2/pages', publishedPage?.id ],
			[ '/wp/v2/pages', draftPage?.id ],
			[ '/wp/v2/blocks', pattern?.id ],
		] );
	} );

	/**
	 * Add the post preview query arguments to a page link.
	 *
	 * @param {string} link Page link.
	 * @return {string} Preview link.
	 */
	const previewLink = link => {
		const url = new URL( link );
		url.searchParams.set( 'preview', 'true' );
		return url.toString();
	};

	/**
	 * Open a URL and wait for the tracker script to load.
	 *
	 * @param {import('@playwright/test').Browser} browser Browser.
	 * @param {string} baseURL Site URL.
	 * @param {string} url Page URL.
	 * @param {Object} [storageState] Logged-in state to browse with.
	 * @return {Promise<Object>} Visitor context, page, captured events and page counters.
	 */
	const visit = async ( browser, baseURL, url, storageState ) => {
		const visitor = await newVisitor( browser, baseURL, { storageState } );
		await visitor.page.goto( url );
		await visitor.page.waitForFunction( () => window.Altis?.Analytics?.Loaded );
		return visitor;
	};

	/**
	 * Check the page recorded its page view and then sent nothing to the tracker.
	 *
	 * @param {Object} visitor Visitor from `visit()`.
	 */
	const expectNothingSent = async visitor => {
		const { page, events } = visitor;
		expect( await page.evaluate( () => window.Altis.Analytics.Noop ) ).toBe( true );
		await expect.poll( () => visitor.recordedTypes() ).toContain( 'pageView' );
		await page.evaluate( () => window.Altis.Analytics.record( 'e2eProbe', {}, {}, false ) );
		await page.evaluate( () => window.Altis.Analytics.updateEndpoint() );
		expect( await visitor.recordedTypes() ).toContain( 'e2eProbe' );
		expect( await visitor.beaconCount() ).toBe( 0 );
		expect( events ).toHaveLength( 0 );
	};

	test( 'tracks a logged-in admin viewing a published page', async ( { browser, baseURL, context } ) => {
		const visitor = await visit( browser, baseURL, publishedPage.link, await context.storageState() );

		expect( await visitor.page.evaluate( () => window.Altis.Analytics.Noop ) ).toBe( false );
		await settleTracker( visitor.page, visitor.events );
		await expect.poll( () => visitor.events.find( ( { EventType } ) => EventType === 'pageView' )?.Attributes.loggedIn ).toBe( 'true' );

		await visitor.context.close();
	} );

	test( 'sends nothing when previewing a draft', async ( { browser, baseURL, context } ) => {
		const visitor = await visit( browser, baseURL, previewLink( draftPage.link ), await context.storageState() );

		await expect( visitor.page.getByText( `E2E draft page body ${ runId }` ) ).toBeVisible();
		await expectNothingSent( visitor );

		await visitor.context.close();
	} );

	test( 'sends nothing when previewing changes to a published page', async ( { browser, baseURL, context, requestUtils } ) => {
		const autosave = await requestUtils.rest( {
			path: `/wp/v2/pages/${ publishedPage.id }/autosaves`,
			method: 'POST',
			data: {
				title: publishedPage.title.raw,
				content: paragraph( `Unsaved change ${ runId }` ),
			},
		} );
		const visitor = await visit( browser, baseURL, autosave.preview_link, await context.storageState() );

		await expect( visitor.page.getByText( `Unsaved change ${ runId }` ) ).toBeVisible();
		await expectNothingSent( visitor );

		await visitor.context.close();
	} );

	test( 'sends nothing from a block preview', async ( { browser, baseURL, requestUtils } ) => {
		// The dashboard loads the preview through a thumbnail service URL whose
		// `url` parameter holds the signed preview URL.
		const { previewThumb } = await requestUtils.rest( { path: `/wp/v2/blocks/${ pattern.id }` } );
		const signedUrl = previewThumb ? new URL( previewThumb ).searchParams.get( 'url' ) : null;
		const previewUrl = signedUrl ? new URL( signedUrl ) : null;
		if ( ! previewUrl?.searchParams.get( 'key' ) ) {
			throw new Error( `The block REST response has no signed preview URL. previewThumb: "${ previewThumb }"` );
		}

		const visitor = await visit( browser, baseURL, previewUrl.pathname + previewUrl.search );

		await expect( visitor.page.getByText( `Pattern body ${ runId }` ) ).toBeVisible();
		await expectNothingSent( visitor );

		await visitor.context.close();
	} );

	test( 'does not load the tracker in the editor', async ( { admin, page, requestUtils } ) => {
		const trackerRequests = [];
		page.on( 'request', request => {
			if ( new URL( request.url() ).port === '3399' ) {
				trackerRequests.push( request.url() );
			}
		} );

		await setEditorPreferences( requestUtils );
		await admin.visitAdminPage( 'post.php', `post=${ publishedPage.id }&action=edit` );
		const canvas = await getCanvas( page );
		await expect( canvas.getByText( `E2E published page body ${ runId }` ) ).toBeVisible();

		// Let the editor and its canvas frame finish loading scripts before reading the results.
		const frames = page.frames();
		for ( const frame of frames ) {
			await frame.evaluate( () => new Promise( resolve => {
				requestAnimationFrame( () => requestAnimationFrame( resolve ) );
			} ) );
		}

		for ( const frame of frames ) {
			expect( await frame.evaluate( () => typeof window.Altis?.Analytics?.record ) ).toBe( 'undefined' );
		}
		for ( const frame of frames.filter( candidate => candidate !== page.mainFrame() ) ) {
			expect( await frame.evaluate( () => typeof window.Altis ) ).toBe( 'undefined' );
		}
		expect( trackerRequests ).toHaveLength( 0 );
	} );
} );
