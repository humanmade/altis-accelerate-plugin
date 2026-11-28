<?php
/**
 * Audiences.
 *
 * @package altis-accelerate
 *
 * phpcs:disable WordPress.DB.PreparedSQL.InterpolatedNotPrepared
 */

namespace Altis\Accelerate\Audiences;

use Altis\Accelerate\Utils;
use WP_Query;

const COMPARISON_OPERATORS = [
	'=',
	'!=',
	'*=',
	'!*',
	'^=',
	'gte',
	'lte',
	'gt',
	'lt',
];
const POST_TYPE = 'audience';

/**
 * Set up the Audiences UI and backend.
 */
function setup() {
	add_action( 'init', __NAMESPACE__ . '\\register_post_type' );
	add_action( 'init', __NAMESPACE__ . '\\register_default_event_data_maps' );
	add_action( 'admin_enqueue_scripts', __NAMESPACE__ . '\\register_scripts', 1 );
	add_action( 'admin_enqueue_scripts', __NAMESPACE__ . '\\admin_enqueue_scripts' );
	add_action( 'save_post_' . POST_TYPE, __NAMESPACE__ . '\\save_post', 10, 2 );
	add_action( 'admin_footer', __NAMESPACE__ . '\\modal_portal' );
	add_action( 'admin_menu', __NAMESPACE__ . '\\admin_page' );

	// Create fallback for capabilities.
	if ( ! defined( 'ALTIS_ACCELERATE_FALLBACK_CAPS' ) || ALTIS_ACCELERATE_FALLBACK_CAPS ) {
		add_filter( 'user_has_cap', __NAMESPACE__ . '\\maybe_grant_caps', 1 );
	}

	// Set menu order to minimum value when creating an audience.
	add_filter( 'wp_insert_post_data', __NAMESPACE__ . '\\set_menu_order', 10, 2 );

	// Default audience sorting query.
	add_action( 'pre_get_posts', __NAMESPACE__ . '\\pre_get_posts' );

	// Set up Audience REST API.
	add_action( 'rest_api_init', __NAMESPACE__ . '\\REST_API\\init' );

}

/**
 * Set up the audiences data store.
 */
function register_post_type() {
	register_extended_post_type(
		POST_TYPE,
		[
			'public' => false,
			'show_ui' => false,
			'supports' => [
				'title',
				'excerpt',
				'page-attributes',
				'revisions',
			],
			'menu_icon' => 'dashicons-groups',
			'menu_position' => 151,
			'show_in_rest' => true,
			'rest_controller_class' => __NAMESPACE__ . '\\REST_API\\Posts_Controller',
			'rest_base' => 'audiences',
			'hierarchical' => false,
			'capability_type' => [
				'audience',
				'audiences',
			],
			'map_meta_cap' => true,
		],
		[
			'singular' => __( 'Audience', 'altis' ),
			'plural' => __( 'Audiences', 'altis' ),
		]
	);
}

/**
 * Filters the user capabilities to grant the audience capabilities.
 *
 * Users who are able to edit pages will be able to edit audiences, unless
 * their role has explicitly had the capabilities removed.
 *
 * @since 4.9.0
 *
 * @param bool[] $allcaps An array of all the user's capabilities.
 * @return bool[] Filtered array of the user's capabilities.
 */
function maybe_grant_caps( $allcaps ) {
	$cap_map = [
		'edit_audiences' => 'edit_pages',
		'edit_others_audiences' => 'edit_others_pages',
		'publish_audiences' => 'publish_pages',
		'read_private_audiences' => 'read_private_pages',
		'delete_audiences' => 'delete_pages',
		'delete_private_audiences' => 'delete_private_pages',
		'delete_published_audiences' => 'delete_published_pages',
		'delete_others_audiences' => 'delete_others_pages',
		'edit_private_audiences' => 'edit_private_pages',
		'edit_published_audiences' => 'edit_published_pages',
	];

	foreach ( $cap_map as $cap => $fallback ) {
		// If the user doesn't have an explicit cap, use the capability set
		// as a fallback.
		if ( ! isset( $allcaps[ $cap ] ) && isset( $allcaps[ $fallback ] ) ) {
			$allcaps[ $cap ] = $allcaps[ $fallback ];
		}
	}

	return $allcaps;
}

