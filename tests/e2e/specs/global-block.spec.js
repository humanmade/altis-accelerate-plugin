const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const { deleteItems } = require( '../utils' );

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

test.describe( 'Variants outside an A/B test pattern', () => {
	const variant = ( attributes, text ) => `<!-- wp:altis/variant ${ JSON.stringify( attributes ) } -->
${ text ? `<!-- wp:paragraph -->
<p>${ text }</p>
<!-- /wp:paragraph -->` : '' }
<!-- /wp:altis/variant -->`;
	const paragraph = text => `<!-- wp:paragraph -->
<p>${ text }</p>
<!-- /wp:paragraph -->`;
	const abTestMarkup = [
		variant( {
			fallback: true,
			title: 'Variant A',
		}, 'Variant A copy' ),
		variant( {}, 'Variant B copy' ),
	].join( '\n\n' );

	const getTopLevelBlocks = page => page.evaluate( () => window.wp.data.select( 'core/block-editor' ).getBlocks().map( block => (
		block.name === 'core/paragraph' ? block.attributes.content.toString() : block.name
	) ) );

	/**
	 * Create a post that holds a pattern between two paragraphs.
	 *
	 * @param {object} requestUtils The request utilities.
	 * @param {string} blockType    The pattern type.
	 * @param {string} content      The pattern content.
	 * @returns {Promise<object>} The pattern and the post.
	 */
	const createPatternPost = async ( requestUtils, blockType, content ) => {
		const pattern = await requestUtils.rest( {
			method: 'POST',
			path: '/wp/v2/blocks',
			data: {
				title: `Detachable ${ blockType } block`,
				status: 'publish',
				content,
				blockType,
			},
		} );
		const post = await requestUtils.createPost( {
			title: `Detach ${ blockType } page`,
			status: 'publish',
			content: [ paragraph( 'Before' ), `<!-- wp:block {"ref":${ pattern.id }} /-->`, paragraph( 'After' ) ].join( '\n\n' ),
		} );
		return {
			pattern,
			post,
		};
	};

	/**
	 * Detach the pattern in the post being edited.
	 *
	 * @param {object} page   The page.
	 * @param {object} canvas The editor canvas.
	 */
	const detach = async ( page, canvas ) => {
		// The block variation names the pattern after its type.
		await canvas.getByRole( 'document', { name: /^Block: (Pattern|A\/B Test Block|Personalization Block)$/ } ).click();
		await page.getByRole( 'toolbar', { name: 'Block tools' } ).getByRole( 'button', { name: 'Options' } ).click();
		await page.getByRole( 'menuitem', { name: /^(Detach|Disconnect pattern)$/ } ).click();

		// WordPress 7.0 asks to confirm. Earlier versions detach straight away.
		const confirm = page.getByRole( 'dialog', { name: 'Detach pattern?' } ).getByRole( 'button', { name: 'Detach' } );
		await expect.poll( async () => await confirm.isVisible() || ( await getTopLevelBlocks( page ) ).includes( 'altis/variant' ) ).toBe( true );
		if ( await confirm.isVisible() ) {
			await confirm.click();
		}
	};

	/**
	 * Get the loose variant that holds some text.
	 *
	 * @param {object} canvas The editor canvas.
	 * @param {string} text   Text in the variant, or its name for an empty one.
	 * @returns {object} The variant block locator.
	 */
	const looseVariant = ( canvas, text ) => canvas.getByRole( 'document', { name: 'Block: Experience Block Variant' } ).filter( { hasText: text } );

	test( 'Detaching shows each variant with a button to keep it', async ( { admin, page, requestUtils } ) => {
		const { post } = await createPatternPost( requestUtils, 'abtest', abTestMarkup );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );
		await detach( page, canvas );

		// Nothing changes until someone chooses.
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'altis/variant', 'altis/variant', 'After' ] );
		await expect( page.getByRole( 'dialog' ) ).toHaveCount( 0 );
		await expect( looseVariant( canvas, 'Variant A copy' ) ).toContainText( 'Variant A' );
		await expect( looseVariant( canvas, 'Variant B copy' ) ).toContainText( 'Variant B' );

		// The post's own content after the variants stays visible.
		await expect( canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).filter( { hasText: 'After' } ) ).toBeVisible();

		await looseVariant( canvas, 'Variant B copy' ).getByRole( 'button', { name: 'Keep this variant' } ).click();
		await expect( page.getByTestId( 'snackbar' ) ).toContainText( 'Kept this variant\'s content' );
		expect( await getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'Variant B copy', 'After' ] );

		// The kept block is selected, so keyboard users keep their place.
		await expect( canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).filter( { hasText: 'Variant B copy' } ) ).toHaveClass( /is-selected/ );

		// Undo brings the variants back, then the pattern. Redo keeps the variant again.
		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).undo() );
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'altis/variant', 'altis/variant', 'After' ] );
		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).undo() );
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'core/block', 'After' ] );
		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).redo() );
		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).redo() );
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'Variant B copy', 'After' ] );
	} );

	test( 'Detached personalized variants are named by audience', async ( { admin, page, requestUtils } ) => {
		const audiences = await Promise.all( [ 'Returning visitors', 'Mobile visitors' ].map( title => requestUtils.rest( {
			method: 'POST',
			path: '/accelerate/v1/audiences',
			data: {
				title,
				status: 'publish',
			},
		} ) ) );
		try {
			const { post } = await createPatternPost( requestUtils, 'personalization', [
				variant( { audience: audiences[0].id }, 'Returning copy' ),
				variant( { audience: audiences[1].id }, '' ),
			].join( '\n\n' ) );
			await admin.editPost( post.id );
			const canvas = await getCanvas( page );
			await detach( page, canvas );

			await expect( looseVariant( canvas, 'Returning copy' ) ).toContainText( 'Returning visitors' );
			await expect( looseVariant( canvas, 'Mobile visitors (empty)' ) ).toHaveCount( 1 );

			// The button says which variant it keeps.
			await expect( looseVariant( canvas, 'Returning copy' ).getByRole( 'button', { name: 'Keep this variant' } ) ).toHaveAccessibleDescription( 'Returning visitors' );

			await looseVariant( canvas, 'Returning copy' ).getByRole( 'button', { name: 'Keep this variant' } ).click();
			expect( await getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'Returning copy', 'After' ] );
		} finally {
			// Audiences are site-wide, so leftovers change what visitors match in other specs.
			await deleteItems( requestUtils, audiences.map( audience => [ '/accelerate/v1/audiences', audience.id ] ) );
		}
	} );

	test( 'Detached personalized variants with no audience yet are not named as an A/B test', async ( { admin, page, requestUtils } ) => {
		const { post } = await createPatternPost( requestUtils, 'personalization', [
			variant( {
				fallback: true,
				title: 'Fallback',
			}, 'Fallback copy' ),
			variant( {}, 'Unassigned copy' ),
		].join( '\n\n' ) );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );
		await detach( page, canvas );

		await expect( looseVariant( canvas, 'Unassigned copy' ) ).toContainText( 'No audience' );
		await expect( looseVariant( canvas, 'Unassigned copy' ) ).not.toContainText( 'Variant B' );
	} );

	test( 'Keeping an empty variant says nothing was kept', async ( { admin, page, requestUtils } ) => {
		const { post } = await createPatternPost( requestUtils, 'abtest', [
			variant( {
				fallback: true,
				title: 'Variant A',
			}, '' ),
			variant( {}, 'Variant B copy' ),
		].join( '\n\n' ) );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );
		await detach( page, canvas );

		await looseVariant( canvas, 'Variant A (empty)' ).getByRole( 'button', { name: 'Keep this variant' } ).click();
		await expect( page.getByTestId( 'snackbar' ) ).toContainText( 'This variant was empty' );
		expect( await getTopLevelBlocks( page ) ).toEqual( [ 'Before', 'After' ] );

		// With nothing kept, the block before the variants is selected, so keyboard users keep their place.
		await expect( canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).filter( { hasText: 'Before' } ) ).toHaveClass( /is-selected/ );
	} );

	test( 'Undoing a kept variant undoes nothing else', async ( { admin, page, requestUtils } ) => {
		// A variant whose only content is a synced pattern, as in #761.
		const pattern = await requestUtils.rest( {
			method: 'POST',
			path: '/wp/v2/blocks',
			data: {
				title: 'Nested synced pattern',
				status: 'publish',
				content: paragraph( 'Nested copy' ),
			},
		} );
		const post = await requestUtils.createPost( {
			title: 'Undo Keep Page',
			status: 'publish',
			content: [
				paragraph( 'Before' ),
				variant( {
					fallback: true,
					title: 'Variant A',
				}, 'Variant A copy' ),
				`<!-- wp:altis/variant {"title":"Variant B"} -->\n<!-- wp:block {"ref":${ pattern.id }} /-->\n<!-- /wp:altis/variant -->`,
				paragraph( 'After' ),
			].join( '\n\n' ),
		} );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );

		// An earlier edit that must survive.
		await canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).filter( { hasText: 'Before' } ).click();
		await page.keyboard.press( 'End' );
		await page.keyboard.type( ' edited' );

		await looseVariant( canvas, 'Variant B' ).filter( { hasNotText: 'Variant A copy' } ).getByRole( 'button', { name: 'Keep this variant' } ).click();
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before edited', 'core/block', 'After' ] );

		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).undo() );
		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Before edited', 'altis/variant', 'altis/variant', 'After' ] );
		await expect( page.getByRole( 'dialog' ) ).toHaveCount( 0 );
	} );

	test( 'Keeping a variant only replaces its own group', async ( { admin, page, requestUtils } ) => {
		const post = await requestUtils.createPost( {
			title: 'Orphaned Variants Page',
			status: 'publish',
			content: [
				variant( { fallback: true }, 'First A' ),
				variant( {}, 'First B' ),
				paragraph( 'Between' ),
				variant( { fallback: true }, 'Second A' ),
				variant( {}, 'Second B' ),
			].join( '\n\n' ),
		} );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );

		await expect( canvas.getByText( 'This variant is outside its A/B test or personalization block' ) ).toHaveCount( 4 );
		// The post's own content between the groups stays visible.
		await expect( canvas.getByRole( 'document', { name: 'Block: Paragraph' } ).filter( { hasText: 'Between' } ) ).toBeVisible();
		await looseVariant( canvas, 'First B' ).getByRole( 'button', { name: 'Keep this variant' } ).click();

		expect( await getTopLevelBlocks( page ) ).toEqual( [ 'First B', 'Between', 'altis/variant', 'altis/variant' ] );
	} );

	test( 'Adjacent groups of loose variants are kept apart', async ( { admin, page, requestUtils } ) => {
		const post = await requestUtils.createPost( {
			title: 'Adjacent Variants Page',
			status: 'publish',
			content: [
				variant( { fallback: true }, 'First A' ),
				variant( {}, 'First B' ),
				variant( { fallback: true }, 'Second A' ),
				variant( {}, 'Second B' ),
				variant( {}, 'Second C' ),
			].join( '\n\n' ),
		} );
		await admin.editPost( post.id );
		const canvas = await getCanvas( page );

		// Each group is named on its own, so the second group starts again at Variant A.
		await expect( looseVariant( canvas, 'Second A' ) ).toContainText( 'Variant A (Original)' );
		await looseVariant( canvas, 'Second C' ).getByRole( 'button', { name: 'Keep this variant' } ).click();

		expect( await getTopLevelBlocks( page ) ).toEqual( [ 'altis/variant', 'altis/variant', 'Second C' ] );
	} );

	test( 'Leaving the Code editor does not change loose variants', async ( { admin, page, requestUtils } ) => {
		const post = await requestUtils.createPost( {
			title: 'Code Editor Page',
			status: 'publish',
			content: [ paragraph( 'Intro' ), abTestMarkup ].join( '\n\n' ),
		} );
		await admin.editPost( post.id );

		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).switchEditorMode( 'text' ) );
		await page.evaluate( () => {
			const { editPost } = window.wp.data.dispatch( 'core/editor' );
			editPost( { content: window.wp.data.select( 'core/editor' ).getEditedPostContent().replace( 'Intro', 'Edited intro' ) } );
		} );
		await page.evaluate( () => window.wp.data.dispatch( 'core/editor' ).switchEditorMode( 'visual' ) );

		await expect.poll( () => getTopLevelBlocks( page ) ).toEqual( [ 'Edited intro', 'altis/variant', 'altis/variant' ] );
		await expect( page.getByTestId( 'snackbar' ) ).toHaveCount( 0 );
	} );
} );
