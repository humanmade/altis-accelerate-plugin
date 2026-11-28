import { useBlockProps, useInnerBlocksProps, Warning } from '@wordpress/block-editor';
import { createBlock, cloneBlock } from '@wordpress/blocks';
import {
	Button,
	Placeholder,
} from '@wordpress/components';
import { compose, useInstanceId } from '@wordpress/compose';
import { select, useSelect, withSelect, withDispatch } from '@wordpress/data';
import { createInterpolateElement, useEffect } from '@wordpress/element';
import { __ } from '@wordpress/i18n';

import { AccelerateBlockIcon } from '../../utils/icons';

import Title from './components/Title';
import { mapSelectToProps } from './map-select-to-props';
import { getVariantRun, keepVariant, noticeKeptVariant } from './unwrap';

// TODO re-add variant validation.
// import VariantValidation from './components/Validation';

/**
 * Personalized content variant edit mode component.
 *
 * @param {React.ComponentProps} props The component props.
 * @returns {React.ReactNode} The variant edit mode component.
 */
const Edit = ( {
	hasChildBlocks,
	isChildSelected,
	isGlobalBlockPost,
	isPreviewMode,
	isSelected,
	isVisible,
	selectedVariant,
	selectedVariantBlockIndex,
	variantIndex,
	variantIndexes,
	onSelect,
	onSelectVariant,
} ) => {
	// Select the block parent if a variant is directly selected.
	useEffect( () => {
		if ( ! isPreviewMode && isSelected ) {
			onSelect();
		}
	}, [ isPreviewMode, isSelected, onSelect ] );

	// Ensure a variant is always visible.
	useEffect( () => {
		if ( isPreviewMode ) {
			return;
		}
		if ( variantIndexes.indexOf( selectedVariantBlockIndex ) < 0 || selectedVariantBlockIndex < 0 ) {
			onSelectVariant( variantIndexes[0] || 0 );
		}
	}, [ isPreviewMode, selectedVariantBlockIndex, variantIndexes, onSelectVariant ] );

	// If a child block is selected in some other way e.g. the outline view, show parent variant.
	useEffect( () => {
		if ( ! isPreviewMode && ! isVisible && isChildSelected && selectedVariantBlockIndex !== variantIndex ) {
			onSelectVariant( variantIndex );
		}
	}, [ isPreviewMode, isChildSelected, isVisible, variantIndex, selectedVariantBlockIndex, onSelectVariant ] );

	const props = {};

	const blockProps = useBlockProps( {
		className: 'accelerate-block-variant',
	} );

	const { children, ...innerBlocksProps } = useInnerBlocksProps( {
		...blockProps,
		...props,
	} );

	return (
		// marginTop: 0 fixes gap issue when hidden variants affect block-gap (#456)
		<div { ...innerBlocksProps } style={ {
			display: isVisible ? 'block' : 'none',
			marginTop: 0,
		} }>
			{ ! isGlobalBlockPost && ! hasChildBlocks && (
				<Placeholder
					icon={ AccelerateBlockIcon }
					label={ __( 'Empty variant', 'altis' ) }
				/>
			) }
			{ children }
		</div>
	);
};

/**
 * Edit mode for a variant that sits outside its pattern.
 *
 * Shows the variant's name and content, with a button to keep it in place of
 * its group. Nothing changes until someone clicks, so it works the same for a
 * pattern detached just now and for posts that were detached before.
 *
 * @param {React.ComponentProps} props The component props.
 * @returns {React.ReactNode} The variant's content under a warning.
 */
