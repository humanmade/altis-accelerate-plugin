<?php

namespace Altis\Accelerate\GlobalBlocks;

use Altis\Accelerate\Blocks;
use Altis\Accelerate\Dashboard;
use Altis\Accelerate\Experiments;
use Altis\Accelerate\Integrations;
use Altis\Accelerate\Utils;
use Altis\Accelerate\GlobalBlocks\Connections;
use WP_Admin_Bar;
use WP_Post_Type;
use WP_Block;
use WP_Post;

const BLOCK_POST_TYPE = 'wp_block';
const RELATIONSHIPS_PER_PAGE = 10;

/**
 * Altis\ReusableBlocks Bootstrap.
 */
function bootstrap() {
	Connections\bootstrap();
	REST_API\bootstrap();
	Variant\bootstrap();

	add_action( 'enqueue_block_editor_assets', __NAMESPACE__ . '\\enqueue_block_editor_assets', 9 );
	add_action( 'admin_bar_menu', __NAMESPACE__ . '\\add_block_admin_bar_menu_items', 100 );
	add_action( 'admin_menu', __NAMESPACE__ . '\\admin_menu', 100 );

	add_filter( 'manage_wp_block_posts_columns', __NAMESPACE__ . '\\manage_wp_block_posts_columns' );
	add_action( 'manage_wp_block_posts_custom_column', __NAMESPACE__ . '\\type_column_output', 10, 2 );

	add_filter( 'wp_insert_post_data', __NAMESPACE__ . '\\insert_reusable_block_post_data', 10, 2 );

	// Add to allowed blocks. Running a late to ensure that any block whitelist is defined.
	add_filter( 'register_post_type_args', __NAMESPACE__ . '\\show_wp_block_in_menu', 50, 2 );

	//add_action( 'registered_post_type_wp_block', __NAMESPACE__ . '\\update_reusable_block_registration', 10, 2 );
	add_filter( 'block_type_metadata', __NAMESPACE__ . '\\override_block_type_metadata' );

	// Track reusable blocks.
	add_filter( 'render_block_core/block', __NAMESPACE__ . '\\render_block', 10, 3 );
	add_filter( 'render_block_altis/static-global', __NAMESPACE__ . '\\render_block', 10, 3 );

	// Process block variants on post save. Uses rest_after_insert so that
	// REST field callbacks (_xb_type etc.) have already run.
	add_action( 'rest_after_insert_wp_block', __NAMESPACE__ . '\\save_variants' );

	// Register A/B tests with experiments framework.
	add_action( 'init', __NAMESPACE__ . '\\register_test' );

	add_action( 'init', __NAMESPACE__ . '\\register_static_global_block' );
}

/**
 * Enqueue the JS and CSS for blocks in the editor.
 *
 * @return void
 */
function enqueue_block_editor_assets() {
	global $wp_styles;

	$assets = Utils\register_assets(
		'global-blocks',
		[
			'in-footer' => false,
			'dependencies' => [
				'wp-api-fetch',
				'wp-blocks',
				'wp-components',
				'wp-compose',
				'wp-data',
				'wp-edit-post',
				'wp-editor',
				'wp-element',
				'wp-html-entities',
				'wp-i18n',
				'wp-plugins',
				'wp-url',
				'altis-accelerate-blocks/data',
				'altis-accelerate-blocks/ui',
				'altis-accelerate-audiences/ui',
			],
		],
		true
	);

	$settings = [
		'editPostUrl' => admin_url( 'post.php?post=%d&action=edit' ),
		'context' => [
			'postId'   => get_the_ID(),
			'postType' => get_post_type(),
		],
		'relationshipsPerPage' => RELATIONSHIPS_PER_PAGE,
		'previewStyles' => Dashboard\get_preview_editor_styles(),
		'acf' => Integrations\ACF\get_status(),
	];

	wp_localize_script( 'altis-accelerate-global-blocks', 'altisReusableBlocksSettings', $settings );

	// Register assets for core block.
	if ( ! empty( $assets['style'] ) ) {
		$wp_styles->registered['wp-reusable-blocks']->deps[] = $assets['style'];
	}
}

