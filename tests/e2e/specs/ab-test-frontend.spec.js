const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	createAbTestPattern,
	createPageWithPattern,
	deleteItems,
	flushTracker,
	newVisitor,
	settleTracker,
} = require( '../utils' );

const runId = Date.now().toString( 36 );
const variantTexts = [
	`Blue button offer ${ runId }`,
	`Green button offer ${ runId }`,
];
const pausedTexts = [
	`Control headline ${ runId }`,
	`Challenger headline ${ runId }`,
];

test.describe( 'A/B test block on the front end', () => {
	let pattern;
	let pausedPattern;
	let pageLink;
	let pausedPageLink;
	const pageIds = [];

	test.beforeAll( async ( { requestUtils } ) => {
		pattern = await createAbTestPattern( requestUtils, {
			title: `E2E A/B test ${ runId }`,
			variants: variantTexts,
		} );
		pausedPattern = await createAbTestPattern( requestUtils, {
			title: `E2E paused A/B test ${ runId }`,
			variants: pausedTexts,
			paused: true,
		} );
		const page = await createPageWithPattern( requestUtils, {
			title: `E2E A/B test page ${ runId }`,
			patternId: pattern.id,
		} );
		const pausedPage = await createPageWithPattern( requestUtils, {
			title: `E2E paused A/B test page ${ runId }`,
			patternId: pausedPattern.id,
		} );
		pageIds.push( page.id, pausedPage.id );
		pageLink = page.link;
		pausedPageLink = pausedPage.link;
	} );

	test.afterAll( async ( { requestUtils } ) => {
		const items = [
			...pageIds.map( id => [ '/wp/v2/pages', id ] ),
			[ '/wp/v2/blocks', pattern?.id ],
			[ '/wp/v2/blocks', pausedPattern?.id ],
		];
		await deleteItems( requestUtils, items );
	} );

	/**
	 * Open a page as a logged-out visitor and wait for the A/B test block.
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
		await expect( visitor.page.locator( 'ab-test-block' ) ).toHaveCount( 1 );
		return visitor;
	};

	/**
	 * Wait for the block to show a variant and return the index of the one shown.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {string[]} texts Text of each variant.
	 * @return {Promise<number>} Index of the variant shown.
	 */
	const shownVariant = async ( page, texts ) => {
		const block = page.locator( 'ab-test-block' );
		await expect( block ).toContainText( new RegExp( texts.join( '|' ) ) );
		const content = await block.textContent();
		const shown = texts.filter( text => content.includes( text ) );
		expect( shown ).toHaveLength( 1 );
		return texts.indexOf( shown[ 0 ] );
	};

	/**
	 * Wait for the block view event for a pattern to reach the tracker.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {Object[]} events Events captured from the page.
	 * @param {number} patternId Pattern ID.
	 * @return {Promise<Object>} The event.
	 */
	const blockViewEvent = async ( page, events, patternId ) => {
		const find = () => events.find( ( { EventType, Attributes } ) => (
			EventType === 'blockView' && Attributes.eventPostId === String( patternId )
		) );
		// The view is recorded once most of the block is on screen.
		await page.locator( 'ab-test-block' ).scrollIntoViewIfNeeded();
		await expect.poll( async () => {
			await flushTracker( page );
			return find() !== undefined;
		} ).toBe( true );
		return find();
	};

	/**
	 * Read the variant stored for the visitor in local storage.
	 *
	 * @param {import('@playwright/test').Page} page Page.
	 * @param {number} patternId Pattern ID.
	 * @return {Promise<number|undefined>} Stored variant index.
	 */
	const storedVariant = ( page, patternId ) => page.evaluate(
		id => JSON.parse( window.localStorage.getItem( '_altis_ab_tests' ) || '{}' )[ `block_${ id }` ],
		patternId
	);

	test( 'visitor sees exactly one variant', async ( { browser, baseURL } ) => {
		const { context, page } = await visit( browser, baseURL, pageLink );

		const index = await shownVariant( page, variantTexts );

		// The visitor's variant is remembered for the next visit.
		expect( await storedVariant( page, pattern.id ) ).toBe( index );

		await context.close();
	} );

	test( 'visitor sees the same variant after reloading', async ( { browser, baseURL } ) => {
		const { context, page } = await visit( browser, baseURL, pageLink );

		const index = await shownVariant( page, variantTexts );

		for ( let reload = 0; reload < 3; reload++ ) {
			await page.reload();
			await expect( page.locator( 'ab-test-block' ) ).toHaveCount( 1 );
			expect( await shownVariant( page, variantTexts ) ).toBe( index );
		}

		await context.close();
	} );

	test( 'view event names the test and the variant shown', async ( { browser, baseURL } ) => {
		const { context, page, events } = await visit( browser, baseURL, pageLink );

		const index = await shownVariant( page, variantTexts );
		const event = await blockViewEvent( page, events, pattern.id );

		expect( event.Attributes ).toMatchObject( {
			type: 'abtest',
			blockId: String( pattern.id ),
			eventTestId: 'block',
			eventPostId: String( pattern.id ),
			eventVariantId: String( index ),
		} );

		await context.close();
	} );

	[ 0, 1 ].forEach( index => {
		test( `set_test link shows variant ${ index + 1 } and reports it`, async ( { browser, baseURL } ) => {
			const url = new URL( pageLink );
			url.searchParams.set( 'set_test', `test_block_${ pattern.id }:${ index }` );
			const { context, page, events } = await visit( browser, baseURL, url.href );

			expect( await shownVariant( page, variantTexts ) ).toBe( index );

			const event = await blockViewEvent( page, events, pattern.id );
			expect( event.Attributes.eventVariantId ).toBe( String( index ) );

			// The visitor stays on that variant without the link.
			await page.goto( pageLink );
			await expect( page.locator( 'ab-test-block' ) ).toHaveCount( 1 );
			expect( await shownVariant( page, variantTexts ) ).toBe( index );

			await context.close();
		} );
	} );

	test( 'paused test shows the first variant and sends no test events', async ( { browser, baseURL } ) => {
		const { context, page, events } = await visit( browser, baseURL, pausedPageLink );
		const block = page.locator( 'ab-test-block' );

		await expect( block ).toHaveAttribute( 'paused', '' );
		await expect( block ).toContainText( pausedTexts[ 0 ] );
		await expect( block ).not.toContainText( pausedTexts[ 1 ] );

		// Scroll the block into view, as blockViewEvent() does, so a view event
		// would have been sent if the paused block tracked views. This scrolls
		// with the DOM API so the test reads nothing from the block itself:
		// reading its `attributes` property assigns a variant.
		await page.evaluate( () => document.querySelector( 'ab-test-block' ).scrollIntoView( { block: 'center' } ) );
		await settleTracker( page, events );
		expect( events.some( ( { EventType } ) => EventType === 'pageView' ) ).toBe( true );

		expect( events.filter( ( { EventType, Attributes } ) => (
			EventType.startsWith( 'block' ) && Attributes.eventPostId === String( pausedPattern.id )
		) ) ).toHaveLength( 0 );
		expect( await storedVariant( page, pausedPattern.id ) ).toBeUndefined();

		await context.close();
	} );
} );
