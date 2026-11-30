import type { BlockInstance } from '@wordpress/blocks';

/**
 * Selectors as `select( store )` returns them: the leading `state` argument is removed.
 */
export type CurriedSelectors<S> = {
	[ K in keyof S ]: S[ K ] extends ( state: never, ...args: infer P ) => infer R ? ( ...args: P ) => R : S[ K ];
};

/**
 * The `select` argument of a `useSelect()` callback, narrowed to one registered store.
 */
export type SelectFor<Store, Selectors> = ( store: Store ) => Selectors;

/**
 * The `core/editor` selectors used by the plugin.
 */
export interface EditorSelectors {
	getCurrentPostId(): number | undefined;
	getCurrentPostType(): string | undefined;
	getCurrentPost(): { id: number };
	getEditedPostAttribute( attribute: string ): unknown;
}

/**
 * The `core/block-editor` selectors used by the plugin.
 */
export interface BlockEditorSelectors {
	getBlocks(): BlockInstance[];
	getBlock( clientId: string ): BlockInstance | null;
	getBlocksByClientId( clientIds: string[] ): BlockInstance[];
	getBlockName( clientId: string ): string | null;
	getBlockAttributes( clientId: string ): Record<string, unknown> | null;
	getBlockIndex( clientId: string ): number;
	getBlockOrder( rootClientId?: string ): string[];
	canMoveBlock( clientId: string ): boolean;
	canRemoveBlock( clientId: string ): boolean;
	canInsertBlocks( clientIds: string[], rootClientId?: string ): boolean;
	getSettings(): {
		onNavigateToEntityRecord?: ( record: { postId: number, postType: string } ) => void,
	};
}

/**
 * The `core` entity selectors used by the plugin.
 */
export interface CoreSelectors {
	getEntityRecord<T = unknown>( kind: string, name: string, key: number | string ): T | undefined;
	getEditedEntityRecord<T = unknown>( kind: string, name: string, key: number | string ): T | undefined;
}