/**
 * Sort audiences according to menu order (priority) by default.
 *
 * @param WP_Query $query The current query object.
 */
function pre_get_posts( WP_Query $query ) {
	// Must be an exact query for the audiences post type.
	if ( $query->get( 'post_type' ) !== POST_TYPE ) {
		return;
	}

	// Respect existing orderby settings.
	if ( $query->get( 'orderby' ) ) {
		return;
	}

	$query->set( 'orderby', [
		'menu_order' => 'ASC',
		'post_title' => 'ASC',
	] );
}

/**
 * Set up default event data mappings.
 */
function register_default_event_data_maps() {
	// User data.
	register_field( 'attributes.loggedIn', __( 'Logged In', 'altis' ), [
		'column' => 'attributes[\'loggedIn\']',
		'description' => __( 'Whether a user is logged in or not.', 'altis' ),
	] );

	// Traffic source data.
	register_field( 'endpoint.Attributes.initialReferer', __( 'First Referrer', 'altis' ), [
		'column' => 'initial_referer',
		'description' => __( 'The first external website a visitor arrived from', 'altis' ),
	] );
	register_field( 'endpoint.Attributes.referer', __( 'Referrer', 'altis' ), [
		'column' => 'referers',
		'description' => __( 'Any external website a visitor has ever arrived from', 'altis' ),
		'array' => true,
	] );
	register_field( 'attributes.referer', __( 'Current Referrer', 'altis' ), [
		'column' => 'referer',
		'description' => __( 'The previous URL a visitor came from for the current page view only', 'altis' ),
	] );

	// Device data.
	register_field( 'endpoint.Demographic.Model', __( 'Browser', 'altis' ), [
		'column' => 'model',
	] );
	register_field( 'endpoint.Demographic.ModelVersion', __( 'Browser version', 'altis' ), [
		'column' => 'model_version',
	] );
	register_field( 'endpoint.Demographic.Locale', __( 'Browser Locale', 'altis' ), [
		'column' => 'locale',
	] );
	register_field( 'endpoint.Demographic.Platform', __( 'Operating system', 'altis' ), [
		'column' => 'platform',
	] );
	register_field( 'endpoint.Demographic.PlatformVersion', __( 'Operating system version', 'altis' ), [
		'column' => 'platform_version',
	] );

	// Location data.
	register_field( 'endpoint.Location.Country', __( 'Country', 'altis' ), [
		'column' => 'country',
		'options' => '\\Altis\\Accelerate\\Utils\\get_countries',
		'disable_free_text' => true,
	] );

	// UTM Campaign parameters.
	register_field( 'endpoint.Attributes.initial_utm_campaign', __( 'First UTM Campaign', 'altis' ), [
		'column' => 'initial_utm_campaign',
	] );
	register_field( 'endpoint.Attributes.initial_utm_source', __( 'First UTM Source', 'altis' ), [
		'column' => 'initial_utm_source',
	] );
	register_field( 'endpoint.Attributes.initial_utm_medium', __( 'First UTM Medium', 'altis' ), [
		'column' => 'initial_utm_medium',
	] );
	register_field( 'endpoint.Attributes.initial_utm_term', __( 'First UTM Term', 'altis' ), [
		'column' => 'initial_utm_term',
	] );
	register_field( 'endpoint.Attributes.initial_utm_content', __( 'First UTM Content', 'altis' ), [
		'column' => 'initial_utm_content',
	] );
	register_field( 'endpoint.Attributes.utm_campaign', __( 'UTM Campaign', 'altis' ), [
		'column' => 'utm_campaign',
		'array' => true,
	] );
	register_field( 'endpoint.Attributes.utm_source', __( 'UTM Source', 'altis' ), [
		'column' => 'utm_source',
		'array' => true,
	] );
	register_field( 'endpoint.Attributes.utm_medium', __( 'UTM Medium', 'altis' ), [
		'column' => 'utm_medium',
		'array' => true,
	] );
	register_field( 'endpoint.Attributes.utm_term', __( 'UTM Term', 'altis' ), [
		'column' => 'utm_term',
		'array' => true,
	] );
	register_field( 'endpoint.Attributes.utm_content', __( 'UTM Content', 'altis' ), [
		'column' => 'utm_content',
		'array' => true,
	] );

	// Time based parameters.
	register_field( 'metrics.hour', __( 'Hour', 'altis' ), [
		'column' => 'metrics[\'hour\']',
		'description' => __( '24 hour clock format. For example 0 = midnight and 18 = 6pm.', 'altis' ),
	] );
	register_field( 'metrics.day', __( 'Day', 'altis' ), [
		'column' => 'metrics[\'day\']',
		'description' => __( 'Day of the week by number. 1 = Sunday, 2 = Monday and so on.' ),
	] );
	register_field( 'metrics.month', __( 'Month', 'altis' ), [
		'column' => 'metrics[\'month\']',
		'description' => __( 'Month by number. 1 = January and 12 = December.', 'altis' ),
	] );
	register_field( 'metrics.year', __( 'Year', 'altis' ), [
		'column' => 'metrics[\'year\']',
	] );

	// Sessions & page view counts.
	register_field( 'endpoint.Metrics.sessions', __( 'Sessions', 'altis' ), [
		'column' => 'endpoint_sessions',
		'description' => __( 'Total separate visits per endpoint.', 'altis' ),
	] );
	register_field( 'endpoint.Metrics.pageViews', __( 'Page views', 'altis' ), [
		'column' => 'endpoint_views',
		'description' => __( 'Total page views across all sessions.', 'altis' ),
	] );

	// Engaged time. Visitor-cumulative (like sessions / pageViews above): the
	// client folds each flushed engaged delta into endpoint.Metrics.engaged,
	// so this field has cross-page memory and is evaluable at page load —
	// per-event deltas would be meaningless for targeting. Stored in
	// milliseconds; the bare column keeps client-side audience matching and
	// the server query in the same unit.
	register_field( 'endpoint.Metrics.engaged', __( 'Engaged time (ms)', 'altis' ), [
		'column' => 'endpoint_metrics[\'engaged\']',
		'description' => __( 'Total active engaged time across all of a visitor\'s sessions, in milliseconds.', 'altis' ),
	] );
}