/**
 * Filter callback for `wp_insert_post_data`. Sets the post_name with the post_title for `wp_block` posts before inserting post data.
 *
 * @param array $data An array of slashed post data.
 * @param array $postarr An array of sanitized, but otherwise unmodified post data.
 *
 * @return array Filtered array of post data.
 */
function insert_reusable_block_post_data( array $data, array $postarr ) : array {
	if ( ! isset( $data['post_type'] ) || ! isset( $data['post_title'] ) ) {
		return $data;
	}

	if ( $data['post_type'] === BLOCK_POST_TYPE ) {
		$post_id = (int) ( $postarr['ID'] ?? 0 );

		$data['post_name'] = wp_unique_post_slug(
			sanitize_title( $data['post_title'], (string) $post_id ),
			$post_id,
			$data['post_status'],
			BLOCK_POST_TYPE,
			$data['post_parent'] ?? 0
		);
	}

	return $data;
}

/**
 * Update the wp_block post type to display in the admin menu.
 *
 * @param array $args The post type creation args.
 * @param string $post_type The post type name.
 * @return array
 */
function show_wp_block_in_menu( array $args, string $post_type ) : array {
	if ( $post_type !== 'wp_block' ) {
		return $args;
	}

	if ( function_exists( 'wp_get_current_user' ) && ! current_user_can( 'edit_posts' ) ) {
		return $args;
	}

	// Show Synced Patterns as a normal standalone admin menu item in its
	// default WordPress position — not hoisted into the Accelerate menu and
	// without Accelerate's custom icon. The "Synced Patterns" relabel matches
	// WordPress core's own label and stays.
	$args['show_in_menu'] = true;
	$args['labels']['all_items'] = _x( 'Synced Patterns', 'post type menu label for all_items', 'altis' );
	$args['labels']['name'] = _x( 'Synced Patterns', 'post type menu label for name', 'altis' );

	return $args;
}

/**
 * Add wp_block to main menu global var.
 *
 * Replicates wp-admin/menu.php line 103-163 without built in post type special cases.
 */
