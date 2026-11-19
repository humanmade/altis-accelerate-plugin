const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const paragraph = text => `<!-- wp:paragraph --><p>${ text }</p><!-- /wp:paragraph -->`;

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

/**
 * Add a block with the top toolbar inserter.
 *
 * @param {import('@playwright/test').Page} page Page.
 * @param {string} blockTitle Block title as shown in the inserter.
 */
const insertWithToolbar = async ( page, blockTitle ) => {
	const toggle = page.getByRole( 'button', { name: /^(Toggle block inserter|Block Inserter)$/ } ).first();
	if ( await toggle.getAttribute( 'aria-pressed' ) !== 'true' && await toggle.getAttribute( 'aria-expanded' ) !== 'true' ) {
		await toggle.click();
	}
	await page.getByRole( 'searchbox', { name: /^Search/ } ).fill( blockTitle );
	await page.getByRole( 'option', {
		name: blockTitle,
		exact: true,
	} ).first().click();
	// Move the pointer off the list so the block preview closes.
	await page.mouse.move( 0, 0 );
};

const getRootNames = page => page.evaluate( () => window.wp.data.select( 'core/block-editor' ).getBlocks().map( block => block.name ) );

const getParentName = ( page, name ) => page.evaluate( blockName => {
	const { getBlocksByName, getBlockRootClientId, getBlockName } = window.wp.data.select( 'core/block-editor' );
	const [ clientId ] = getBlocksByName( blockName );
	return clientId ? getBlockName( getBlockRootClientId( clientId ) ) : 'missing';
}, name );

