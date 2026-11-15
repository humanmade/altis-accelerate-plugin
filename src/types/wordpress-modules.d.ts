import type { ComponentType, ReactNode } from 'react';

import type { BlockInstance } from '@wordpress/blocks';

declare module 'react-dom' {
	function render(
		element: ReactNode,
		container: Element | DocumentFragment,
		callback?: () => void
	): void;
}

declare module '@wordpress/block-editor' {
	const BlockPreview: ComponentType<{
		blocks: BlockInstance | BlockInstance[],
		viewportWidth?: number,
	}>;

	const BlockSettingsMenuControls: ComponentType<{
		children: ( props: { selectedClientIds: string[], onClose: () => void } ) => ReactNode,
	}>;
}