function admin_menu() {
	global $menu, $submenu, $_wp_last_object_menu;

	$ptype = 'wp_block';

	$ptype_obj = get_post_type_object( $ptype );

	// Remove any existing instances of reusable blocks menu item added by other plugins.
	foreach ( $menu as $position => $item ) {
		if ( $item[2] === 'edit.php?post_type=wp_block' ) {
			unset( $menu[ $position ] );
		}
	}
	foreach ( $submenu as $file => $children ) {
		if ( $file === 'accelerate' ) {
			continue;
		}
		// phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited -- Removes the entries from the admin submenu global.
		$submenu[ $file ] = array_filter( $children, function ( $item ) {
			return $item[2] !== 'edit.php?post_type=wp_block';
		} );
	}

	// Check if it should be a submenu.
	if ( $ptype_obj->show_in_menu !== true ) {
		return false;
	}

	$ptype_menu_position = is_int( $ptype_obj->menu_position ) ? $ptype_obj->menu_position : ++$_wp_last_object_menu; // If we're to use $_wp_last_object_menu, increment it first.
	$ptype_for_id = sanitize_html_class( $ptype );

	$menu_icon = 'dashicons-admin-post';
	if ( is_string( $ptype_obj->menu_icon ) ) {
		// Special handling for data:image/svg+xml and Dashicons.
		if ( 0 === strpos( $ptype_obj->menu_icon, 'data:image/svg+xml;base64,' ) || 0 === strpos( $ptype_obj->menu_icon, 'dashicons-' ) ) {
			$menu_icon = $ptype_obj->menu_icon;
		} else {
			$menu_icon = esc_url( $ptype_obj->menu_icon );
		}
	}

	$menu_class = 'menu-top menu-icon-' . $ptype_for_id;

	$ptype_file = "edit.php?post_type=$ptype";
	$post_new_file = "post-new.php?post_type=$ptype";
	$edit_tags_file = "edit-tags.php?taxonomy=%s&amp;post_type=$ptype";

	$ptype_menu_id = 'menu-posts-' . $ptype_for_id;

	/*
	 * If $ptype_menu_position is already populated or will be populated
	 * by a hard-coded value below, increment the position.
	 */
	$core_menu_positions = [ 59, 60, 65, 70, 75, 80, 85, 99 ];
	while ( isset( $menu[ $ptype_menu_position ] ) || in_array( $ptype_menu_position, $core_menu_positions ) ) {
		$ptype_menu_position++;
	}

	// Disable globals sniff as it is safe to add to the menu and submenu globals.
	// phpcs:disable WordPress.WP.GlobalVariablesOverride.Prohibited
	$menu[ $ptype_menu_position ] = [ esc_attr( $ptype_obj->labels->menu_name ), $ptype_obj->cap->edit_posts, $ptype_file, '', $menu_class, $ptype_menu_id, $menu_icon ];
	$submenu[ $ptype_file ][5] = [ $ptype_obj->labels->all_items, $ptype_obj->cap->edit_posts, $ptype_file ];
	$submenu[ $ptype_file ][10] = [ $ptype_obj->labels->add_new, $ptype_obj->cap->create_posts, $post_new_file ];

	$i = 15;
	foreach ( get_taxonomies( [], 'objects' ) as $tax ) {
		if ( ! $tax->show_ui || ! $tax->show_in_menu || ! in_array( $ptype, (array) $tax->object_type, true ) ) {
			continue;
		}

		$submenu[ $ptype_file ][ $i++ ] = [ esc_attr( $tax->labels->menu_name ), $tax->cap->manage_terms, sprintf( $edit_tags_file, $tax->name ) ];
	}
	// phpcs:enable WordPress.WP.GlobalVariablesOverride.Prohibited
}


/**
 * Add Blocks to "Add New" menu.
 *
 * @param WP_Admin_Bar $wp_admin_bar
 */
function add_block_admin_bar_menu_items( WP_Admin_Bar $wp_admin_bar ) {
	$wp_admin_bar->add_menu(
		[
			'parent' => 'new-content',
			'id'     => 'new-wp_block',
			'title'  => __( 'Synced Pattern', 'altis' ),
			'href'   => admin_url( 'post-new.php?post_type=wp_block' ),
		]
	);
}

/**
 * Update registration definition of the Reusable block.
 *
 * @param string $post_type
 * @param WP_Post_Type $post_type_object
 *
 * @return void
 */
function update_reusable_block_registration( string $post_type, WP_Post_Type $post_type_object ) : void {
	global $wp_post_types;

	$post_type_object->labels = (object) array_merge( (array) $post_type_object->labels, [
		'name'                     => _x( 'Synced Patterns', 'post type general name', 'altis' ),
		'singular_name'            => _x( 'Synced Pattern', 'post type singular name', 'altis' ),
		'add_new'                  => _x( 'Add New', 'Synced Pattern', 'altis' ),
		'add_new_item'             => __( 'Add new Synced Pattern', 'altis' ),
		'new_item'                 => __( 'New Synced Pattern', 'altis' ),
		'edit_item'                => __( 'Edit Synced Pattern', 'altis' ),
		'view_item'                => __( 'View Synced Pattern', 'altis' ),
		'view_items'               => __( 'View Synced Patterns', 'altis' ),
		'all_items'                => __( 'Synced Patterns', 'altis' ),
		'search_items'             => __( 'Search Synced Patterns', 'altis' ),
		'not_found'                => __( 'No Synced Patterns found.', 'altis' ),
		'not_found_in_trash'       => __( 'No Synced Patterns found in Trash.', 'altis' ),
		'filter_items_list'        => __( 'Filter Synced Patterns list', 'altis' ),
		'items_list_navigation'    => __( 'Synced Patterns list navigation', 'altis' ),
		'items_list'               => __( 'Synced Patterns list', 'altis' ),
		'item_published'           => __( 'Synced Pattern published.', 'altis' ),
		'item_published_privately' => __( 'Synced Pattern published privately.', 'altis' ),
		'item_reverted_to_draft'   => __( 'Synced Pattern reverted to draft.', 'altis' ),
		'item_scheduled'           => __( 'Synced Pattern scheduled.', 'altis' ),
		'item_updated'             => __( 'Synced Pattern updated.', 'altis' ),
		'menu_name'                => __( 'Synced Patterns', 'altis' ),
		'name_admin_bar'           => __( 'Synced Pattern', 'altis' ),
	] );

	// phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
	$wp_post_types[ $post_type ] = $post_type_object;
}

