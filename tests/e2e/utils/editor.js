const { expect } = require( '@wordpress/e2e-test-utils-playwright' );

/**
 * Save the welcome guide, fullscreen mode and the page pattern chooser as off
 * for the current user, so no editor opens with a modal in the way.
 *
 * @param {import('@wordpress/e2e-test-utils-playwright').RequestUtils} requestUtils Request utils fixture.
 */
const setEditorPreferences = async requestUtils => {
	await requestUtils.rest( {
		path: '/wp/v2/users/me',
		method: 'PUT',
		data: {
			meta: {
				persisted_preferences: {
					core: { enableChoosePatternModal: false },
					'core/edit-post': {
						welcomeGuide: false,
						fullscreenMode: false,
					},
					_modified: new Date().toISOString(),
				},
			},
		},
	} );
};

/**
 * Wait for the block editor, then return the locator root for the editor
 * canvas: the canvas iframe when the editor uses one, the page otherwise.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @return {Promise<import('@playwright/test').Page|import('@playwright/test').FrameLocator>} Canvas root.
 */
const getCanvas = async page => {
	await page.locator( 'iframe[name="editor-canvas"], .editor-styles-wrapper' ).first().waitFor();
	return await page.locator( 'iframe[name="editor-canvas"]' ).count() > 0
		? page.frameLocator( 'iframe[name="editor-canvas"]' )
		: page;
};

/**
 * Fill in the pattern name dialog if the editor shows one.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {string} title Pattern title.
 */
const setPatternTitle = async ( page, title ) => {
	await getCanvas( page );
	const nameField = page.getByRole( 'textbox', { name: 'Name' } );
	try {
		await nameField.waitFor( { timeout: 3000 } );
		await nameField.fill( title );
		await page.getByRole( 'button', { name: 'Create' } ).click();
	} catch {
		await page.evaluate( postTitle => {
			window.wp.data.dispatch( 'core/editor' ).editPost( { title: postTitle } );
		}, title );
	}
	await expect.poll( () => page.evaluate( () => window.wp.data.select( 'core/editor' ).getEditedPostAttribute( 'title' ) ) ).toBe( title );
};

/**
 * Open a new synced pattern in the editor with the given content.
 *
 * @param {Object} fixtures Test fixtures.
 * @param {string} title Pattern title.
 * @param {string} content Serialized block markup.
 */
const createPattern = async ( { admin, editor, page }, title, content ) => {
	await admin.createNewPost( {
		postType: 'wp_block',
		title,
	} );
	await setPatternTitle( page, title );
	await editor.setContent( content );
};

/**
 * Start a new page, insert the synced pattern with the given name through the
 * block inserter and return the canvas root.
 *
 * @param {Object} fixtures Test fixtures.
 * @param {string} patternTitle Pattern to insert.
 */
const insertPatternInNewPage = async ( { admin, page }, patternTitle ) => {
	await admin.createNewPost( {
		postType: 'page',
		title: 'Global Block Page',
	} );
	const canvas = await getCanvas( page );
	await canvas.getByRole( 'button', { name: 'Add default block' } )
		.or( canvas.getByRole( 'document', { name: 'Add default block' } ) )
		.click();
	await canvas.getByRole( 'document', { name: 'Empty block; start writing or' } ).fill( '/patter' );
	await page.getByRole( 'option', { name: patternTitle } ).first().click();
};

module.exports = {
	setEditorPreferences,
	getCanvas,
	setPatternTitle,
	createPattern,
	insertPatternInNewPage,
};