/**
 * Add audience management page.
 *
 * This is a React app placeholder.
 */
function admin_page() {
	add_submenu_page(
		'accelerate',
		__( 'Manage Audiences', 'altis' ),
		__( 'Audiences', 'altis' ),
		'edit_audiences',
		POST_TYPE,
		function () {
			printf(
				'<div id="altis-audience-manager">' .
				'<p class="loading"><span class="spinner is-active"></span> %s</p>' .
				'<noscript><div class="error msg">%s</div></noscript>' .
				'</div>',
				esc_html__( 'Loading...', 'altis' ),
				esc_html__( 'JavaScript is required to use the audience editor.', 'altis' )
			);
		},
		500
	);
}

/**
 * Output markup for the audience picker modal.
 */
function modal_portal() {
	echo '<div id="altis-analytics-audience-modal"></div>';
}

/**
 * Support saving the audience configuration the old school way.
 *
 * @param int $post_id The current audience post ID.
 */
function save_post( $post_id, $post = null ) {
	if ( ! isset( $_POST['altis_analytics_nonce'] ) ) {
		return;
	}

	if ( ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST['altis_analytics_nonce'] ) ), 'altis' ) ) {
		return;
	}

	if ( ! isset( $_POST['audience'] ) ) {
		return;
	}

	if ( defined( 'DOING_AUTOSAVE' ) && DOING_AUTOSAVE ) {
		return;
	}

	if ( ! is_array( $_POST['audience'] ) ) {
		return;
	}

	// phpcs:ignore WordPress.Security.ValidatedSanitizedInput.InputNotSanitized -- Validated against the audience schema in save_audience().
	save_audience( $post_id, wp_unslash( $_POST['audience'] ) );
}

/**
 * Saves an audience config to the given post ID.
 *
 * @param integer $post_id The post ID to save the audience to.
 * @param array $audience The audience configuration.
 * @return bool True on successful update or false on failure.
 */
