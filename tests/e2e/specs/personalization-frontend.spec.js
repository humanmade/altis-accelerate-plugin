const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	createAudience,
	createPageWithPattern,
	createPersonalizationPattern,
	deleteItem,
} = require( '../utils' );

const runId = Date.now().toString( 36 );
const audienceCampaign = `e2e-vip-${ runId }`;
const controlCampaign = `e2e-control-${ runId }`;
const variantText = `Welcome back, VIP visitor ${ runId }`;
const fallbackText = `Hello, new visitor ${ runId }`;

test.describe( 'Personalization on the front end', () => {
	let audience;
	let controlAudience;
	let pattern;
	let pageLink;
	let pageId;

	test.beforeAll( async ( { requestUtils } ) => {
		audience = await createAudience( requestUtils, {
			title: `E2E VIP campaign ${ runId }`,
			rules: [
				{
					field: 'endpoint.Attributes.utm_campaign',
					operator: '=',
					value: audienceCampaign,
				},
			],
		} );
		controlAudience = await createAudience( requestUtils, {
			title: `E2E control campaign ${ runId }`,
			rules: [
				{
					field: 'endpoint.Attributes.utm_campaign',
					operator: '=',
					value: controlCampaign,
				},
			],
		} );
		pattern = await createPersonalizationPattern( requestUtils, {
			title: `E2E personalized offer ${ runId }`,
			fallback: fallbackText,
			variants: [
				{
					audience: audience.id,
					text: variantText,
				},
			],
		} );
		const page = await createPageWithPattern( requestUtils, {
			title: `E2E personalization page ${ runId }`,
			patternId: pattern.id,
		} );
		pageId = page.id;
		pageLink = page.link;
	} );

	test.afterAll( async ( { requestUtils } ) => {
		const items = [
			[ '/wp/v2/pages', pageId ],
			[ '/wp/v2/blocks', pattern?.id ],
			[ '/accelerate/v1/audiences', audience?.id ],
			[ '/accelerate/v1/audiences', controlAudience?.id ],
		];
		await Promise.allSettled(
			items
				.filter( ( [ , id ] ) => id )
				.map( ( [ path, id ] ) => deleteItem( requestUtils, path, id ) )
		);
	} );

	/**
	 * Open the page as a logged-out visitor in a fresh browser context, with no
	 * cookies or local storage shared with the admin or other visitors.
	 *
	 * @param {import('@playwright/test').Browser} browser Browser.
	 * @param {string} baseURL Site URL.
	 * @param {string} campaign Value for the `utm_campaign` query parameter.
	 * @return {Promise<{context: import('@playwright/test').BrowserContext, page: import('@playwright/test').Page}>} Visitor context and page.
	 */
	const visit = async ( browser, baseURL, campaign ) => {
		const context = await browser.newContext( {
			baseURL,
			storageState: {
				cookies: [],
				origins: [],
			},
		} );
		const page = await context.newPage();
		const url = new URL( pageLink );
		url.searchParams.set( 'utm_campaign', campaign );
		await page.goto( url.href );
		await expect( page.locator( '#wpadminbar' ) ).toHaveCount( 0 );
		await expect( page.locator( 'personalization-block' ) ).toHaveCount( 1 );
		return {
			context,
			page,
		};
	};

	test( 'visitor in the audience sees the personalized variant', async ( { browser, baseURL } ) => {
		const { context, page } = await visit( browser, baseURL, audienceCampaign );
		const block = page.locator( 'personalization-block' );

		await expect( block ).toContainText( variantText );
		await expect( block ).not.toContainText( fallbackText );

		await context.close();
	} );

	test( 'visitor outside the audience sees the fallback', async ( { browser, baseURL } ) => {
		const { context, page } = await visit( browser, baseURL, controlCampaign );
		const block = page.locator( 'personalization-block' );

		// The visitor matches an audience that has no variant, so the matcher
		// has run and the block stayed on the fallback.
		await page.waitForFunction(
			id => window.Altis?.Analytics?.getAudiences?.().includes( id ),
			controlAudience.id
		);

		await expect( block ).toContainText( fallbackText );
		await expect( block ).not.toContainText( variantText );

		await context.close();
	} );
} );
