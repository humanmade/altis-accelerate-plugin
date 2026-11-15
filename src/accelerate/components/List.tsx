import React, { useEffect, useRef, useState } from 'react';

import apiFetch from '@wordpress/api-fetch';
import { useSelect } from '@wordpress/data';
import { __, sprintf } from '@wordpress/i18n';
import { addQueryArgs } from '@wordpress/url';

import {
	Pagination,
	PaginationContent,
	PaginationEllipsis,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from '../../components/ui/pagination';
import { resolveSelectedDate as resolveSelectedDateForList, type AccelerateSelect } from '../../data';
import { usePersistentState } from '../../data/hooks';
import { periods } from '../../data/periods';
import { Duration, InitialData, Post, State, CustomFilters, HistogramDiffs, PostType } from '../../utils/admin';

import ListFilters from './ListFilters';
import ListItem from './ListItem';
import ListItemPlaceholder from './ListItemPlaceholder';

import { EmptyState } from '@/components/EmptyState';
import { EmptyStatePreview } from '@/components/EmptyStatePreview';
import { Button } from '@/components/ui/button';

import './List.scss';

let resultsTimer: ReturnType<typeof setTimeout> | undefined;

function generatePageNumbers( current: number, total: number ): ( number | string )[] {
	if ( total <= 7 ) {
		return Array.from( { length: total }, ( _, i ) => i + 1 );
	}

	const pages: ( number | string )[] = [ 1 ];

	if ( current > 3 ) {
		pages.push( '...' );
	}

	for ( let i = Math.max( 2, current - 1 ); i <= Math.min( total - 1, current + 1 ); i++ ) {
		pages.push( i );
	}

	if ( current < total - 2 ) {
		pages.push( '...' );
	}

	pages.push( total );

	return pages;
}

type Props = {
	listId: string,
	searchPlaceholder: string,
	postTypes: InitialData[ 'postTypes' ],
	postType?: PostType,
	currentUser: InitialData[ 'user' ],
	period: Duration,
	filters: string[],
	onAddNewItem?: Function,
	onManageItem?: Function,
	actions?: {
		[ k: string ]: Function
	},
	postId?: number | null,
	refresh?: number,
	onSetPeriod: ( value: Duration ) => void,
	onSetPostId?: ( id: number | null ) => void,
	hidePeriodFilter?: boolean,
};

export default function List( props: Props ) {
	const {
		listId,
		searchPlaceholder,
		currentUser,
		postType,
		postTypes,
		period,
		filters,
		onAddNewItem,
		onManageItem,
		actions,
		postId,
		refresh = 0,
		onSetPeriod,
		onSetPostId = () => {},
		hidePeriodFilter,
	} = props;

	// Filters.
	const [ customFilter, setCustomFilter ] = usePersistentState<string>( `${ listId }-filter`, filters[0] );
	const [ search, setSearch ] = useState<string>( '' );
	const [ type, setType ] = usePersistentState<string | null>( `${ listId }-type`, postType?.name || null );
	const [ user, setUser ] = usePersistentState<number | null>( `${ listId }-user`, null );
	const [ page, setPage ] = useState<number>( 1 );
	const [ showNoResults, setShowNoResults ] = useState<boolean>( false );

	// Handle selecting single item.
	useEffect( () => {
		if ( postId ) {
			setCustomFilter( 'selected' );
		}
	}, [ postId, setCustomFilter ] );

	const {
		posts,
		pagination,
		isLoading,
		postsError,
	} = useSelect( ( select: AccelerateSelect ) => {
		return {
			posts: select( 'accelerate' ).getPosts( {
				period,
				search,
				type,
				user,
				page,
				include: postId ? [ postId ] : [],
				refresh,
			}, true ),
			pagination: select( 'accelerate' ).getPagination(),
			isLoading: select( 'accelerate' ).getIsLoading(),
			postsError: select( 'accelerate' ).getPostsError(),
		};
	}, [ search, page, type, user, period, postId, refresh ] );

	// Delay showing no results output.
	useEffect( () => {
		clearTimeout( resultsTimer );
		setShowNoResults( false );
		if ( ! isLoading ) {
			resultsTimer = setTimeout( () => {
				setShowNoResults( true );
			}, 1000 );
		}
	}, [ setShowNoResults, isLoading ] );

	const histogramDiffs: HistogramDiffs = useSelect( ( select: AccelerateSelect ) => {
		const postIds = posts.map( ( p: Post ) => p.id );
		if ( postIds.length === 0 ) {
			return {};
		}
		return select( 'accelerate' ).getDiffs( {
			ids: postIds,
			period,
		} );
	}, [ posts, period ] );

	const currentPeriod = periods.find( p => p.value === period ) || periods[0];

	// Fetch by_url aggregation directly to avoid creating a duplicate store
	// resolver (aggregations in getStats args produces a different resolver key).
	const [ maxViewsPerUrl, setMaxViewsPerUrl ] = useState<number>( 0 );
	const byUrlPeriodRef = useRef<Duration | ''>( '' );
	useEffect( () => {
		const periodKey = currentPeriod.value;
		if ( byUrlPeriodRef.current === periodKey ) {
			return;
		}
		byUrlPeriodRef.current = periodKey;
		// @ts-expect-error BUG: this passes the PeriodObject where resolveSelectedDate() expects its `value`.
		const { start, end } = resolveSelectedDateForList( currentPeriod );
		apiFetch<Record<string, Record<string, number>>>( {
			path: addQueryArgs( '/accelerate/v1/stats/aggregations', {
				start: start.toISOString(),
				end: end.toISOString(),
				interval: currentPeriod.intervals[0].interval,
				fields: 'by_url',
			} ),
		} ).then( aggs => {
			if ( byUrlPeriodRef.current !== periodKey ) {
				return;
			}
			setMaxViewsPerUrl( Math.max( 0, ...Object.values( aggs?.by_url || {} ) ) );
		} ).catch( () => {} );
	}, [ currentPeriod ] );

	const customFilters: CustomFilters = {
		selected: {
			label: __( 'Selected', 'altis' ),
			callback: () => {},
		},
		all: {
			label: __( 'All', 'altis' ),
			callback: () => {
				setType( postType?.name || null );
				setUser( null );
			},
		},
		blocks: {
			label: __( 'Blocks', 'altis' ),
			callback: () => {
				setType( 'wp_block' );
				setUser( null );
			},
		},
		mine: {
			label: __( 'My Content', 'altis' ),
			callback: () => {
				setType( postType?.name || null );
				setUser( currentUser.id || 1 );
			},
		},
	};

	const enabledCustomFilters: CustomFilters = filters.reduce( ( all, filter ) => {
		all[ filter ] = customFilters[ filter ];
		return all;
	}, {} as CustomFilters );

	function onSetCustomFilter( filter: string ) {
		setShowNoResults( false );
		setPage( 1 );
		setCustomFilter( filter );
		onSetPostId( null );

		customFilters[ filter ].callback( filter );
	}

	const redirectAddNewItem = function ( type: string ) {
		window.location.href = '/wp-admin/post-new.php?post_type=' + type;
	};

	return (
		<div className="List tailwind">
			<div className="table-wrap">
				<ListFilters
					customFilter={ customFilter }
					customFilters={ enabledCustomFilters }
					hidePeriodFilter={ hidePeriodFilter }
					listId={ listId }
					period={ period }
					periods={ periods }
					postTypes={ postTypes }
					searchPlaceholder={ searchPlaceholder }
					onAddNewItem={ onAddNewItem || redirectAddNewItem }
					onSetCustomFilter={ onSetCustomFilter }
					onSetPeriod={ period => {
						setShowNoResults( false );
						setPage( 1 );
						onSetPostId( null );
						onSetPeriod( period );
					} }
					onSetSearch={ value => {
						setShowNoResults( false );
						setPage( 1 );
						onSetPostId( null );
						setSearch( value );
					} }
				/>
				<div className="table-content">
					<table>
						<thead>
							<tr>
								{ postType?.name === 'broadcast' ? <th>&nbsp;</th> : null }
								<th className="table-header-thumbnail">&nbsp;</th>
								<th className="table-header-name">&nbsp;</th>
								<th className="table-header-traffic">
									<svg aria-hidden="true" fill="currentColor" height="16" viewBox="0 0 20 20" width="16" xmlns="http://www.w3.org/2000/svg">
										<path clipRule="evenodd" d="M10 3a.75.75 0 01.75.75v10.638l3.96-4.158a.75.75 0 111.08 1.04l-5.25 5.5a.75.75 0 01-1.08 0l-5.25-5.5a.75.75 0 111.08-1.04l3.96 4.158V3.75A.75.75 0 0110 3z" fillRule="evenodd" />
									</svg>
									<span>{ sprintf(
										// translators: %s is the selected period label (e.g. "Realtime", "Today", "7-Day").
										__( '%s Views', 'altis' ),
										currentPeriod.period_label
									) }</span>
								</th>
								<th className="table-header-lift">{ __( 'Conversion %', 'altis' ) }</th>
								<th className="table-header-meta">{ __( 'Actions', 'altis' ) }</th>
							</tr>
						</thead>
						<tbody aria-live="polite">
							{ posts.length > 0 && posts.map( post => (
								<ListItem
									key={ post.id }
									actions={ actions }
									histogramDiffs={ histogramDiffs }
									item={ post }
									listId={ listId }
									maxViewsPerUrl={ maxViewsPerUrl }
									period={ period }
									onManage={ onManageItem }
								/>
							) ) }
							{ postsError ? (
								<tr><td colSpan={ postType?.name === 'broadcast' ? 6 : 5 }>
									<EmptyState
										action={ <Button variant="outline" onClick={ () => window.location.reload() }>{ __( 'Try again', 'altis' ) }</Button> }
										description={ __( 'Please try again to load this list.', 'altis' ) }
										title={ __( 'Unable to load content', 'altis' ) }
									/>
								</td></tr>
							) : isLoading || ( posts.length === 0 && ! showNoResults )
								? [ ...Array( 10 ) ].map( ( _, i ) => (
									<ListItemPlaceholder
										key={ i }
										i={ i }
										isNestable={ postType?.name === 'broadcast' }
									/>
								)
								)
								: posts.length === 0 && showNoResults && (
									<tr>
										<td colSpan={ postType?.name === 'broadcast' ? 6 : 5 }>
											{ postType?.name === 'broadcast' ? (
												<EmptyStatePreview preview={
													<table><tbody>{ [ 0, 1, 2, 3 ].map( i => <ListItemPlaceholder key={ i } i={ i } isNestable /> ) }</tbody></table>
												}>
													<EmptyState
														action={ ! search && customFilter === 'all' ? (
															<Button onClick={ () => ( onAddNewItem || redirectAddNewItem )( 'broadcast' ) }>
																{ __( 'Add Broadcast', 'altis' ) }
															</Button>
														) : undefined }
														description={ search || customFilter !== 'all'
															? __( 'Try adjusting your search or filters.', 'altis' )
															: __( 'Create a broadcast to manage content across your site from one place.', 'altis' ) }
														title={ search || customFilter !== 'all' ? __( 'No matching broadcasts', 'altis' ) : __( 'No broadcasts yet', 'altis' ) }
													/>
												</EmptyStatePreview>
											) : (
												<EmptyState
													className="py-8"
													description={ __( 'Try adjusting your search or filters.', 'altis' ) }
													title={ __( 'No content found', 'altis' ) }
												/>
											) }
										</td>
									</tr>
								) }
						</tbody>
					</table>
					{ pagination.total > 0 && pagination.pages > 1 && (
						<div className="table-footer">
							<Pagination>
								<PaginationContent>
									<PaginationItem>
										<PaginationPrevious
											className={ page <= 1 ? 'pointer-events-none opacity-50' : 'cursor-pointer' }
											onClick={ () => page > 1 && setPage( page - 1 ) }
										/>
									</PaginationItem>

									{ generatePageNumbers( page, pagination.pages ).map( ( pageNum, i ) => (
										<PaginationItem key={ i }>
											{ pageNum === '...' ? (
												<PaginationEllipsis />
											) : (
												<PaginationLink
													className="cursor-pointer"
													isActive={ page === pageNum }
													onClick={ () => setPage( pageNum as number ) }
												>
													{ pageNum }
												</PaginationLink>
											) }
										</PaginationItem>
									) ) }

									<PaginationItem>
										<PaginationNext
											className={ page >= pagination.pages ? 'pointer-events-none opacity-50' : 'cursor-pointer' }
											onClick={ () => page < pagination.pages && setPage( page + 1 ) }
										/>
									</PaginationItem>
								</PaginationContent>
							</Pagination>
							<span className="current-page">{ sprintf( __( 'Page %d of %d ', 'altis' ), page, pagination.pages ) }</span>
						</div>
					) }
				</div>
			</div>
		</div>
	);
}
