// eslint-disable-next-line import/named
import { Moment } from 'moment';

import { Audience, Rule } from '../audiences/types';

export interface LiftStats {
	views: number,
	conversions: number,
	fallback: {
		views: number,
		conversions: number,
	},
	personalized: {
		views: number,
		conversions: number,
	},
}

export type Post = {
	id: number,
	slug: string,
	type: {
		name: string,
		label: string,
	},
	author: {
		ID: number,
		name: string,
		avatar: string,
	},
	title: string,
	url: string | null,
	editUrl: string | null,
	views: number,
	lift: LiftStats | null,
	goal?: string,
	blockType: 'standard' | 'abtest' | 'personalization',
	rawContent?: string,
	[ k: string ]: any,
}

export type PostUpdateObject = {
	id: number,
	title?: string,
	type?: {
		name?: string,
		label?: string,
	},
	blocks?: number[],
	[ k: string ]: any,
}

export type UpdatablePost = Post | PostUpdateObject;

export type PostType = {
	singular_label: string,
	label: string,
	name: string,
}

export type PostMap = {
	[ k: number ]: Post,
}

export type HistogramDiff = {
	previous: {
		views: number,
		by_date: {
			index: number,
			count: number,
		}[],
	},
	current: {
		views: number,
		by_date: {
			index: number,
			count: number,
		}[],
	},
}

export type HistogramDiffs = {
	[ k: string ]: HistogramDiff,
}

export type InitialData = {
	postTypes: PostType[],
	tracking: {
		opt_in: boolean,
	},
	user: {
		id?: number,
		name: string,
		canViewAnalytics?: boolean,
		canViewInsights?: boolean,
	},
	welcomed: boolean,
	version: string,
	screen: string,
	location: string,
	onboarding: {
		connected_at: number | false,
		first_test_created: number | false,
		authorize_url: string,
		setup_url: string,
	},
	outbound_tracking_enabled: boolean,
}

export interface StatGroup {
	[ k: string ]: number,
}

export interface GroupedStatistics {
	summary: {
		views: number,
		visitors: number,
		search: StatGroup,
		lift?: LiftStats,
		bounce: number,
		returning: number,
		engaged?: {
			total_seconds: number,
			avg_seconds: number,
			pageviews: number,
			sessions: number,
			first_seen: string | null,
		},
	},
	by_browser: StatGroup,
	by_country: StatGroup,
	by_device: StatGroup,
	by_os: StatGroup,
	by_referer: StatGroup,
	by_user: StatGroup,
	by_url: StatGroup,
	by_search_term: StatGroup,
	by_outbound_host?: StatGroup,
	by_campaign?: StatGroup,
	by_source_campaign?: StatGroup,
	by_source_medium?: StatGroup,
}

export interface IntervalStat {
	views: number,
	visitors: number,
}

export interface IntervalStats {
	[ k: string ]: IntervalStat,
}

// Stable data keys for referrer composition. Display labels are translated at
// render time so locale changes cannot break series matching.
export const DIRECT_SEGMENT_KEY = '__direct__';

export const OTHER_SEGMENT_KEY = '__other__';

/** The server caps composition keys to this palette's three slots. */
export const SEGMENT_COLORS = [ 'var(--color-brand)', '#B57BFF', '#D4B8FF' ] as const;

export interface IntervalSegmentsResult {
	dimension: 'referer',
	keys: string[],
	by_interval: {
		[ date: string ]: {
			[ segmentKey: string ]: number,
		},
	},
	/** A failed composition query is not equivalent to an empty window. */
	status?: 'ready' | 'unavailable',
}

export interface StatsResult {
	by_interval: IntervalStats,
	stats: GroupedStatistics,
	/** Present when /stats was requested with `segments=referer`. */
	segments?: IntervalSegmentsResult,
}

export interface DiffsResult {
	[ k: string ]: HistogramDiff,
}

export interface Period {
	start?: Moment,
	end?: Moment,
	tz?: string,
}

export type Duration = 'PT30M' | 'TODAY' | 'YESTERDAY' | 'P7D' | 'P14D' | 'P30D' | 'P60D' | 'P90D' | 'P1M' | Period;
export type SelectableDate = Period | Duration;

export type PeriodObject = {
	diff: Duration | null,
	label: string,
	period_label: string,
	value: Duration,
	defaultInterval?: number,
	intervals: {
		interval: string,
		label: string,
	}[],
};

