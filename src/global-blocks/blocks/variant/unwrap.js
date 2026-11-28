import { cloneBlock } from '@wordpress/blocks';
import { dispatch, select } from '@wordpress/data';
import { __ } from '@wordpress/i18n';

/**
 * Get the variants that came from the same pattern as a variant.
 *
 * A pattern's variants sit next to each other, with the fallback first, so a
 * run of adjacent variants is split wherever another fallback starts.
 *
 * @param {object} blockEditor The core/block-editor selectors.
 * @param {string} clientId    A variant block's client ID.
 * @returns {string[]} The client IDs of the variants in the group.
 */
export const getVariantRun = ( blockEditor, clientId ) => {
	const siblings = blockEditor.getBlockOrder( blockEditor.getBlockRootClientId( clientId ) || '' );
	const isVariant = id => blockEditor.getBlockName( id ) === 'altis/variant';
	const isFallback = id => !! blockEditor.getBlockAttributes( id )?.fallback;
	const index = siblings.indexOf( clientId );
	let start = index;
	let end = index;

	while ( ! isFallback( siblings[ start ] ) && start > 0 && isVariant( siblings[ start - 1 ] ) ) {
		start--;
	}
	while ( end < siblings.length - 1 && isVariant( siblings[ end + 1 ] ) && ! isFallback( siblings[ end + 1 ] ) ) {
		end++;
	}

	return siblings.slice( start, end + 1 );
};

/**
 * Replace a run of sibling variant blocks with one variant's content.
 *
 * @param {string[]} clientIds    The variant blocks' client IDs.
 * @param {string}   keepClientId The client ID of the variant to keep.
 * @returns {?object} The kept variant block, or null if nothing was replaced.
 */
export const keepVariant = ( clientIds, keepClientId ) => {
	const blockEditor = select( 'core/block-editor' );
	const variants = clientIds.map( clientId => blockEditor.getBlock( clientId ) ).filter( Boolean );
	const kept = variants.find( variant => variant.clientId === keepClientId );
	if ( ! kept ) {
		return null;
	}

	// replaceBlocks() does nothing if any block can't go here, so check first.
	const rootClientId = blockEditor.getBlockRootClientId( kept.clientId );
	if ( kept.innerBlocks.some( block => ! blockEditor.canInsertBlockType( block.name, rootClientId ) ) ) {
		return null;
	}

	const { replaceBlocks, selectBlock } = dispatch( 'core/block-editor' );
	const blocks = kept.innerBlocks.map( block => cloneBlock( block ) );
	const siblings = blockEditor.getBlockOrder( rootClientId || '' );
	const neighbour = siblings[ siblings.indexOf( variants[0].clientId ) - 1 ]
		?? siblings[ siblings.indexOf( variants[ variants.length - 1 ].clientId ) + 1 ]
		?? rootClientId;
	replaceBlocks( variants.map( variant => variant.clientId ), blocks );

	// Keep the user's place, since the clicked button is gone. With nothing
	// kept, select the block next to where the variants were.
	const selected = blocks[0]?.clientId ?? neighbour;
	if ( selected ) {
		selectBlock( selected );
	}

	return kept;
};

/**
 * Tell the user how keeping a variant went.
 *
 * @param {?object} kept The kept variant block, or null if nothing was replaced.
 */
export const noticeKeptVariant = kept => {
	const { createInfoNotice, createWarningNotice } = dispatch( 'core/notices' );
	const notice = {
		id: 'altis-keep-variant',
		type: 'snackbar',
	};

	if ( ! kept ) {
		createWarningNotice( __( 'This variant\'s content can\'t be placed here, so the variants were left as they are.', 'altis' ), notice );
		return;
	}

	createInfoNotice(
		kept.innerBlocks.length
			? __( 'Kept this variant\'s content and removed the other variants.', 'altis' )
			: __( 'This variant was empty, so the variants were removed and no content was kept.', 'altis' ),
		notice
	);
};