function save_audience( int $post_id, array $audience ) : bool {
	// Clear errors.
	delete_post_meta( $post_id, 'audience_error' );

	// Validate using audience schema.
	$valid = rest_validate_value_from_schema( $audience, REST_API\get_audience_schema(), 'audience' );

	if ( is_wp_error( $valid ) ) {
		update_post_meta( $post_id, 'audience_error', wp_slash( $valid->get_error_message() ) );
		return false;
	}

	// Clear the client side audience config cache returned by get_audience_config().
	wp_cache_delete( 'audiences', 'altis.analytics' );

	// Set audience version.
	update_post_meta( $post_id, 'audience_version', 2 );

	// Save the audience configuration.
	return (bool) update_post_meta( $post_id, 'audience', wp_slash( $audience ) );
}

/**
 * Ensure the menu order value at the top when the audience is created.
 *
 * @param array $data The derived data so far before inserting the post.
 * @param array $postarr The $_POST array data.
 * @return array The modified data for creating the post.
 */
function set_menu_order( array $data, array $postarr ) : array {
	global $wpdb;

	// Don't do anything if this is an update.
	if ( ! empty( $postarr['ID'] ) ) {
		return $data;
	}

	// Check the post type we're creating.
	if ( $data['post_type'] !== POST_TYPE ) {
		return $data;
	}

	// Find the lowest sort order value for audiences.
	$min_order = $wpdb->get_col( $wpdb->prepare(
		"SELECT MIN(menu_order) FROM {$wpdb->posts} WHERE post_type = %s;",
		POST_TYPE
	) );

	// Menu order is the lowest minus 1 so it comes up top.
	$data['menu_order'] = intval( $min_order[0] ?? 0 ) - 1;

	return $data;
}

/**
 * Get the audience configuration data.
 *
 * @param int $post_id Audience post ID.
 * @return array|null
 */
function get_audience( int $post_id ) : ?array {
	return wp_unslash( get_post_meta( $post_id, 'audience', true ) ?: null );
}

/**
 * Get list of mapped analytics data fields.
 *
 * @return array
 */
function get_fields() : array {
	global $altis_analytics_event_data_maps;
	return array_values( $altis_analytics_event_data_maps ?: [] );
}

/**
 * Adds a database to field data mapping.
 *
 * @param string $field The field name on the client side in the endpoint object.
 * @param string $label A human readable label for the field.
 * @param array $options An optional object with further field attributes.
 */
function register_field( string $field, string $label, array $options = [] ) {
	global $altis_analytics_event_data_maps;
	if ( empty( $altis_analytics_event_data_maps ) ) {
		$altis_analytics_event_data_maps = [];
	}

	$altis_analytics_event_data_maps[ $field ] = [
		'name' => $field,
		'label' => $label,
		'type' => Utils\get_field_type( $field ),
		'options' => $options,
	];

	ksort( $altis_analytics_event_data_maps );
}

/**
 * Register resuable scripts.
 */
function register_scripts() {
	Utils\register_assets(
		'audiences/data',
		[
			'dependencies' => [
				'wp-data',
				'wp-api-fetch',
				'wp-url',
			],
		]
	);

	Utils\register_assets(
		'audiences/ui',
		[
			'dependencies' => [
				'lodash',
				'react',
				'react-dom',
				'altis-accelerate-audiences/data',
				'wp-core-data',
				'wp-i18n',
				'wp-hooks',
				'wp-components',
				'wp-compose',
				'wp-html-entities',
			],
		]
	);

	// Get basic field definitions (name, label, type) without ClickHouse queries.
	$fields = array_map( function ( $field ) {
		return [
			'name'  => $field['name'],
			'label' => $field['label'],
			'type'  => $field['type'],
		];
	}, get_fields() );

	wp_add_inline_script(
		'altis-accelerate-audiences/ui',
		sprintf(
			'window.Altis = window.Altis || {};' .
			'window.Altis.Analytics = window.Altis.Analytics || {};' .
			'window.Altis.Analytics.BuildURL = %s;' .
			'window.Altis.Analytics.Audiences = %s;' .
			'window.Altis.Analytics.Audiences.Fields = %s;',
			wp_json_encode( plugins_url( 'build', dirname( __FILE__, 2 ) ) ),
			wp_json_encode( (object) [] ),
			wp_json_encode( $fields )
		),
		'before'
	);
}