export type CustomFilters = {
	[ k: string ]: {
		label: string,
		callback: Function,
	}
}

export interface Filter {
	path?: string,
	time?: number,
	audience?: Audience,
	audienceId?: number,
	audienceName?: string,
	// Generic event-level dimension filters: whitelisted field key => value.
	// Clicking a breakdown row sets one of these so the view filters to that
	// exact value (Plausible-style). Keys must match the server-side whitelist
	// (see get_dimension_field_map() in inc/api/namespace.php).
	dimensions?: Record<string, string>,
}

export type AggregationField = 'by_url' | 'by_country' | 'by_browser' | 'by_os' | 'by_referer' | 'by_search_term';

export type QueryArgs = {
	diff?: SelectableDate,
	end?: string | Moment,
	period?: SelectableDate,
	interval?: 'P1D' | 'PT1M' | 'PT1H' | 'P7D',
	search?: string,
	start?: string | Moment,
	type?: string | null,
	user?: number | null,
	page?: number,
	time?: number,
	filter?: Filter,
	include?: number | number[],
	refresh?: number,
	ids?: number[],
	aggregations?: AggregationField[],
	/** Include composition in the same authoritative /stats response. */
	segments?: 'referer',
};

export interface State {
	posts: {
		[ k: number ]: Post,
	},
	queries: {
		[ k: string ]: number[]
	},
	stats: {
		[ k: string ]: StatsResult,
	},
	diffs: {
		[ k: string ]: {
			[ k: string ]: HistogramDiff,
		}
	},
	isLoading: boolean,
	isLoadingStats: boolean,
	isLoadingDiffs: boolean,
	isUpdating: boolean,
	statsError: string | null,
	postsError?: string | null,
	pagination: {
		total: number,
		pages: number,
	},
}

export interface StandardAction {
	type: string,
}
export interface RefreshPostsAction extends StandardAction {
	type: 'REFRESH_POSTS',
}
export interface SetPostsAction extends StandardAction {
	type: 'SET_POSTS',
	posts: Post[],
	key: string,
}
export interface SetPostAction extends StandardAction {
	type: 'SET_POST',
	post: UpdatablePost,
}
export interface RemovePostAction extends StandardAction {
	type: 'REMOVE_POST',
	id: number,
}
export interface SetStatsAction extends StandardAction {
	type: 'SET_STATS',
	stats: StatsResult,
	key: string,
}

export interface SetDiffsAction extends StandardAction {
	type: 'SET_DIFFS',
	diffs: DiffsResult,
	key: string,
}

export interface RefreshStatsAction extends StandardAction {
	type: 'REFRESH_STATS',
}

export interface SetStatsErrorAction extends StandardAction {
	type: 'SET_STATS_ERROR',
	error: string | null,
}

export interface SetPostsErrorAction extends StandardAction {
	type: 'SET_POSTS_ERROR',
	error: string | null,
}

export interface SetIsLoadingAction extends StandardAction {
	type: 'SET_IS_LOADING',
	isLoading: State['isLoading'],
}

export interface SetIsLoadingStatsAction extends StandardAction {
	type: 'SET_IS_LOADING_STATS',
	isLoading: State['isLoadingStats'],
}

export interface SetIsLoadingDiffsAction extends StandardAction {
	type: 'SET_IS_LOADING_DIFFS',
	isLoading: State['isLoadingDiffs'],
}

export interface SetIsUpdatingAction extends StandardAction {
	type: 'SET_IS_UPDATING',
	isUpdating: State['isUpdating'],
}

export interface SetPaginationAction extends StandardAction {
	type: 'SET_PAGINATION',
	total: number,
	pages: number,
}

export type Action = SetPostsAction | SetPostAction | SetStatsAction | SetIsLoadingAction
					| SetIsLoadingStatsAction | SetPaginationAction | RemovePostAction | RefreshPostsAction
					| RefreshStatsAction | SetDiffsAction | SetIsLoadingDiffsAction | SetIsUpdatingAction
					| SetPostsErrorAction | SetStatsErrorAction;

export interface BlockFillProps {
	data?: StatsResult,
	onAddRule( rule: Rule ): void,
	onUpdateFilter( callback: ( filter: Filter ) => Filter ): void,
}