/**
 * Rename reusable block name in block metadata.
 *
 * @param array $metadata
 *
 * @return array
 */
function override_block_type_metadata( array $metadata ) : array {
	if ( $metadata['name'] !== 'core/block' ) {
		return $metadata;
	}

	$metadata['vary_on'] = 'test_variant_id';

	// Add custom attributes.
	$metadata['attributes']['goal'] = [
		'type' => 'string',
		'default' => 'engagement',
	];
	$metadata['attributes']['blockType'] = [
		'type' => 'string',
		'default' => 'standard',
	];

	// Block CSS for FSE.
	$metadata['editorStyle'] = 'altis-accelerate-global-blocks';

	return $metadata;
}


/**
 * Adds the block type column to the `wp_block` post list table.
 *
 * @param array $columns Columns to be filtered.
 *
 * @return array Filtered columns.
 */
function manage_wp_block_posts_columns( array $columns ) : array {
	return array_slice( $columns, 0, 2, true ) +
		[ 'block-type' => __( 'Type', 'altis' ) ] +
		array_slice( $columns, 2, null, true );
}

/**
 * Whether a variant's attributes make it the fallback.
 *
 * A variant is the fallback when it is flagged as one and has no audience.
 *
 * @param array $attrs The variant block's attributes.
 * @return bool True if the variant is a valid fallback.
 */
function is_fallback_variant( array $attrs ) : bool {
	return ! empty( $attrs['fallback'] ) && empty( $attrs['audience'] );
}

/**
 * Finds the variant that is safe to show to everyone.
 *
 * The fallback is the variant shown when nothing else matches, so it is the
 * one that belongs in a plain text rendering. It is not always first: an
 * editor can reorder variants, and a variant set built through the abilities
 * API may carry no fallback flag at all. Falling back to the first variant
 * would put targeted copy in front of a general audience, so an untargeted
 * variant is preferred and nothing is returned when neither exists.
 *
 * @param array $inner_blocks The parsed inner blocks of a synced pattern.
 * @return array|null The variant block, or null when none is safe to show.
 */
function get_fallback_variant( array $inner_blocks ) : ?array {
	$variants = get_variants( $inner_blocks );

	foreach ( $variants as $variant ) {
		if ( is_fallback_variant( $variant['attrs'] ?? [] ) ) {
			return $variant;
		}
	}

	foreach ( $variants as $variant ) {
		if ( empty( $variant['attrs']['audience'] ) ) {
			return $variant;
		}
	}

	return null;
}

/**
 * Returns the variant blocks among a block's inner blocks.
 *
 * @param array $inner_blocks The parsed inner blocks of a synced pattern.
 * @return array The variant blocks, re-indexed from zero.
 */
function get_variants( array $inner_blocks ) : array {
	return array_values( array_filter( $inner_blocks, function ( $block ) {
		return $block['blockName'] === 'altis/variant';
	} ) );
}

/**
 * Renders the type for the post list table custom column.
 *
 * @param string $column Custom column slug name.
 * @param int $post_id Post to display data for.
 */
function type_column_output( $column, $post_id ) {
	if ( $column !== 'block-type' ) {
		return;
	}

	$block_type = get_post_meta( $post_id, '_xb_type', true ) ?: 'standard';

	if ( $block_type !== 'standard' ) {
		echo esc_html( Blocks\get_block_type_label( $block_type ) );
	}
}