/**
 * Queue up the audience admin UI scripts.
 */
function admin_enqueue_scripts() {
	// Only queue things up by default on the audience edit pages.
	if ( get_current_screen()->id !== 'accelerate_page_' . POST_TYPE ) {
		return;
	}

	wp_enqueue_script( 'altis-accelerate-audiences/ui' );
	wp_enqueue_style( 'altis-accelerate-audiences/ui' );
}

/**
 * Get estimated audience size.
 *
 * @param array $audience Audience configuration array.
 * @return array
 */
function get_estimate( array $audience ) : array {
	$since = Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS );

	// Get the audience query and params.
	[ $audience_where, $audience_params ] = build_audience_query( $audience );

	$query_params = array_merge(
		$audience_params,
		[

			'blog_id' => get_current_blog_id(),
			'since' => $since,
		]
	);

	$query =
		"SELECT uniqCombined64(endpoint_id) as uniques, histogram(42)(toUnixTimestamp64Milli(event_timestamp)) as `histogram`
			FROM analytics
			WHERE
				blog_id = {blog_id:String}
				AND event_type = 'pageView'
				-- Day-bucket prune: lets the toStartOfDay(event_timestamp) sort-key column prune to the window's days (a raw event_timestamp predicate alone can't). Safe superset filter.
				AND toStartOfDay(event_timestamp) >= toStartOfDay(toDateTime64(intDiv({since:UInt64},1000),3))
				AND event_timestamp >= toDateTime64(intDiv({since:UInt64},1000),3)
				AND {$audience_where}";

	$key = Utils\get_cache_key( 'estimate', $audience );
	$cache = wp_cache_get( $key, 'altis-audiences' );
	if ( $cache ) {
		return $cache;
	}

	$unique_count = get_unique_endpoint_count( $since );
	$result = Utils\query( $query, $query_params, 'object' );

	if ( is_wp_error( $result ) ) {
		// Cache the failure briefly so a down database isn't queried on every request.
		$failed = [
			'count' => 0,
			'total' => $unique_count,
		];
		wp_cache_set( $key, $failed, 'altis-audiences', 5 * MINUTE_IN_SECONDS );
		return $failed;
	}

	if ( ! $result ) {
		$no_result = [
			'count' => 0,
			'total' => $unique_count,
		];
		wp_cache_set( $key, $no_result, 'altis-audiences', MINUTE_IN_SECONDS );
		return $no_result;
	}

	$histogram = Utils\normalise_histogram( $result->histogram ?? [] );

	// Get number of unique IDs within the audience.
	$estimate_count = intval( $result->uniques );

	$estimate = [
		'count' => $estimate_count,
		// Make absolutely sure that the total audience size is reflected even if the total uniques is out of sync.
		'total' => max( $unique_count, $estimate_count ),
		'histogram' => $histogram,
	];

	wp_cache_set( $key, $estimate, 'altis-audiences', HOUR_IN_SECONDS );

	return $estimate;
}

/**
 * Get total unique endpoints for the past 7 days.
 *
 * @param int $since Minimum date stamp in milliseconds.
 * @param bool $force_update Set to true to ignore the cache.
 * @return integer
 */
function get_unique_endpoint_count( ?int $since = null, bool $force_update = false ) : int {
	if ( $since === null ) {
		$since = Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS );
	}

	$query_params = [
		'blog_id' => get_current_blog_id(),
		'since' => $since,
	];

	$query =
		"SELECT uniqCombined64(endpoint_id) as uniques FROM analytics
			WHERE
				event_type = 'pageView' AND
				toStartOfDay(event_timestamp) >= toStartOfDay(toDateTime64(intDiv({since:UInt64},1000),3)) AND
				event_timestamp >= toDateTime64(intDiv({since:UInt64},1000),3) AND
				blog_id = {blog_id:String}";

	$key = sprintf( 'total-uniques-%d', $since );
	$cache = wp_cache_get( $key, 'altis-audiences' );
	if ( $cache !== false && ! $force_update ) {
		return $cache;
	}

	$result = Utils\query( $query, $query_params, 'object' );

	if ( is_wp_error( $result ) ) {
		return 0;
	}

	if ( ! $result ) {
		wp_cache_set( $key, 0, 'altis-audiences', MINUTE_IN_SECONDS );
		return 0;
	}

	$count = intval( $result->uniques );

	wp_cache_set( $key, $count, 'altis-audiences', MINUTE_IN_SECONDS );

	return $count;
}

