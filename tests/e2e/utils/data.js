/**
 * Escape text for use inside serialized block markup.
 *
 * @param {string} text Plain text.
 * @return {string} Text safe for HTML.
 */
const escapeHtml = text => text
	.replace( /&/g, '&amp;' )
	.replace( /</g, '&lt;' )
	.replace( />/g, '&gt;' );

/**
 * Serialize a paragraph block.
 *
 * @param {string} text Paragraph text.
 * @return {string} Serialized block markup.
 */
const paragraph = text => `<!-- wp:paragraph --><p>${ escapeHtml( text ) }</p><!-- /wp:paragraph -->`;

/**
 * Serialize a synced pattern variant block wrapping a paragraph.
 *
 * @param {Object} attributes Variant block attributes, such as `title`, `audience` or `fallback`.
 * @param {string} text Paragraph text shown for the variant.
 * @return {string} Serialized block markup.
 */
const variant = ( attributes, text ) => `<!-- wp:altis/variant ${ JSON.stringify( attributes ) } -->${ paragraph( text ) }<!-- /wp:altis/variant -->`;

/**
 * Create a published audience through the REST API.
 *
 * The audience matches a visitor when any of its rules match. Rule fields are
 * evaluated in the browser, for example `endpoint.Attributes.utm_campaign`.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object} audience Audience details.
 * @param {string} audience.title Audience title.
 * @param {Array<{field: string, operator?: string, value: string|number}>} audience.rules Audience rules.
 * @return {Promise<{id: number}>} The created audience.
 */
const createAudience = async ( requestUtils, { title, rules } ) => requestUtils.rest( {
	path: '/accelerate/v1/audiences',
	method: 'POST',
	data: {
		title,
		status: 'publish',
		audience: {
			include: 'any',
			groups: [
				{
					include: 'any',
					rules: rules.map( ( { field, operator = '=', value } ) => ( {
						field,
						operator,
						value,
					} ) ),
				},
			],
		},
	},
} );

/**
 * Create a published synced pattern of type personalization.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object} pattern Pattern details.
 * @param {string} pattern.title Pattern title.
 * @param {string} pattern.fallback Text shown to visitors who match no audience.
 * @param {Array<{audience: number, text: string, title?: string}>} pattern.variants Text shown to visitors in each audience, by audience ID.
 * @return {Promise<{id: number}>} The created pattern.
 */
const createPersonalizationPattern = async ( requestUtils, { title, fallback, variants } ) => requestUtils.rest( {
	path: '/wp/v2/blocks',
	method: 'POST',
	data: {
		title,
		status: 'publish',
		blockType: 'personalization',
		content: [
			variant( {
				title: 'Fallback',
				fallback: true,
			}, fallback ),
			...variants.map( ( { audience, text, title: variantTitle = `Audience ${ audience }` } ) => variant( {
				title: variantTitle,
				audience,
			}, text ) ),
		].join( '\n\n' ),
	},
} );

/**
 * Create a published synced pattern of type A/B test.
 *
 * The test starts running when the pattern is saved. Each variant is shown to
 * an equal share of visitors, in the order given.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object} pattern Pattern details.
 * @param {string} pattern.title Pattern title.
 * @param {string[]} pattern.variants Text shown for each variant.
 * @param {boolean} [pattern.paused] Pause the test after it has started.
 * @return {Promise<{id: number}>} The created pattern.
 */
const createAbTestPattern = async ( requestUtils, { title, variants, paused = false } ) => {
	const pattern = await requestUtils.rest( {
		path: '/wp/v2/blocks',
		method: 'POST',
		data: {
			title,
			status: 'publish',
			blockType: 'abtest',
			content: variants.map( ( text, index ) => variant( {
				title: `Variant ${ index + 1 }`,
			}, text ) ).join( '\n\n' ),
		},
	} );

	if ( paused ) {
		await requestUtils.rest( {
			path: `/wp/v2/blocks/${ pattern.id }`,
			method: 'POST',
			data: {
				ab_tests: {
					block: { paused: true },
				},
			},
		} );
	}

	return pattern;
};

/**
 * Create a published page with a running A/B title test.
 *
 * The first title is the page's own title. Visitors in the test see one of the
 * titles, in the order given. Visitors outside the traffic percentage see the
 * first title.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object} page Page details.
 * @param {string[]} page.titles Titles to test. The first is the original title.
 * @param {string} page.content Page content text.
 * @param {number} [page.trafficPercentage] Percentage of visitors included in the test.
 * @return {Promise<{id: number, link: string}>} The created page.
 */
const createTitleTestPage = async ( requestUtils, { titles, content, trafficPercentage = 100 } ) => requestUtils.rest( {
	path: '/wp/v2/pages',
	method: 'POST',
	data: {
		title: titles[ 0 ],
		status: 'publish',
		content: paragraph( content ),
		ab_test_titles: titles,
		ab_tests: {
			titles: {
				started: true,
				paused: false,
				traffic_percentage: trafficPercentage,
			},
		},
	},
} );

/**
 * Create a published page containing a synced pattern.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Object} page Page details.
 * @param {string} page.title Page title.
 * @param {number} page.patternId ID of the synced pattern to insert.
 * @return {Promise<{id: number, link: string}>} The created page.
 */
const createPageWithPattern = async ( requestUtils, { title, patternId } ) => requestUtils.rest( {
	path: '/wp/v2/pages',
	method: 'POST',
	data: {
		title,
		status: 'publish',
		content: `<!-- wp:block ${ JSON.stringify( { ref: patternId } ) } /-->`,
	},
} );

/**
 * Permanently delete a post, audience or pattern through the REST API.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {string} path REST collection path, such as `/wp/v2/pages` or `/accelerate/v1/audiences`.
 * @param {number} id Item ID.
 */
const deleteItem = async ( requestUtils, path, id ) => {
	await requestUtils.rest( {
		path: `${ path }/${ id }`,
		method: 'DELETE',
		params: { force: true },
	} );
};

/**
 * Permanently delete several items, attempting every deletion.
 *
 * Pairs without an ID are skipped. If any deletion fails, throws one error
 * listing each failed item and its reason, after all deletions have settled.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 * @param {Array<[string, number|undefined]>} items `[ path, id ]` pairs, as accepted by `deleteItem()`.
 */
const deleteItems = async ( requestUtils, items ) => {
	const pairs = items.filter( ( [ , id ] ) => id );
	const results = await Promise.allSettled(
		pairs.map( ( [ path, id ] ) => deleteItem( requestUtils, path, id ) )
	);
	const failures = results
		.map( ( result, index ) => [ pairs[ index ], result ] )
		.filter( ( [ , result ] ) => result.status === 'rejected' )
		.map( ( [ [ path, id ], result ] ) => `${ path }/${ id }: ${ result.reason?.message ?? result.reason }` );

	if ( failures.length ) {
		throw new Error( `Failed to delete test data:\n${ failures.join( '\n' ) }` );
	}
};

module.exports = {
	paragraph,
	createAudience,
	createPersonalizationPattern,
	createAbTestPattern,
	createTitleTestPage,
	createPageWithPattern,
	deleteItem,
	deleteItems,
};
