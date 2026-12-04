import type { ComponentType, Context } from 'react';

export interface SidebarTest {
	id: string;
	title: string;
	singleTitle: string;
	suggestionPrompt: string | null;
	component: ComponentType<any>;
	displayValue: ( value: unknown ) => unknown;
	dispatcher: () => object;
	selector: () => object;
}

export function getSidebarTests(): Record<string, SidebarTest>;

export const context: Context<SidebarTest>;
