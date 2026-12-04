import type { ReactComponentLike } from 'prop-types';

import type { Field } from './audiences/types';

declare global {
	interface Window {
		// Set by wp_localize_script() in inc/dashboard/namespace.php and inc/broadcast/namespace.php.
		AltisAccelerateDashboardData: {
			api_namespace?: string,
			post_types: {
				name: string,
				label: string,
				singular_label: string,
			}[],
			version: string,
			home_url?: string,
			screen: string,
			location?: string,
			tracking: {
				opt_in: boolean,
			},
			user: {
				id?: number,
				name: string,
				canViewAnalytics?: boolean,
				canViewInsights?: boolean,
			},
			id?: number,
			welcomed: boolean,
			title?: string,
			onboarding: {
				connected_at: number | false,
				first_test_created: number | false,
				authorize_url: string,
				setup_url: string,
			},
			outbound_tracking_enabled: boolean,
			previewStyles?: { css: string }[],
			timezone?: {
				string: string,
				offset: number,
			},
		};
		// Set by wp_localize_script() in inc/experiments/namespace.php.
		AccelerateExperimentsData?: {
			headingFontFamily?: string,
		};
		// Other plugins may load PostHog too. Accelerate only uses its named instance.
		posthog?: {
			accelerate?: {
				capture: ( event: string, payload?: Record<string, unknown> ) => void,
				opt_out_capturing: () => void,
			},
		};
		// Set by wp_add_inline_script() in inc/audiences/namespace.php, inc/blocks/namespace.php,
		// inc/blocks/broadcast/register.php and inc/experiments/namespace.php.
		Altis?: {
			Analytics?: {
				BuildURL?: string,
				Audiences?: {
					Fields?: Field[],
				},
				Broadcast?: {
					ManagerURL?: string,
				},
				Experiments?: {
					BuildURL?: string,
					Goals?: Record<string, {
						label: string,
						name: string,
					}>,
					PostABTests?: Record<string, {
						label: string,
						singular_label: string,
						suggestion_prompt?: string | null,
					}>,
				},
				components?: Record<string, ReactComponentLike>,
				OutboundTracking?: boolean,
				Config?: {
					LogEndpoint?: string,
					AppId?: string,
					ExcludeBots?: boolean,
				},
			},
		};
	}

	// The WordPress script handles the page loads, such as wp-components and wp-i18n.
	// eslint-disable-next-line no-var
	var wp: {
		components: typeof import( '@wordpress/components' ),
		i18n: typeof import( '@wordpress/i18n' ),
		blockLibrary?: {
			registerCoreBlocks?: () => void,
		},
	};
}

export interface BlockAnalytics {
	loads: number,
	views: number,
	conversions: number,
	unique: {
		loads: number,
		views: number,
		conversions: number,
	},
	variants?: {
		id: number,
		loads: number,
		views: number,
		conversions: number,
		unique: {
			loads: number,
			views: number,
			conversions: number,
		},
	}[],
}

export interface ABTest {
	start_time: number, // JS timestamp.
	end_time: number, // JS timestamp.
	started: boolean,
	paused: boolean,
	results: {
		winner: number | null,
		variants: {
			p: number,
			rate: number,
		}[],
	},
}