test.describe( 'Synced Patterns screen', () => {
	// Save the welcome guide, fullscreen mode and the page pattern chooser as off before any editor opens.
	test.beforeEach( async ( { requestUtils } ) => {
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
	} );

	test( 'Add new synced pattern', async ( { admin, editor, page } ) => {
		await admin.visitAdminPage( 'edit.php?post_type=wp_block' );
		await page.locator( '#wpbody-content' ).getByRole( 'link', { name: /^Add (New )?Pattern$/ } ).click();
		await setPatternTitle( page, 'A Global Block' );
		await editor.insertBlock( {
			name: 'core/paragraph',
			attributes: { content: 'A Global Block' },
		} );
		await editor.publishPost();

		await insertPatternInNewPage( {
			admin,
			page,
		}, 'A Global Block' );
		await page.waitForTimeout( 1000 );
		await editor.publishPost();
		const pageUrl = await page.getByTestId( 'snackbar' ).getByRole( 'link', { name: 'View Page' } ).getAttribute( 'href' );
		await page.goto( pageUrl );
		await expect( page.getByText( 'A Global Block' ) ).toBeVisible();
	} );

	test( 'Switching between variants in Document Overview', async ( { admin, editor, page } ) => {
		await createPattern( {
			admin,
			editor,
			page,
		}, 'A AB Block', paragraph( 'A Global Block' ) );

		await page.getByRole( 'button', { name: 'A/B test' } ).click();
		await page.getByRole( 'button', { name: 'Duplicate' } ).click();
		await page.getByRole( 'cell', { name: 'Variant B' } ).click();

		// Wait for the variant switch to complete - the editor needs time to update
		await page.waitForTimeout( 500 );

		// Get paragraph blocks after waiting
		const canvas = await getCanvas( page );
		const paragraphBlocks = canvas.getByRole( 'document', { name: 'Block: Paragraph' } );

		// Wait for at least one paragraph block to be visible
		await expect( paragraphBlocks.first() ).toBeVisible();

		// Click the last visible paragraph block (which should be in the active variant)
		const count = await paragraphBlocks.count();
		if ( count >= 2 ) {
			await paragraphBlocks.nth( count - 1 ).click();
		} else {
			await paragraphBlocks.first().click();
		}
		await canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).fill( 'A Global Block B' );
		await page.getByRole( 'button', { name: 'Document Overview' } ).click();
		await page.locator( 'td' ).filter( { hasText: 'Experience Block VariantBlock 1 of 2, Level' } ).getByRole( 'link' ).click();
		await canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).click( { button: 'right' } );
		await expect( canvas.locator( '.is-root-container' ) ).toContainText( 'A Global Block' );
		await page.locator( 'td' ).filter( { hasText: 'Experience Block VariantBlock 2 of 2, Level' } ).getByRole( 'link' ).click();
		await expect( canvas.locator( '.is-root-container' ) ).toContainText( 'A Global Block B' );
	} );

	test( 'Blocks added to a personalized pattern go inside the selected variant', async ( { admin, editor, page } ) => {
		await createPattern( {
			admin,
			editor,
			page,
		}, 'A Personalized Block', paragraph( 'Fallback content' ) );
		await page.getByRole( 'button', {
			name: 'Personalized block',
			exact: true,
		} ).click();
		await expect( page.getByRole( 'cell', { name: 'Fallback' } ) ).toBeVisible();

		// Converting wraps the existing blocks and leaves nothing else behind.
		await expect.poll( () => page.evaluate( () => window.wp.data.select( 'core/block-editor' ).getBlocks().map( block => [
			block.name,
			block.innerBlocks.map( innerBlock => innerBlock.name ),
		] ) ) ).toEqual( [ [ 'altis/variant', [ 'core/paragraph' ] ] ] );

		// Add a block with the top toolbar inserter, as an editor would.
		await insertWithToolbar( page, 'Heading' );
		await expect.poll( () => getParentName( page, 'core/heading' ) ).toBe( 'altis/variant' );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'altis/variant' ] );

		// Selecting a variant from the header also targets that variant.
		await page.getByRole( 'cell', { name: 'Fallback' } ).click();
		await insertWithToolbar( page, 'Separator' );
		await expect.poll( () => getParentName( page, 'core/separator' ) ).toBe( 'altis/variant' );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'altis/variant' ] );

		// A block added beside the variants some other way is moved into one.
		const strayClientId = await page.evaluate( () => {
			const block = window.wp.blocks.createBlock( 'core/paragraph', { content: 'Stray' } );
			window.wp.data.dispatch( 'core/block-editor' ).insertBlock( block, 0, '' );
			return block.clientId;
		} );
		await expect.poll( () => page.evaluate( clientId => {
			const { getBlockName, getBlockRootClientId } = window.wp.data.select( 'core/block-editor' );
			return getBlockName( getBlockRootClientId( clientId ) );
		}, strayClientId ) ).toBe( 'altis/variant' );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'altis/variant' ] );

		// One undo removes the block rather than putting it back at the top level.
		await page.getByRole( 'button', {
			name: 'Undo',
			exact: true,
		} ).click();
		await expect.poll( () => page.evaluate( clientId => !! window.wp.data.select( 'core/block-editor' ).getBlock( clientId ), strayClientId ) ).toBe( false );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'altis/variant' ] );

		// Downgrading still unwraps the variant's blocks to the top level.
		await editor.openDocumentSettingsSidebar();
		await page.getByRole( 'region', { name: 'Editor settings' } ).getByRole( 'tab', { name: 'Pattern' } ).click();
		const downgradePanel = page.getByRole( 'region', { name: 'Editor settings' } ).getByRole( 'button', { name: 'Downgrade Block' } );
		if ( await downgradePanel.getAttribute( 'aria-expanded' ) !== 'true' ) {
			await downgradePanel.click();
		}
		page.once( 'dialog', dialog => dialog.accept() );
		await page.getByRole( 'region', { name: 'Editor settings' } ).getByRole( 'button', {
			name: 'Fallback',
			exact: true,
		} ).click();
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'core/paragraph', 'core/heading', 'core/separator' ] );
	} );

	test( 'Blocks added with nothing selected go inside the active A/B variant', async ( { admin, editor, page } ) => {
		await createPattern( {
			admin,
			editor,
			page,
		}, 'An AB Inserter Block', paragraph( 'Variant A content' ) );
		await page.getByRole( 'button', {
			name: 'A/B test',
			exact: true,
		} ).click();
		await page.getByRole( 'button', { name: 'Duplicate' } ).click();
		await page.getByRole( 'cell', { name: 'Variant B' } ).click();
		await page.evaluate( () => window.wp.data.dispatch( 'core/block-editor' ).clearSelectedBlock() );

		await insertWithToolbar( page, 'Heading' );
		await expect.poll( () => page.evaluate( () => {
			const { getBlocks, getBlocksByName, getBlockRootClientId } = window.wp.data.select( 'core/block-editor' );
			const [ headingClientId ] = getBlocksByName( 'core/heading' );
			return getBlocks().findIndex( block => block.clientId === getBlockRootClientId( headingClientId ) );
		} ) ).toBe( 1 );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'altis/variant', 'altis/variant' ] );

		// A block landing before the variants still goes to the selected one, which stays selected.
		const strayClientId = await page.evaluate( () => {
			const block = window.wp.blocks.createBlock( 'core/paragraph', { content: 'Stray' } );
			window.wp.data.dispatch( 'core/block-editor' ).insertBlock( block, 0, '' );
			return block.clientId;
		} );
		await expect.poll( () => page.evaluate( clientId => {
			const { getBlocks, getBlockRootClientId } = window.wp.data.select( 'core/block-editor' );
			return getBlocks().findIndex( block => block.clientId === getBlockRootClientId( clientId ) );
		}, strayClientId ) ).toBe( 1 );
		await expect( page.getByRole( 'cell', { name: 'Variant B' } ).locator( '..' ) ).toHaveClass( /bg-white/ );
	} );

	test( 'Blocks added beside a locked top-level block go inside the selected variant', async ( { admin, editor, page } ) => {
		await createPattern( {
			admin,
			editor,
			page,
		}, 'A Locked Sibling Block', paragraph( 'Variant A content' ) );
		await page.getByRole( 'button', {
			name: 'A/B test',
			exact: true,
		} ).click();
		await page.getByRole( 'button', { name: 'Duplicate' } ).click();

		// A locked block before the variants shifts their block indexes.
		const lockedClientId = await page.evaluate( () => {
			const block = window.wp.blocks.createBlock( 'core/paragraph', {
				content: 'Locked',
				lock: {
					move: true,
					remove: true,
				},
			} );
			window.wp.data.dispatch( 'core/block-editor' ).insertBlock( block, 0, '' );
			return block.clientId;
		} );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'core/paragraph', 'altis/variant', 'altis/variant' ] );

		await page.getByRole( 'cell', { name: 'Variant B' } ).click();
		await page.evaluate( () => window.wp.data.dispatch( 'core/block-editor' ).clearSelectedBlock() );

		await insertWithToolbar( page, 'Heading' );
		await expect.poll( () => page.evaluate( () => {
			const { getBlocks, getBlocksByName, getBlockRootClientId } = window.wp.data.select( 'core/block-editor' );
			const [ headingClientId ] = getBlocksByName( 'core/heading' );
			return getBlocks().findIndex( block => block.clientId === getBlockRootClientId( headingClientId ) );
		} ) ).toBe( 2 );
		await expect.poll( () => getRootNames( page ) ).toEqual( [ 'core/paragraph', 'altis/variant', 'altis/variant' ] );
		await expect.poll( () => page.evaluate( () => window.wp.data.select( 'core/block-editor' ).getBlockOrder()[ 0 ] ) ).toBe( lockedClientId );
		await expect( page.getByRole( 'cell', { name: 'Variant B' } ).locator( '..' ) ).toHaveClass( /bg-white/ );
	} );

	test( 'Edit embedded synced pattern', async ( { admin, editor, page } ) => {
		await createPattern( {
			admin,
			editor,
			page,
		}, 'A Global Block', paragraph( 'A Global Block' ) );
		await editor.publishPost();

		await insertPatternInNewPage( {
			admin,
			page,
		}, 'A Global Block' );
		let canvas = await getCanvas( page );

		// Wait for the pattern block to be inserted and selected before clicking toolbar button
		await expect( canvas.getByLabel( 'Block: Pattern' ) ).toBeVisible();

		// Click on the pattern block to ensure it's selected and toolbar is visible
		await canvas.getByLabel( 'Block: Pattern' ).click();

		// Verify clicking "Edit original" opens the pattern editor for the expected pattern.
		await page.getByRole( 'toolbar', { name: 'Block tools' } ).getByRole( 'button', { name: 'Edit original' } ).click();
		canvas = await getCanvas( page );
		await expect( canvas.getByRole( 'document', { name: 'Block: Paragraph' } ) ).toContainText( 'A Global Block' );

		await canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).click();
		await canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).fill( 'A Global Block (updated)' );

		// Save the pattern, verify the updated version is on the "back" edit page.
		await page.getByRole( 'button', {
			name: 'Save',
			exact: true,
		} ).click();
		await page.getByLabel( 'Editor publish' ).getByRole( 'button', { name: 'Save' } ).click();
		await page.getByRole( 'button', {
			name: 'Back',
			exact: true,
		} ).click();
		canvas = await getCanvas( page );
		await expect( canvas.getByLabel( 'Block: Pattern' ) ).toContainText( 'A Global Block (updated)' );
	} );
} );