/**
 * Get a list of mapped fields and some information on the available
 * data for those fields.
 *
 * Example results:
 *
 * [
 *     [
 *         'name' => 'endpoint.Location.Country',
 *         'label' => 'Country',
 *         'type' => 'string',
 *         'data' => [
 *             [ 'val' => 'GB', 'uniques' => 281 ],
 *             [ 'val' => 'US', 'uniques' => 127 ]
 *         ]
 *     ],
 *     [
 *         'name' => 'metrics.UserSpend',
 *         'label' => 'Total User Spend',
 *         'type' => 'number',
 *         'stats' => [
 *             'count' => 42,
 *             'sum' => 560,
 *             'min' => 10,
 *             'max' => 210,
 *             'avg' => 35
 *         ]
 *     ]
 * ]
 *
 * @return array
 */
function get_field_data() : array {
	$fields = [];
	foreach ( get_fields() as $map ) {
		$field = get_single_field_data( $map['name'] );
		if ( $field !== null ) {
			$fields[] = $field;
		}
	}
	return $fields;
}

/**
 * Get the basic field definitions without any ClickHouse value data.
 *
 * Returns name/label/type/options (with the internal `column` and the value
 * `options` generator stripped) for every registered field. This runs no
 * ClickHouse queries, so it resolves instantly — it powers the audience rule
 * editor's field + operator dropdowns, while the value suggestions for each
 * field are fetched separately, on demand, via get_single_field_data().
 *
 * @return array The list of field definitions.
 */
function get_field_list() : array {
	$fields = [];
	foreach ( get_fields() as $field ) {
		// Cleanup data not needed for (or safe to expose to) the front end.
		unset( $field['options']['options'], $field['options']['column'] );
		$fields[] = $field;
	}
	return $fields;
}

/**
 * Get the value distribution (string) or stats (number) for a single field.
 *
 * Runs one ClickHouse aggregation for the given field over the last week of
 * page views and returns its definition enriched with `data` or `stats`.
 * Cached per-field so the rule editor can load value suggestions one field at
 * a time, on demand, instead of paying for all fields up front. Fields with no
 * backing column return their basic definition with no value data.
 *
 * @param string $name The registered field name.
 * @return array|null The enriched field definition, or null if the field is unknown.
 */