/**
 * Track reusable block views.
 *
 * @param string|false $block_content The rendered block content.
 * @param array $parsed_block The parsed block data.
 * @param WP_Block $block The block object.
 * @return string
 */
function render_block( $block_content, $parsed_block, WP_Block $block ) : string {
	global $altis_block_preview, $altis_block_preview_variant;

	if ( ! is_string( $block_content ) ) {
		return (string) $block_content;
	}

	$block_post = get_post( $block->attributes['ref'] );
	if ( empty( $block_post ) || $block_post->post_type !== 'wp_block' ) {
		return $block_content;
	}

	// Prevent duplicate processing. WordPress 6.9 changed how synced patterns
	// are resolved server-side, which can cause this filter to run multiple times.
	// If the content already contains our custom element wrapper, skip processing.
	if ( preg_match( '/<(global-block|ab-test-block|personalization-block)\s/', $block_content ) ) {
		return $block_content;
	}

	// Get block type.
	$block_type = get_post_meta( $block_post->ID, '_xb_type', true ) ?: 'standard';
	$block_tags = [
		'abtest' => 'ab-test-block',
		'personalization' => 'personalization-block',
		'standard' => 'global-block',
	];
	$block_tag = $block_tags[ $block_type ];

	$inner_blocks = parse_blocks( $block_post->post_content );

	// Feeds and excerpts are plain text destinations: no JavaScript runs, so
	// nothing picks a variant. Render the fallback alone. Without this an
	// excerpt carries every variant — including copy written for one audience,
	// which then becomes the page's meta description and search snippet — and
	// carries the fallback twice, because it renders in both <template> and
	// <noscript>.
	//
	// Return here rather than setting the preview globals: an excerpt is often
	// generated part way through rendering a page, and leaving those globals
	// set would collapse the block in the page body too.
	if ( is_feed() || doing_filter( 'get_the_excerpt' ) ) {
		// Match core/block's visibility checks before reading the stored content.
		if ( $block_post->post_status !== 'publish' || ! empty( $block_post->post_password ) ) {
			return '';
		}

		if ( $block_type === 'standard' ) {
			return $block_content;
		}

		// A block holding no variants has nothing targeted to leak, so it
		// contributes as it did before.
		if ( empty( get_variants( $inner_blocks ) ) ) {
			return $block_content;
		}

		$fallback = get_fallback_variant( $inner_blocks );

		// Every variant is targeted at someone. Contribute nothing rather than
		// put one audience's copy in front of all of them.
		if ( $fallback === null ) {
			return '';
		}

		// Core stops a pattern rendering inside itself, but that guard is gone
		// by the time this filter runs. Without our own, a block in the fallback
		// that reads the excerpt, such as Post Excerpt, loops until PHP runs out
		// of memory.
		static $seen_refs = [];
		if ( isset( $seen_refs[ $block_post->ID ] ) ) {
			return '';
		}
		$seen_refs[ $block_post->ID ] = true;
		try {
			return implode( "\n", array_map( '\\render_block', $fallback['innerBlocks'] ?? [] ) );
		} finally {
			unset( $seen_refs[ $block_post->ID ] );
		}
	}

	// Handle block previews.
	if ( (int) $altis_block_preview === (int) $block_post->ID ) {
		if ( $block_type === 'standard' ) {
			return $block_content;
		}
		if ( ! is_null( $altis_block_preview_variant ) ) {
			$variants = array_filter( $inner_blocks, function ( $variant ) {
				return $variant['blockName'] === 'altis/variant';
			} );
			$variants = array_values( $variants );
			return implode(
				"\n",
				array_map( 'render_block', $variants[ $altis_block_preview_variant ]['innerBlocks'] ?? [] )
			);
		}
	}

	// Handle block types with variants.
	$variants = '';
	if ( $block_type !== 'standard' ) {
		$variants = str_replace( '__PARENT_BLOCK_ID__', (string) $block_post->ID, $block_content );

		// Clear the block content.
		$block_content = '';
	} else {
		// Ensure no JS fallback content is shown.
		$variants = sprintf( '<noscript>%s</noscript>', $block_content );
	}

	// Add any extra attributes needed for the block.
	// We use implicit is-layout-constrained to mimic behavior of not
	// having a wrapper, so alignment controls behave the same.
	$extra_attributes = [
		'class' => 'wp-core-block altis-global-block',
	];

	// Find the align class on the first inner block and apply it to the wrapper.
	switch ( $block_type ) {
		case 'standard':
			$align = $inner_blocks[0]['attrs']['align'] ?? null;
			break;
		case 'abtest':
		case 'personalization':
			$align = $inner_blocks[0]['innerBlocks'][0]['attrs']['align'] ?? null;
			break;
		default:
			$align = null;

	}

	// Block alignment support.
	if ( $align ) {
		$extra_attributes['class'] .= sprintf( ' align%s', $align );
	}

	// A/B test block attributes.
	if ( $block_type === 'abtest' ) {
		if ( Experiments\is_ab_test_paused_for_post( 'block', $block_post->ID ) ) {
			$extra_attributes['paused'] = '';
		}
		$results = Experiments\get_ab_test_results_for_post( 'block', $block_post->ID );
		if ( isset( $results['winner'] ) ) {
			$extra_attributes['winner'] = (string) $results['winner'];
		}
		$percentage = Experiments\get_ab_test_traffic_percentage_for_post( 'block', $block_post->ID );
		$extra_attributes['traffic-percentage'] = $percentage;

		// Emit per-variant weights when bandit cron has written them so the
		// frontend can pick them up. Empty meta falls back to per-template
		// `data-weight` values.
		$variant_weights = Experiments\get_ab_test_variant_traffic_percentage_for_post( 'block', $block_post->ID );
		if ( ! empty( $variant_weights ) ) {
			$extra_attributes['variant-weights'] = wp_json_encode( array_values( $variant_weights ) );
		}
	}

	/**
	 * Filter the attributes recorded when tracking a reusable block view.
	 *
	 * @param array $properties Key value pair attributes to record along with `block*` events.
	 * @param WP_Post $block_post The reusable block post object.
	 */
	$block_event_attributes = apply_filters( 'altis.analytics.block_event_attributes', [
		'blockAuthorID' => (string) $block_post->post_author,
		'blockAuthor' => get_user_by( 'id', $block_post->post_author )->user_nicename,
	], $block_post );

	/**
	 * Filter the metrics recorded when tracking a reusable block event.
	 *
	 * @param array $properties Key value pair attributes to record along with `block*` events.
	 * @param WP_Post $block_post The reusable block post object.
	 */
	$block_event_metrics = apply_filters( 'altis.analytics.block_event_metrics', [], $block_post );

	// Get the goal from block post meta if set.
	$block_goal = get_post_meta( $block_post->ID, '_goal', true );
	if ( empty( $block_goal ) ) {
		$block_goal = $block->attributes['goal'] ?? 'engagement';
	}

	return sprintf(
		'%1$s<%2$s block-id="%3$d" goal="%4$s" attributes="%5$s" metrics="%6$s"%7$s>%8$s</%2$s>',
		$variants,
		$block_tag,
		absint( $block_post->ID ),
		esc_attr( $block_goal ),
		esc_attr( wp_json_encode( (object) $block_event_attributes ) ),
		esc_attr( wp_json_encode( (object) $block_event_metrics ) ),
		array_reduce( array_keys( $extra_attributes ), function ( $carry, $attr ) use ( $extra_attributes ) {
			return $carry . sprintf(
				' %s%s',
				sanitize_key( $attr ),
				$extra_attributes[ $attr ] !== '' ? '="' . esc_attr( $extra_attributes[ $attr ] ) . '"' : ''
			);
		}, '' ),
		$block_content
	);
}

