const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	createTitleTestPage,
	deleteItem,
	flushTracker,
	newVisitor,
	settleTracker,
} = require( '../utils' );

const runId = Date.now().toString( 36 );
const titles = [
	`Ten tips for better sleep ${ runId }`,
	`How to sleep better tonight ${ runId }`,
];
const excludedTitles = [
	`Why naps help ${ runId }`,
	`The case for napping ${ runId }`,
];

test.describe( 'A/B title test on the front end', () => {
	let pageId;
	let pageLink;
	let excludedPageId;
	let excludedPageLink;

	test.beforeAll( async ( { requestUtils } ) => {
		const page = await createTitleTestPage( requestUtils, {
			titles,
			content: `Sleep article body ${ runId }`,
		} );
		pageId = page.id;
		pageLink = page.link;

		const excludedPage = await createTitleTestPage( requestUtils, {
			titles: excludedTitles,
			content: `Excluded article body ${ runId }`,
			trafficPercentage: 0,
		} );
		excludedPageId = excludedPage.id;
		excludedPageLink = excludedPage.link;
	} );

	test.afterAll( async ( { requestUtils } ) => {
		await Promise.allSettled(
			[ pageId, excludedPageId ]
				.filter( id => id )
				.map( id => deleteItem( requestUtils, '/wp/v2/pages', id ) )
		);
	} );

	/**
	 * Open the page as a logged-out visitor.
	 *
	 * @param {import('@playwright/test').Browser} browser Browser.
	 * @param {string} baseURL Site URL.
	 * @param {string} url Page URL.
	 * @return {Promise<Object>} Visitor context, page and captured events.
	 */
	const visit = async ( browser, baseURL, url ) => {
		const visitor = await newVisitor( browser, baseURL );
		await visitor.page.goto( url );
		await expect( visitor.page.locator( '#wpadminbar' ) ).toHaveCount( 0 );
		return visitor;
	};

	/**
	 * Wait for the title test to pick a title and return the index of the one
	 * the page heading shows.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {string[]} [testTitles] Titles being tested.
	 * @return {Promise<number>} Index of the title shown.
	 */
	const shownTitle = async ( page, testTitles = titles ) => {
		// The page is served with the first title inside an `ab-test` element
		// that the script replaces with the visitor's title.
		await expect( page.locator( 'ab-test' ) ).toHaveCount( 0 );
		const heading = page.locator( 'h1.wp-block-post-title' );
		await expect( heading ).toHaveText( new RegExp( `^\\s*(${ testTitles.join( '|' ) })\\s*$` ) );
		return testTitles.indexOf( ( await heading.textContent() ).trim() );
	};

	/**
	 * Wait for the title test view event to reach the tracker.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {Object[]} events Events captured from the page.
	 * @param {number} [postId] ID of the page being tested.
	 * @return {Promise<Object>} The event.
	 */
	const testViewEvent = async ( page, events, postId = pageId ) => {
		const find = () => events.find( ( { EventType, Attributes } ) => (
			EventType === 'testView' && Attributes.eventPostId === String( postId )
		) );
		await expect.poll( async () => {
			await flushTracker( page );
			return find() !== undefined;
		} ).toBe( true );
		return find();
	};

	test( 'visitor sees the same title after reloading', async ( { browser, baseURL } ) => {
		const { context, page } = await visit( browser, baseURL, pageLink );

		const index = await shownTitle( page );

		// The visitor's title is remembered for the next visit.
		expect( await page.evaluate(
			id => JSON.parse( window.localStorage.getItem( '_altis_ab_tests' ) || '{}' )[ `titles_${ id }` ],
			pageId
		) ).toBe( index );

		for ( let reload = 0; reload < 3; reload++ ) {
			await page.reload();
			expect( await shownTitle( page ) ).toBe( index );
		}

		await context.close();
	} );

	test( 'view event names the test and the title shown', async ( { browser, baseURL } ) => {
		const { context, page, events } = await visit( browser, baseURL, pageLink );

		const index = await shownTitle( page );
		const event = await testViewEvent( page, events );

		expect( event.Attributes ).toMatchObject( {
			eventTestId: 'titles',
			eventPostId: String( pageId ),
			eventVariantId: String( index ),
		} );

		await context.close();
	} );

	[ 0, 1 ].forEach( index => {
		test( `set_test link shows title ${ index + 1 } and reports it`, async ( { browser, baseURL } ) => {
			const url = new URL( pageLink );
			url.searchParams.set( 'set_test', `test_titles_${ pageId }:${ index }` );
			const { context, page, events } = await visit( browser, baseURL, url.href );

			expect( await shownTitle( page ) ).toBe( index );

			const event = await testViewEvent( page, events );
			expect( event.Attributes.eventVariantId ).toBe( String( index ) );

			// The visitor stays on that title without the link.
			await page.goto( pageLink );
			expect( await shownTitle( page ) ).toBe( index );

			await context.close();
		} );
	} );

	test( 'visitor outside the test traffic sees the first title and sends no view event', async ( { browser, baseURL } ) => {
		const { context, page, events } = await visit( browser, baseURL, excludedPageLink );

		expect( await shownTitle( page, excludedTitles ) ).toBe( 0 );

		await settleTracker( page, events );
		expect( events.some( ( { EventType } ) => EventType === 'pageView' ) ).toBe( true );

		expect( events.filter( ( { EventType } ) => EventType === 'testView' ) ).toHaveLength( 0 );

		// The visitor is remembered as outside the test.
		expect( await page.evaluate(
			id => JSON.parse( window.localStorage.getItem( '_altis_ab_tests' ) || '{}' )[ `titles_${ id }` ],
			excludedPageId
		) ).toBe( false );

		await context.close();
	} );
} );