function get_single_field_data( string $name ) : ?array {
	static $maps = null;
	if ( $maps === null ) {
		$maps = [];
		foreach ( get_fields() as $map ) {
			$maps[ $map['name'] ] = $map;
		}
	}

	if ( ! isset( $maps[ $name ] ) ) {
		return null;
	}

	$key = Utils\get_cache_key( 'field-data', $name );
	$cache = wp_cache_get( $key, 'altis-audiences' );
	if ( $cache !== false ) {
		return $cache;
	}

	$field = $maps[ $name ];
	$column = $field['options']['column'] ?? null;
	$type = Utils\get_field_type( $name );

	// Only fields backed by a column have queryable value data.
	if ( $column ) {
		$query_params = [
			'blog_id' => get_current_blog_id(),
			'start' => Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS ),
		];

		if ( $type === 'number' ) {
			// Select basic stats about the metric.
			$select = sprintf( 'count(event_type) as `count`, min(%1$s) as min, max(%1$s) as max, avg(%1$s) as avg, sum(%1$s) as sum', $column );
			$query = "SELECT {$select} FROM analytics
				WHERE toStartOfDay(event_timestamp) >= toStartOfDay(toDateTime64(intDiv({start:UInt64},1000),3))
					AND event_timestamp >= toDateTime64(intDiv({start:UInt64},1000),3)
					AND blog_id = {blog_id:String}
					AND event_type = 'pageView'";
		} else {
			// Default to topK aggregation for top 20 different values available for the field.
			$join = '';
			// Handle array type sub fields with ARRAY JOIN to generate additional rows.
			if ( strpos( $column, '_attributes' ) !== false || ( $field['options']['array'] ?? false ) === true ) {
				$join = "LEFT ARRAY JOIN {$column} as sub_fields";
				$column = 'sub_fields';
			}

			$select = sprintf( '%1$s as val, count(event_type) as views, uniqCombined64(endpoint_id) as uniques', $column );
			$query = "SELECT {$select} FROM analytics
				{$join}
				WHERE toStartOfDay(event_timestamp) >= toStartOfDay(toDateTime64(intDiv({start:UInt64},1000),3))
					AND event_timestamp >= toDateTime64(intDiv({start:UInt64},1000),3)
					AND blog_id = {blog_id:String}
					AND event_type = 'pageView'
					GROUP BY {$column}
					HAVING notEmpty(val)
					ORDER BY uniques DESC
					LIMIT 20";
		}

		$result = Utils\query( $query, $query_params );

		if ( ! is_wp_error( $result ) ) {
			if ( $type === 'string' ) {
				// Get the total uniques to get percentage distribution.
				$total = get_unique_endpoint_count();
				$options = $field['options']['options'] ?? null;
				if ( is_callable( $options ) ) {
					$options = call_user_func( $options );
				}
				if ( is_array( $options ) ) {
					$buckets = array_combine( array_column( $result, 'val' ), $result );
					$field['data'] = array_map( function ( $value, $label ) use ( $buckets, $total ) {
						return [
							'value' => $value,
							'label' => $label,
							'count' => $buckets[ $value ]->views ?? 0,
							'percent' => isset( $buckets[ $value ]->uniques ) && $total ? intval( ( $buckets[ $value ]->uniques / $total ) * 100 ) : 0,
						];
					}, array_keys( $options ), $options );
				} else {
					$field['data'] = array_map( function ( $bucket ) use ( $total ) {
						return [
							'value' => $bucket->val,
							'count' => $bucket->views,
							'percent' => isset( $bucket->uniques ) && $total ? intval( ( $bucket->uniques / $total ) * 100 ) : 0,
						];
					}, $result );
				}
			} else {
				// Get single row for stat field.
				$field['stats'] = (array) reset( $result );
			}
		}
	}

	// Cleanup data not needed for (or safe to expose to) the front end.
	unset( $field['options']['options'], $field['options']['column'] );

	wp_cache_set( $key, $field, 'altis-audiences', HOUR_IN_SECONDS );

	return $field;
}

/**
 * Convert an audience config array to an SQL query.
 *
 * @param array $audience Audience configuration array.
 * @return array Tuple of SQL WHERE clause component and interpolation parameters.
 */