/**
 * Process the XB attrs further when the XB is created.
 *
 * Hooked to rest_after_insert_wp_block so that REST field callbacks
 * (_xb_type etc.) have already been applied to post meta.
 *
 * @param WP_Post $post The block post object.
 * @return void
 */
function save_variants( WP_Post $post ) {
	$post_id = $post->ID;
	$xb_type = get_post_meta( $post_id, '_xb_type', true ) ?: 'standard';

	// If block was downgraded to standard, end any active experiment and bail.
	// We update meta directly instead of using end_ab_test_for_post() because
	// its helpers trigger sync_experiment_to_table() without a type, which
	// auto-detects TYPE_ABTEST (since _xb_type is now 'standard') and would
	// create a spurious experiment when the original was a personalization.
	if ( $xb_type === 'standard' ) {
		$active = Experiments\Experiment::get_active_for_post( $post_id, 'block' );
		if ( $active ) {
			update_post_meta( $post_id, '_altis_ab_test_block_paused', 'true' );
			update_post_meta( $post_id, '_altis_ab_test_block_ended', 'true' );
			update_post_meta( $post_id, '_altis_ab_test_block_end_time', Utils\milliseconds() );
			Experiments\sync_experiment_to_table( 'block', $post_id, $active->get_type() );

			/** This action is documented in inc/experiments/namespace.php */
			do_action( 'altis.experiments.test.ended', 'block', $post_id );
		}
		return;
	}

	$variants = parse_blocks( $post->post_content );
	$variants = array_filter( $variants, function ( $variant ) {
		return $variant['blockName'] === 'altis/variant';
	} );
	$variants = array_values( $variants );

	// Set variants.
	$changed = Experiments\update_ab_test_variants_for_post( 'block', $post_id, $variants ) !== false;

	// Set start and end time (reset if variants have changed).
	if ( $changed ) {
		$start_time = Utils\milliseconds();
		$end_time = $start_time + ( 90 * DAY_IN_SECONDS * 1000 ); // 90 days in the future.
	} else {
		$start_time = Experiments\get_ab_test_start_time_for_post( 'block', $post_id );
		$end_time = Experiments\get_ab_test_end_time_for_post( 'block', $post_id );
	}
	Experiments\update_ab_test_start_time_for_post( 'block', $post_id, $start_time );
	Experiments\update_ab_test_end_time_for_post( 'block', $post_id, $end_time );

	// Set traffic percentage.
	Experiments\update_ab_test_traffic_percentage_for_post( 'block', $post_id, 100 );

	// Set variant traffic percentages.
	$percents = array_map( function ( $variant ) use ( $variants ) {
		return $variant['attrs']['percentage'] ?? ( 100 / count( $variants ) );
	}, $variants );
	Experiments\update_ab_test_variant_traffic_percentage_for_post( 'block', $post_id, $percents );

	// Always ensure the test is marked started and not ended — this block
	// is an active experiment type (abtest or personalization).
	update_post_meta( $post_id, '_altis_ab_test_block_ended', 'false' );
	update_post_meta( $post_id, '_altis_ab_test_block_started', true );

	// Only set initial unpaused state when starting a brand new experiment.
	// Otherwise preserve the user-controlled pause state.
	if ( ! Experiments\Experiment::get_active_for_post( $post_id, 'block' ) ) {
		update_post_meta( $post_id, '_altis_ab_test_block_paused', 'false' );
	}

	// Single sync to experiments table with the correct type.
	$experiment_type = $xb_type === 'personalization'
		? Experiments\Experiment::TYPE_PERSONALIZATION
		: Experiments\Experiment::TYPE_ABTEST;
	Experiments\sync_experiment_to_table( 'block', $post_id, $experiment_type );
}