/**
 * Convert a number into a short string representation eg 3k.
 *
 * @param {number} metric The metric to get a condensed version of.
 * @param {string} suffix The unit or suffix to append.
 * @returns {string} The metric compacted for display.
 */
export const compactMetric = ( metric : number, suffix : string = '' ) => {
	if ( isNaN( metric ) ) {
		return '0';
	}

	// Infinity can happen with percentage calculations.
	if ( ! isFinite( metric ) ) {
		return '';
	}

	let volumeSuffix = '';
	let value = metric;
	const positiveMetric = metric < 0 ? metric * -1 : metric;

	// Thousands.
	if ( positiveMetric >= 1000 ) {
		volumeSuffix = 'k';
		value = metric / 1000;
	}

	// Millions.
	if ( positiveMetric >= 1000000 ) {
		volumeSuffix = 'M';
		value = metric / 1000000;
	}

	// Below 10 we use a fixed single decimal point eg. 2.3k, 1.4M.
	if ( value < 10 && value > -10 ) {
		value = ! Number.isInteger( value ) ? parseFloat( value.toFixed( 1 ) ) : value;
	} else {
		value = Math.round( value );
	}

	return `${ value }${ volumeSuffix }${ suffix }`;
};

export const getConversionRate = ( conversions: number, views: number ) => conversions / views * 100;

export const getLift = ( current: number, previous: number ) => ( ( current - previous ) / previous ) * 100;

export const getConversionRateLift = (
	fallback: LiftStats['fallback'],
	personalized: LiftStats['personalized']
) => {
	const fallbackRate = getConversionRate( fallback.conversions, fallback.views );
	const personalizedRate = getConversionRate( personalized.conversions, personalized.views );
	return getLift( personalizedRate, fallbackRate );
};

/**
 * Track a user action/event to PostHog.
 *
 * @param {string} event Event name in snake_case.
 * @param {Object} properties Additional details/properties of the event.
 *
 * @returns {void}
 */
export function trackEvent( event: string, properties: { [ k: string ]: any } = {} ) {
	const posthog = window.posthog?.accelerate;
	if ( ! posthog ) {
		return;
	}

	const payload: { [ k: string ]: any } = {
		source: 'plugin',
		page: window.location.pathname,
		domain: ( window as any ).accelerateTelemetryDomain || undefined,
		...properties,
	};

	const siteGroup = ( window as any ).accelerateTelemetrySiteGroup;
	if ( siteGroup ) {
		payload.$groups = {
			...( properties.$groups || {} ),
			site: siteGroup,
		};
	}

	posthog.capture( event, payload );
}

/**
 * Stop Accelerate's PostHog instance sending events from this page.
 *
 * @returns {void}
 */
export function stopTracking() {
	window.posthog?.accelerate?.opt_out_capturing();
}

/**
 * Pads numbers with a leading zero.
 *
 * @param {number} value Number to pad with leading zero.
 * @returns
 */
export function padLeft( value: number ) {
	return ( '0' + value ).replace( /0(\d\d)/, '$1' );
}

/**
 * Converts from standard REST API to Top endpoint post shape.
 *
 * @param {object} post Standard REST API Post object.
 * @returns {Post} Modified post object.
 */
export function convertPostResponse( post: { [ k:string ] : any } ) : Omit<Post, 'blockType'> {
	const modified = {
		id: post.id,
		title: post.title.rendered,
		slug: '',
		type: {
			name: post.type,
			label: '',
		},
		author: {
			ID: post.author,
			name: '',
			avatar: '',
		},
		url: null,
		editUrl: null,
		views: 0,
		lift: null,
	};
	if ( post?.title?.rendered ) {
		modified.title = post.title.rendered;
	}

	return modified;
}

/**
 * Get Bayesian P2BB as percentage.
 *
 * @param {number} p2bb Pre-calculated P2BB value (0-1) from backend Bayesian analysis
 * @param {number} rate Legacy parameter (ignored)
 * @param {number} maxRate Legacy parameter (ignored)
 * @returns {number} P2BB as percentage (0-100)
 */
export function getP2BB( p2bb: number, rate: number = 0, maxRate: number = 1 ): number {
	// p2bb now comes pre-calculated from PHP Bayesian analysis
	// Convert 0-1 probability to 0-100 percentage
	return Math.max( 0, Math.min( 100, p2bb * 100 ) );
}