function build_audience_query( array $audience, bool $with_join = false ) : array {
	$fields = get_fields();
	$fields = array_combine(
		wp_list_pluck( $fields, 'name' ),
		$fields
	);

	// Map the include values to elasticsearch query filters.
	$include_map = [
		'any' => ' OR ',
		'all' => ' AND ',
		'none' => ' AND NOT ',
	];

	$group_queries = [];
	$placeholders = [];

	foreach ( $audience['groups'] as $gid => $group ) {
		$group_include = $include_map[ $group['include'] ];
		$group_query = [];

		foreach ( $group['rules'] as $rid => $rule ) {
			$rule_query = '';
			$rule_query_pattern = '%s %s';

			// Ignore rules with an empty field or no db column name.
			if ( empty( $rule['field'] ) || ! isset( $fields[ $rule['field'] ]['options']['column'] ) ) {
				continue;
			}

			$placeholder_key = "audience_{$gid}_{$rid}";
			$is_array = $fields[ $rule['field'] ]['options']['array'] ?? false;

			// Handle string comparisons.
			if ( Utils\get_field_type( $rule['field'] ) === 'string' ) {
				$placeholders[ $placeholder_key ] = (string) $rule['value'];
				$placeholder = sprintf( '{%s:String}', $placeholder_key );
				switch ( $rule['operator'] ) {
					case '=':
						if ( $is_array ) {
							$rule_query_pattern = 'has(%s, %s)';
							$rule_query .= $placeholder;
						} else {
							$rule_query .= "= {$placeholder}";
						}
						break;
					case '!=':
						if ( $is_array ) {
							$rule_query_pattern = 'not has(%s, %s)';
							$rule_query .= $placeholder;
						} else {
							$rule_query .= "!= {$placeholder}";
						}
						break;
					case '*=':
						if ( $is_array ) {
							$rule_query_pattern = 'position(arrayStringConcat(%s), %s) > 0';
						} else {
							$rule_query_pattern = 'position(%s, %s) > 0';
						}
						$rule_query .= $placeholder;
						break;
					case '!*':
						if ( $is_array ) {
							$rule_query_pattern = 'position(arrayStringConcat(%s), %s) = 0';
						} else {
							$rule_query_pattern = 'position(%s, %s) = 0';
						}
						$rule_query .= $placeholder;
						break;
					case '^=':
						if ( $is_array ) {
							$rule_query_pattern = 'position(arrayStringConcat(%s), %s) = 1';
						} else {
							$rule_query_pattern = 'position(%s, %s) = 1';
						}
						$rule_query .= $placeholder;
						break;
				}
			}

			// Handle numeric field comparisons.
			if ( Utils\get_field_type( $rule['field'] ) === 'number' ) {
				$placeholders[ $placeholder_key ] = is_float( $rule['value'] )
					? floatval( $rule['value'] )
					: intval( $rule['value'] );
				$placeholder = sprintf(
					'{%s:%s}',
					$placeholder_key,
					is_float( $rule['value'] ) ? 'Float64' : 'UInt64'
				);
				switch ( $rule['operator'] ) {
					case '=':
						$rule_query .= "= {$placeholder}";
						break;
					case '!=':
						$rule_query .= "!= {$placeholder}";
						break;
					default:
						$operator = [
							'gt' => '>',
							'gte' => '>=',
							'lt' => '<',
							'lte' => '<=',
						][ $rule['operator'] ] ?? '=';
						$rule_query .= "{$operator} {$placeholder}";
				}
			}

			// Add the rule query to the group.
			if ( ! empty( $rule_query ) ) {
				$group_query[] = sprintf(
					$rule_query_pattern,
					$fields[ $rule['field'] ]['options']['column'],
					$rule_query
				);
			}
		}

		// Add the group query to the list of group queries.
		if ( ! empty( $group_query ) ) {
			$group_queries[] = sprintf( ' (%s) ', implode( $group_include, $group_query ) );
		}
	}

	if ( empty( $group_queries ) ) {
		return [ '1 = 1', [] ];
	}

	$groups_include = $include_map[ $audience['include'] ];
	$groups_query = sprintf( ' (%s) ', implode( $groups_include, $group_queries ) );

	return [ $groups_query, $placeholders ];
}

/**
 * Query audience posts.
 *
 * @param array|null $args Query arguments to pass to WP_Query.
 * @return array
 */
function query_audiences( $args = null ) {
	/**
	 * Limits the number of active audiences there can be in use at any one time
	 * on the front end.
	 *
	 * @param int $limit The number of audiences to fetch for use client side.
	 */
	$limit = apply_filters( 'altis.analytics.audiences.limit', 100 );

	// Prevent negative values, -1 in this case means an unbounded query.
	$limit = absint( $limit );

	$args = wp_parse_args( $args, [
		'no_found_rows' => true,
		'order' => 'ASC',
		'orderby' => 'menu_order',
		'post_status' => 'publish',
		'post_type' => POST_TYPE,
		'posts_per_page' => $limit,
	] );

	$audiences = new WP_Query( $args );
	return $audiences->posts;
}

/**
 * Returns audience configuration data array for client side use.
 *
 * @return array
 */
function get_audience_config() : array {
	// Note this cache is cleared in save_audience().
	$config = wp_cache_get( 'audiences', 'altis.analytics' );

	if ( is_array( $config ) ) {
		return $config;
	}

	// Get the audience config from post meta for each post.
	$audiences = query_audiences( [
		'fields' => 'ids',
	] );
	$config = [];
	foreach ( $audiences as $audience_id ) {
		$config[] = [
			'id' => $audience_id,
			'config' => get_audience( $audience_id ),
		];
	}

	wp_cache_set( 'audiences', $config, 'altis.analytics' );

	return $config;
}