/**
 * Apply a winning variant to a block, collapsing the experiment to the winner.
 *
 * Rewrites the block's post_content to just the winning variant's inner blocks
 * (no altis/variant wrappers) and records the winner on the stored results so
 * the front end serves the winning content. Safe to call more than once: if the
 * block no longer carries variant wrappers the content rewrite is skipped, but
 * the winner is still recorded on results.
 *
 * @param int $block_id      wp_block post ID.
 * @param int $variant_index Zero-based index of the winning variant.
 * @return bool True when a winner was applied, false when the index is invalid.
 */
function apply_winner( int $block_id, int $variant_index ) : bool {
	$post = get_post( $block_id );
	if ( ! $post || $post->post_type !== BLOCK_POST_TYPE ) {
		return false;
	}

	// Record the winner on the live results meta so the front end (and the
	// editor) reflect it even if the content rewrite below is skipped.
	$results = Experiments\get_ab_test_results_for_post( 'block', $block_id ) ?: [];
	$results['winner'] = $variant_index;
	Experiments\update_ab_test_results_for_post( 'block', $block_id, $results );

	// Locate the winning variant block in the current content.
	$blocks = parse_blocks( $post->post_content );
	$variants = array_values( array_filter( $blocks, function ( $block ) {
		return $block['blockName'] === 'altis/variant';
	} ) );

	// No variant wrappers left (already collapsed) — winner is recorded, done.
	if ( empty( $variants ) ) {
		return true;
	}

	if ( $variant_index < 0 || ! isset( $variants[ $variant_index ] ) ) {
		return false;
	}

	$winner_inner = $variants[ $variant_index ]['innerBlocks'];
	$new_content = serialize_blocks( $winner_inner );

	// Collapse the block to the winning content. Mark it standard and end the
	// experiment so the cron stops processing it and no fresh row is minted.
	// wp_update_post() unslashes, so slash to keep block-comment attrs intact.
	wp_update_post( [
		'ID'           => $block_id,
		'post_content' => wp_slash( $new_content ),
	] );

	update_post_meta( $block_id, '_xb_type', 'standard' );
	delete_post_meta( $block_id, '_xb_abtest' );
	delete_post_meta( $block_id, '_xb_personalization' );

	update_post_meta( $block_id, '_altis_ab_test_block_ended', 'true' );
	update_post_meta( $block_id, '_altis_ab_test_block_paused', 'true' );

	// Complete the active experiment row in place. We deliberately do NOT call
	// sync_experiment_to_table() here: at this point the block has been ended
	// but the variants meta still describes the (now-finished) experiment, and
	// a sync that finds no active row would mint a fresh completed "ghost" row.
	// Updating the existing row directly avoids that race entirely.
	$active = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
	if ( $active ) {
		$results = Experiments\get_ab_test_results_for_post( 'block', $block_id );
		if ( ! empty( $results ) ) {
			$active->set_results( $results );
		}
		$active->set_status( Experiments\Experiment::STATUS_COMPLETED );
		$active->set_end_time( Utils\milliseconds() );
		$active->save();
	}

	// Clear the variants meta last. The block no longer carries an experiment,
	// so this is the signal the ghost-row guard in sync_experiment_to_table
	// uses to refuse minting a fresh row on any later stray sync.
	delete_post_meta( $block_id, '_altis_ab_test_block_variants' );

	return true;
}

/**
 * Register experiment for AB test blocks.
 *
 * @return void
 */
function register_test() {
	Experiments\register_post_ab_test( 'block', [
		'label' => __( 'A/B Test Block', 'altis-analytics' ),
		'goal' => 'conversion',
		'view' => 'blockView',
		'query_filter' => "block_id = {block_id:String}",
		'query_filter_params' => function ( $post_id ) : array {
			return [
				'block_id' => $post_id,
			];
		},
		'post_types' => [ 'wp_block' ],
	] );
}

/**
 * Register the static core block. The Static Core Block is used as a Global
 * Block is not available. For example, as of WP 6.3 Global Blocks / Reusable Blocks
 * are not supported in the Widgets editor. In those cases we insert a "static placeholder"
 * block and proxy the render on the front-end to render_block_core_block().
 *
 * @return void
 */
function register_static_global_block() {
	register_block_type(
		'altis/static-global',
		[
			'render_callback' => 'render_block_core_block',
		]
	);
}