const OrphanEdit = ( { attributes, clientId, hasChildBlocks } ) => {
	// Not `accelerate-block-variant`: its styles hide the paragraphs after it,
	// which here are the post's own content.
	const blockProps = useBlockProps( {
		className: 'accelerate-block-variant-orphan',
	} );
	const { children, ...innerBlocksProps } = useInnerBlocksProps( blockProps );
	const titleId = useInstanceId( OrphanEdit, 'altis-orphan-variant-title' );

	// Only the adjacent variants came from the same pattern. Variants don't
	// store the pattern type, but only personalization uses audiences, and the
	// editor names its fallback "Fallback".
	const { index, isPersonalization } = useSelect( registrySelect => {
		const blockEditor = registrySelect( 'core/block-editor' );
		const run = getVariantRun( blockEditor, clientId );
		return {
			index: run.indexOf( clientId ),
			isPersonalization: run.some( id => {
				const variant = blockEditor.getBlockAttributes( id );
				return !! variant?.audience || ( !! variant?.fallback && variant.title === __( 'Fallback', 'altis' ) );
			} ),
		};
	}, [ clientId ] );

	const title = (
		<Title
			index={ index }
			placeholder={ __( 'No audience', 'altis' ) }
			type={ isPersonalization ? 'personalization' : 'abtest' }
			variant={ attributes }
		/>
	);

	return (
		// Variants are full width, which their pattern normally constrains.
		<div { ...innerBlocksProps } style={ {
			maxWidth: 'var(--wp--style--global--content-size)',
			marginInline: 'auto',
			padding: '0 1em 1em',
			border: '1px dashed',
		} }>
			<Warning
				actions={ [
					<Button
						key="keep"
						aria-describedby={ titleId }
						variant="primary"
						onClick={ () => noticeKeptVariant( keepVariant( getVariantRun( select( 'core/block-editor' ), clientId ), clientId ) ) }
					>
						{ __( 'Keep this variant', 'altis' ) }
					</Button>,
				] }
			>
				<strong id={ titleId }>
					{ hasChildBlocks
						? title
						/* translators: <title /> is the variant name. */
						: createInterpolateElement( __( '<title /> (empty)', 'altis' ), { title } ) }
				</strong>
				<br />
				{ __( 'This variant is outside its A/B test or personalization block, so visitors won\'t see it. Keep it to replace the other variants with its content.', 'altis' ) }
			</Warning>
			{ children }
		</div>
	);
};

/**
 * Pick the edit mode for a variant.
 *
 * @param {React.ComponentProps} props The component props.
 * @returns {React.ReactNode} The variant edit mode component.
 */
const VariantEdit = props => ( props.isOrphan ? <OrphanEdit { ...props } /> : <Edit { ...props } /> );

export default compose(
	withSelect( mapSelectToProps ),
	withDispatch( ( dispatch, ownProps, registry ) => {
		const { clientId, variants, parentPost } = ownProps;
		const { getBlockRootClientId, getBlock, getBlockIndex, getBlockOrder } = registry.select( 'core/block-editor' );
		const { selectBlock, insertBlock, removeBlock } = dispatch( 'core/block-editor' );
		const { set: setPreference } = dispatch( 'core/preferences' );

		// Get parent block client ID.
		const block = getBlock( clientId );
		const rootClientId = getBlockRootClientId( clientId );

		return {
			/**
			 * Move selection off the variant wrapper.
			 *
			 * Inside a post this selects the synced pattern block. In the pattern
			 * editor, where variants are top level, it selects the variant's last
			 * block without moving focus, so the inserter adds blocks inside it.
			 */
			onSelect: () => {
				if ( rootClientId ) {
					selectBlock( rootClientId );
					return;
				}
				const innerClientIds = getBlockOrder( clientId );
				if ( innerClientIds.length ) {
					selectBlock( innerClientIds[ innerClientIds.length - 1 ], null );
				}
			},
			onAddVariant: ( attributes = {} ) => {
				const newVariant = createBlock( 'altis/variant', attributes );
				insertBlock( newVariant, variants.length, rootClientId || '' );
				setPreference( 'altis/global-blocks', `${ parentPost.id }:variant`, getBlockIndex( newVariant.clientId ) );
				selectBlock( newVariant.clientId );
			},
			onCloneVariant: ( attributes = {} ) => {
				const newVariant = cloneBlock( block, {
					title: null,
					fallback: false,
					audience: null,
					...attributes,
				} );
				insertBlock( newVariant, variants.length, rootClientId || '' );
				setPreference( 'altis/global-blocks', `${ parentPost.id }:variant`, getBlockIndex( newVariant.clientId ) );
				selectBlock( newVariant.clientId );
			},
			onRemoveVariant: () => removeBlock( clientId ),
			onSelectVariant: ( variantId = 0 ) => {
				setPreference( 'altis/global-blocks', `${ parentPost.id }:variant`, variantId );
			},
		};
	} )
)( VariantEdit );
