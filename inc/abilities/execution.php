<?php
/**
 * Accelerate Abilities API - Execution Domain.
 *
 * Domain B: Execution & Configuration (Hands)
 * Write capabilities with strict validation to prevent site breakage.
 *
 * @package Altis\Accelerate\Abilities\Execution
 */

namespace Altis\Accelerate\Abilities\Execution;

require_once __DIR__ . '/ab-test-recovery.php';

use Altis\Accelerate\Abilities;
use Altis\Accelerate\Abilities\Helpers;
use Altis\Accelerate\Abilities\Recovery;
use Altis\Accelerate\Abilities\Variants;
use Altis\Accelerate\Audiences;
use Altis\Accelerate\Broadcast;
use Altis\Accelerate\Experiments;
use Altis\Accelerate\GlobalBlocks;
use Altis\Accelerate\Integrations\ACF;
use Altis\Accelerate\Utils;
use WP_Error;

/**
 * Reset stale block-level experiment state when a NEW experiment is being
 * created on a block that previously ran one.
 *
 * The create-ab-test / create-personalization-rule abilities are the public
 * "start a fresh experiment" entry points. If the block has no active
 * experiment but a previous generation completed, its block meta (results
 * winner, end_time, completed/ended flags) is stale and must be cleared before
 * the new generation is started — otherwise the cron insta-completes the new
 * experiment off the past end_time and serves the prior winner.
 *
 * Resetting only when there is NO active experiment guarantees we never wipe a
 * running or paused test that is merely being reconfigured.
 *
 * @param int $block_id wp_block post ID.
 * @return void
 */
function maybe_reset_stale_experiment_state( int $block_id ) : void {
	// An active (draft/running/paused) experiment means this is a live test, not
	// a fresh generation — leave its state alone.
	if ( Experiments\Experiment::get_active_for_post( $block_id, 'block' ) ) {
		return;
	}

	// No active experiment. If there's no leftover state either, this is a truly
	// first-time start and there is nothing to clear.
	$has_prior_state =
		Experiments\has_ab_test_ended_for_post( 'block', $block_id )
		|| (bool) get_post_meta( $block_id, '_altis_ab_test_block_results', true )
		|| (bool) get_post_meta( $block_id, '_altis_ab_test_block_completed', true );

	if ( ! $has_prior_state ) {
		return;
	}

	Experiments\reset_ab_test_state_for_post( 'block', $block_id );
}

/**
 * Validate an audience used by an ability which changes targeting.
 *
 * Associating an audience changes where content is served, so merely knowing
 * an audience ID is not enough: the caller must be allowed to edit it.
 *
 * @param int $audience_id Audience post ID.
 * @return \WP_Post|WP_Error Audience post or authorization error.
 */
function validate_audience_post( int $audience_id ) {
	$audience = get_post( $audience_id );
	if ( ! $audience || $audience->post_type !== 'audience' ) {
		return new WP_Error( 'invalid_audience', __( 'Audience not found.', 'altis' ) );
	}

	if ( ! current_user_can( 'edit_post', $audience_id ) ) {
		return new WP_Error( 'forbidden_audience', __( 'You do not have permission to use this audience.', 'altis' ), [ 'status' => 403 ] );
	}

	return $audience;
}

/**
 * Validate caller-supplied content markup for unsupported ACF blocks.
 *
 * @param array $contents Raw markup strings to validate.
 * @return WP_Error|null Error when unsupported ACF blocks are present, otherwise null.
 */
function validate_acf_content_markups( array $contents ) : ?WP_Error {
	foreach ( $contents as $content ) {
		$error = ACF\validate_content_markup( (string) $content );
		if ( is_wp_error( $error ) ) {
			return $error;
		}
	}

	return null;
}

/**
 * Register all execution abilities.
 *
 * @return void
 */
function register_abilities() : void {
	register_get_variants();
	register_add_variant();
	register_update_variant();
	register_remove_variant();
	register_create_ab_test();
	register_restore_ab_test();
	register_create_personalization_rule();
	register_broadcast_content();
	register_create_audience();
	register_update_audience();
	register_set_block_goal();
	register_set_traffic_percentage();
	register_get_experiment_results();
	register_stop_experiment();
}

/**
 * Register accelerate/get-variants ability.
 *
 * Inspects all variants in a synced pattern, returning their structure,
 * content preview, and experiment state.
 *
 * @return void
 */
function register_get_variants() : void {
	wp_register_ability( 'accelerate/get-variants', [
		'label'       => __( 'Get Variants', 'altis' ),
		'description' => __( 'Inspect all variants in a synced pattern, including content preview, block types, and experiment state.', 'altis' ),
		'category'    => 'accelerate-discovery',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
			],
			'required' => [ 'block_id' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'block_id'   => [ 'type' => 'integer' ],
				'block_type' => [ 'type' => 'string' ],
				'variants'   => [ 'type' => 'array' ],
				'has_fallback' => [
					'type'        => 'boolean',
					'description' => __( 'False when no variant without an audience is marked as the fallback, so visitors without JavaScript or a matching audience see none of the variants. Any variant change through these abilities marks one if a variant has no audience. If every variant targets an audience, remove one variant\'s audience with update-variant (audience_id 0) or add a variant without an audience.', 'altis' ),
				],
				'raw_markup' => [
					'type'        => 'string',
					'description' => __( 'The block\'s full raw markup. Only present when the block has no variants, so callers can obtain the control content to build an A/B test from.', 'altis' ),
				],
				'experiment' => [ 'type' => [ 'object', 'null' ] ],
				'edit_url'   => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_get_variants',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_view_analytics',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Inspecting variants...', 'altis' ),
		],
	] );
}

/**
 * Execute get-variants ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Variant details or error.
 */
function execute_get_variants( array $input ) {
	$block_id = $input['block_id'] ?? 0;

	$post = Variants\validate_block_post( $block_id, 'read_post' );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	$variant_blocks = Variants\get_variant_blocks( $block_id );

	if ( empty( $variant_blocks ) ) {
		// No variants yet: surface the block's full raw markup so callers can
		// obtain the control content that create-ab-test requires as a starting
		// point. Symmetrical with the per-variant `raw_markup` returned below.
		return [
			'block_id'   => $block_id,
			'block_type' => 'standard',
			'variants'   => [],
			'has_fallback' => false,
			'raw_markup' => $post->post_content,
			'experiment' => null,
			'edit_url'   => get_edit_post_link( $block_id, 'raw' ) ?? '',
		];
	}

	// Build variant details.
	$variants = [];
	foreach ( $variant_blocks as $index => $block ) {
		$inner_block_types = array_values( array_filter(
			array_map( function ( $inner ) {
				return $inner['blockName'] ?? null;
			}, $block['innerBlocks'] ?? [] )
		) );

		// Generate a plain-text content preview.
		$rendered = serialize_blocks( $block['innerBlocks'] ?? [] );
		$content_preview = wp_strip_all_tags( $rendered );
		$content_preview = preg_replace( '/\s+/', ' ', trim( $content_preview ) );
		if ( strlen( $content_preview ) > 200 ) {
			$content_preview = substr( $content_preview, 0, 200 ) . '…';
		}

		// Raw block markup for the variant's inner content — agents can use
		// this as a template when creating structurally similar variants.
		$raw_markup = serialize_blocks( $block['innerBlocks'] ?? [] );

		$variants[] = [
			'index'             => $index,
			'title'             => $block['attrs']['title'] ?? sprintf( 'Variant %d', $index + 1 ),
			'content_preview'   => $content_preview,
			'raw_markup'        => $raw_markup,
			'inner_block_types' => $inner_block_types,
			'percentage'        => $block['attrs']['percentage'] ?? null,
			'audience_id'       => $block['attrs']['audience'] ?? null,
			'fallback'          => GlobalBlocks\is_fallback_variant( $block['attrs'] ?? [] ),
		];
	}

	$has_fallback = false;
	foreach ( $variants as $variant ) {
		if ( $variant['fallback'] ) {
			$has_fallback = true;
			break;
		}
	}

	// Get experiment state from the Experiment model.
	$experiment_data = null;
	$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );

	// If no active experiment, check for a completed one.
	if ( ! $experiment ) {
		$completed = Experiments\Experiment::query(
			[
				'subject_post_id' => $block_id,
				'test_id'         => 'block',
			],
			[
				'per_page' => 1,
				'order_by' => [ 'updated_at' => 'DESC' ],
			]
		)->get_results();
		if ( is_wp_error( $completed ) ) {
			return $completed;
		}
		$experiment = ! empty( $completed ) ? $completed[0] : null;
	}

	if ( $experiment ) {
		$results = $experiment->get_results();
		$experiment_data = [
			'type'   => $experiment->get_type(),
			'status' => $experiment->get_status(),
			'goal'   => $experiment->get_goal(),
			'winner' => $results['winner'] ?? null,
		];
	}

	// Determine block type from meta.
	$xb_type = get_post_meta( $block_id, '_xb_type', true ) ?: 'standard';

	return [
		'block_id'   => $block_id,
		'block_type' => $xb_type,
		'variants'   => $variants,
		'has_fallback' => $has_fallback,
		'experiment' => $experiment_data,
		'edit_url'   => get_edit_post_link( $block_id, 'raw' ) ?? '',
	];
}

/**
 * Register accelerate/add-variant ability.
 *
 * Appends a new variant to an existing synced pattern.
 *
 * @return void
 */
function register_add_variant() : void {
	wp_register_ability( 'accelerate/add-variant', [
		'label'       => __( 'Add Variant', 'altis' ),
		'description' => __( 'Add a new variant to a synced pattern that already has variants. Works for both A/B tests and personalization.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
				'content' => [
					'type'        => 'string',
					'description' => __( 'Variant content as block markup or plain text/HTML.', 'altis' ),
				],
				'title' => [
					'type'        => 'string',
					'description' => __( 'Variant title (optional, auto-generated if omitted).', 'altis' ),
				],
				'percentage' => [
					'type'        => 'integer',
					'minimum'     => 1,
					'maximum'     => 100,
					'description' => __( 'Traffic weight for this variant (optional).', 'altis' ),
				],
				'audience_id' => [
					'type'        => 'integer',
					'description' => __( 'Audience ID for personalization targeting (optional).', 'altis' ),
				],
				'annotations' => [
					'type'                 => 'object',
					'additionalProperties' => [ 'type' => 'string' ],
					'description'          => __( 'Key/value metadata merged into the experiment annotations.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'content' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'       => [ 'type' => 'boolean' ],
				'block_id'      => [ 'type' => 'integer' ],
				'variant_index' => [ 'type' => 'integer' ],
				'variant_count' => [ 'type' => 'integer' ],
				'edit_url'      => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_add_variant',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Adding variant...', 'altis' ),
		],
	] );
}

/**
 * Execute add-variant ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_add_variant( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$content = $input['content'] ?? '';

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( empty( $content ) ) {
		return new WP_Error( 'missing_content', __( 'content is required.', 'altis' ) );
	}

	$acf_error = validate_acf_content_markups( [ $content ] );
	if ( is_wp_error( $acf_error ) ) {
		return $acf_error;
	}

	// Validate audience if provided.
	if ( ! empty( $input['audience_id'] ) ) {
		$audience = validate_audience_post( (int) $input['audience_id'] );
		if ( is_wp_error( $audience ) ) {
			return $audience;
		}
	}

	$variant_blocks = Variants\get_variant_blocks( $block_id );
	if ( empty( $variant_blocks ) ) {
		return new WP_Error(
			'no_variants',
			__( 'This synced pattern has no variants yet. Use create-ab-test or create-personalization-rule first.', 'altis' )
		);
	}

	$new_index = count( $variant_blocks );

	// Build attributes.
	$attrs = [
		'title' => $input['title'] ?? sprintf( 'Variant %d', $new_index + 1 ),
	];
	if ( isset( $input['percentage'] ) ) {
		$attrs['percentage'] = $input['percentage'];
	}
	if ( ! empty( $input['audience_id'] ) ) {
		$attrs['audience'] = $input['audience_id'];
	}

	$variant_blocks[] = Variants\build_variant_block( $content, $attrs );

	$result = Variants\save_variant_blocks( $block_id, $variant_blocks );
	if ( is_wp_error( $result ) ) {
		return $result;
	}

	// Sync experiment state.
	Variants\sync_post_experiment( $block_id );

	// Merge annotations if provided.
	if ( ! empty( $input['annotations'] ) ) {
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( $experiment ) {
			$experiment->set_annotations( array_merge( $experiment->get_annotations(), $input['annotations'] ) );
			$experiment->save();
		}
	}

	return [
		'success'       => true,
		'block_id'      => $block_id,
		'variant_index' => $new_index,
		'variant_count' => count( $variant_blocks ),
		'edit_url'      => get_edit_post_link( $block_id, 'raw' ),
	];
}

/**
 * Register accelerate/update-variant ability.
 *
 * Updates an existing variant's content and/or attributes.
 *
 * @return void
 */
function register_update_variant() : void {
	wp_register_ability( 'accelerate/update-variant', [
		'label'       => __( 'Update Variant', 'altis' ),
		'description' => __( 'Update an existing variant\'s content, title, traffic weight, or audience targeting. The fallback variant cannot target an audience; pass audience_id 0 to remove a variant\'s audience.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
				'variant_index' => [
					'type'        => 'integer',
					'minimum'     => 0,
					'description' => __( 'Zero-based index of the variant to update.', 'altis' ),
				],
				'content' => [
					'type'        => 'string',
					'description' => __( 'New content as block markup or plain text/HTML (optional).', 'altis' ),
				],
				'title' => [
					'type'        => 'string',
					'description' => __( 'New variant title (optional).', 'altis' ),
				],
				'percentage' => [
					'type'        => 'integer',
					'minimum'     => 1,
					'maximum'     => 100,
					'description' => __( 'New traffic weight (optional).', 'altis' ),
				],
				'audience_id' => [
					'type'        => 'integer',
					'description' => __( 'New audience ID for personalization (optional). Pass 0 to remove the audience.', 'altis' ),
				],
				'annotations' => [
					'type'                 => 'object',
					'additionalProperties' => [ 'type' => 'string' ],
					'description'          => __( 'Key/value metadata merged into the experiment annotations.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'variant_index' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'       => [ 'type' => 'boolean' ],
				'block_id'      => [ 'type' => 'integer' ],
				'variant_index' => [ 'type' => 'integer' ],
				'variant_title' => [ 'type' => 'string' ],
				'edit_url'      => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_update_variant',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Updating variant...', 'altis' ),
		],
	] );
}

/**
 * Execute update-variant ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_update_variant( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$variant_index = $input['variant_index'] ?? null;

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( $variant_index === null ) {
		return new WP_Error( 'missing_variant_index', __( 'variant_index is required.', 'altis' ) );
	}

	// Must provide at least one field to update.
	$has_update = isset( $input['content'] ) || isset( $input['title'] )
		|| isset( $input['percentage'] ) || isset( $input['audience_id'] )
		|| ! empty( $input['annotations'] );
	if ( ! $has_update ) {
		return new WP_Error( 'no_updates', __( 'At least one of content, title, percentage, audience_id, or annotations must be provided.', 'altis' ) );
	}

	// Validate audience if provided.
	if ( isset( $input['audience_id'] ) && $input['audience_id'] ) {
		$audience = validate_audience_post( (int) $input['audience_id'] );
		if ( is_wp_error( $audience ) ) {
			return $audience;
		}
	}

	$variant_blocks = Variants\get_variant_blocks( $block_id );
	$variant_blocks = Variants\ensure_fallback( $variant_blocks );

	if ( $variant_index < 0 || $variant_index >= count( $variant_blocks ) ) {
		return new WP_Error(
			'invalid_variant_index',
			sprintf(
				/* translators: %d: number of variants */
				__( 'variant_index out of range. This block has %d variant(s).', 'altis' ),
				count( $variant_blocks )
			)
		);
	}

	if ( (int) ( $input['audience_id'] ?? 0 ) !== 0 && ! empty( $variant_blocks[ $variant_index ]['attrs']['fallback'] ) ) {
		return new WP_Error(
			'fallback_audience',
			__( 'The fallback variant can\'t target an audience, because it is shown to everyone else. Add a new variant for this audience instead.', 'altis' )
		);
	}

	// Update content if provided.
	if ( isset( $input['content'] ) ) {
		$acf_error = validate_acf_content_markups( [ $input['content'] ] );
		if ( is_wp_error( $acf_error ) ) {
			return $acf_error;
		}

		$inner_blocks = parse_blocks( $input['content'] );
		if ( empty( $inner_blocks ) || ( count( $inner_blocks ) === 1 && empty( $inner_blocks[0]['blockName'] ) ) ) {
			$inner_blocks = parse_blocks(
				'<!-- wp:paragraph --><p>' . esc_html( $input['content'] ) . '</p><!-- /wp:paragraph -->'
			);
		}
		$variant_blocks[ $variant_index ]['innerBlocks']  = $inner_blocks;
		$variant_blocks[ $variant_index ]['innerContent'] = array_fill( 0, count( $inner_blocks ), null );
	}

	// Update attributes.
	if ( isset( $input['title'] ) ) {
		$variant_blocks[ $variant_index ]['attrs']['title'] = $input['title'];
	}
	if ( isset( $input['percentage'] ) ) {
		$variant_blocks[ $variant_index ]['attrs']['percentage'] = (int) $input['percentage'];
	}
	if ( isset( $input['audience_id'] ) ) {
		if ( $input['audience_id'] ) {
			$variant_blocks[ $variant_index ]['attrs']['audience'] = (int) $input['audience_id'];
		} else {
			unset( $variant_blocks[ $variant_index ]['attrs']['audience'] );
		}
	}

	$result = Variants\save_variant_blocks( $block_id, $variant_blocks );
	if ( is_wp_error( $result ) ) {
		return $result;
	}

	// Sync experiment state.
	Variants\sync_post_experiment( $block_id );

	// Merge annotations if provided.
	if ( ! empty( $input['annotations'] ) ) {
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( $experiment ) {
			$experiment->set_annotations( array_merge( $experiment->get_annotations(), $input['annotations'] ) );
			$experiment->save();
		}
	}

	$variant_title = $variant_blocks[ $variant_index ]['attrs']['title']
		?? sprintf( 'Variant %d', $variant_index + 1 );

	return [
		'success'       => true,
		'block_id'      => $block_id,
		'variant_index' => $variant_index,
		'variant_title' => $variant_title,
		'edit_url'      => get_edit_post_link( $block_id, 'raw' ),
	];
}

/**
 * Register accelerate/remove-variant ability.
 *
 * Removes a variant from a synced pattern.
 *
 * @return void
 */
function register_remove_variant() : void {
	wp_register_ability( 'accelerate/remove-variant', [
		'label'       => __( 'Remove Variant', 'altis' ),
		'description' => __( 'Remove a variant from a synced pattern. Cannot remove the last variant, or the fallback variant unless another variant has no audience.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
				'variant_index' => [
					'type'        => 'integer',
					'minimum'     => 0,
					'description' => __( 'Zero-based index of the variant to remove.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'variant_index' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'            => [ 'type' => 'boolean' ],
				'block_id'           => [ 'type' => 'integer' ],
				'remaining_variants' => [ 'type' => 'integer' ],
				'edit_url'           => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_remove_variant',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'          => true,
			'mcp' => [ 'public' => true ],
			'destructive'           => true,
			'requires_confirmation' => true,
			'thinking_message'      => __( 'Removing variant...', 'altis' ),
		],
	] );
}

/**
 * Execute remove-variant ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_remove_variant( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$variant_index = $input['variant_index'] ?? null;

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( $variant_index === null ) {
		return new WP_Error( 'missing_variant_index', __( 'variant_index is required.', 'altis' ) );
	}

	$variant_blocks = Variants\get_variant_blocks( $block_id );
	$variant_blocks = Variants\ensure_fallback( $variant_blocks );

	if ( $variant_index < 0 || $variant_index >= count( $variant_blocks ) ) {
		return new WP_Error(
			'invalid_variant_index',
			sprintf(
				/* translators: %d: number of variants */
				__( 'variant_index out of range. This block has %d variant(s).', 'altis' ),
				count( $variant_blocks )
			)
		);
	}

	if ( count( $variant_blocks ) < 2 ) {
		return new WP_Error(
			'cannot_remove_last',
			__( 'Cannot remove the last variant. Downgrade the block to standard instead.', 'altis' )
		);
	}

	// Remove the variant.
	$removed = array_splice( $variant_blocks, $variant_index, 1 );

	// The fallback can only be removed if another variant can take its place.
	if ( ! empty( $removed[0]['attrs']['fallback'] ) ) {
		$has_fallback = false;
		foreach ( Variants\ensure_fallback( $variant_blocks ) as $variant_block ) {
			if ( ! empty( $variant_block['attrs']['fallback'] ) ) {
				$has_fallback = true;
				break;
			}
		}

		if ( ! $has_fallback ) {
			return new WP_Error(
				'cannot_remove_fallback',
				__( 'Cannot remove the fallback variant while every other variant targets an audience. Add a variant without an audience first.', 'altis' )
			);
		}
	}

	$result = Variants\save_variant_blocks( $block_id, $variant_blocks );
	if ( is_wp_error( $result ) ) {
		return $result;
	}

	// Sync experiment state.
	Variants\sync_post_experiment( $block_id );

	return [
		'success'            => true,
		'block_id'           => $block_id,
		'remaining_variants' => count( $variant_blocks ),
		'edit_url'           => get_edit_post_link( $block_id, 'raw' ),
	];
}

/**
 * Register accelerate/create-ab-test ability.
 *
 * The core engine. Converts a standard block into an Experiment Block with variants.
 *
 * ## Experiment provenance — annotations['source'] convention
 *
 * The `annotations` input key (and the `Experiment::set_annotations()` call below)
 * supports an optional `source` key that records how the experiment was created:
 *
 *   - 'manual'   — human-authored via the block editor (default when absent).
 *   - 'ai'       — one-shot AI-authored experiment (created once and left to run).
 *   - 'autopilot'— experiment is managed by a continuous AI optimisation loop that
 *                  may add, remove, or rewrite variants as the loop progresses.
 *
 * Consumers (REST API, overview UI, block editor insights) read the value via
 * `$experiment->get_annotations()['source'] ?? 'manual'` and should treat any
 * absent or unrecognised value as 'manual'.
 *
 * @return void
 */
function register_create_ab_test() : void {
	wp_register_ability( 'accelerate/create-ab-test', [
		'label'       => __( 'Create A/B Test', 'altis' ),
		'description' => __( 'Add variants to a synced pattern to create an A/B test.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
				'hypothesis' => [
					'type'        => 'string',
					'description' => __( 'Natural language description of what is being tested.', 'altis' ),
				],
				'goal' => [
					'type'        => 'string',
					'enum'        => array_keys( \Altis\Accelerate\Experiments\get_goals() ),
					'default'     => 'engagement',
					'description' => __( 'Conversion goal metric — one of the site\'s registered goals. Core goals: engagement (interacts with the block), click_any_link (clicks any link in the block), submit_form (submits a form in the block). The active theme may register additional goals.', 'altis' ),
				],
				'variants' => [
					'type'     => 'array',
					'minItems' => 2,
					'items'    => [
						'type'       => 'object',
						'properties' => [
							'title'   => [ 'type' => 'string' ],
							'content' => [
								'type'        => 'string',
								'description' => __( 'Block content (HTML or block markup).', 'altis' ),
							],
						],
					],
					'description' => __( 'Array of variant objects with title and content.', 'altis' ),
				],
				'traffic_percentage' => [
					'type'    => 'integer',
					'minimum' => 1,
					'maximum' => 100,
					'default' => 100,
					'description' => __( 'Percentage of traffic to include in test.', 'altis' ),
				],
				'annotations' => [
					'type'                 => 'object',
					'additionalProperties' => [ 'type' => 'string' ],
					'description'          => __( 'Key/value metadata. Use namespace:key format (e.g. "recommendation:pattern").', 'altis' ),
				],
				'expected_content_hash' => [
					'type'        => 'string',
					'pattern'     => '^[a-f0-9]{64}$',
					'description' => __( 'SHA-256 hash of the current raw block markup. Provide with request_id for recoverable creation.', 'altis' ),
				],
				'request_id' => [
					'type'        => 'string',
					'pattern'     => '^[A-Za-z0-9._-]{1,128}$',
					'description' => __( 'Stable caller request ID. Provide with expected_content_hash for recoverable creation and retry reconciliation.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'variants' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'        => [ 'type' => 'boolean' ],
				'block_id'       => [ 'type' => 'integer' ],
				'variants_count' => [ 'type' => 'integer' ],
				'edit_url'       => [ 'type' => 'string' ],
				'request_id'     => [ 'type' => 'string' ],
				'experiment_id'  => [ 'type' => 'integer' ],
				'original_content_hash' => [ 'type' => 'string' ],
				'current_content_hash'  => [ 'type' => 'string' ],
				'recovery_available'    => [ 'type' => 'boolean' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_create_ab_test',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'          => true,
			'mcp' => [ 'public' => true ],
			'destructive'           => true,
			'requires_confirmation' => true,
			'thinking_message'      => __( 'Creating A/B test variants...', 'altis' ),
		],
	] );
}

/**
 * Execute create-ab-test ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_create_ab_test( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$hypothesis = $input['hypothesis'] ?? '';
	$goal = $input['goal'] ?? 'engagement';
	$variants = $input['variants'] ?? [];
	$traffic_percentage = $input['traffic_percentage'] ?? 100;
	$expected_content_hash = (string) ( $input['expected_content_hash'] ?? '' );
	$request_id = (string) ( $input['request_id'] ?? '' );

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( count( $variants ) < 2 ) {
		return new WP_Error( 'insufficient_variants', __( 'At least 2 variants are required for an A/B test.', 'altis' ) );
	}

	foreach ( $variants as $index => $variant ) {
		$title = is_array( $variant ) ? ( $variant['title'] ?? sprintf( 'Variant %d', $index + 1 ) ) : '';
		$content = is_array( $variant ) ? ( $variant['content'] ?? '' ) : '';
		if ( trim( (string) $title ) === '' || trim( (string) $content ) === '' ) {
			return new WP_Error( 'invalid_variant', __( 'Every A/B test variant needs a non-empty title and content.', 'altis' ) );
		}
	}

	$has_recovery_fields = $expected_content_hash !== '' || $request_id !== '';
	if ( $has_recovery_fields && ( $expected_content_hash === '' || $request_id === '' || ! Recovery\is_valid_request_id( (string) $request_id ) || ! preg_match( '/^[a-f0-9]{64}$/', (string) $expected_content_hash ) ) ) {
		return new WP_Error( 'invalid_recovery_request', __( 'expected_content_hash and request_id must be supplied together for recoverable A/B-test creation.', 'altis' ) );
	}

	$acf_error = validate_acf_content_markups( array_map( function ( $variant ) : string {
		if ( ! is_array( $variant ) ) {
			return '';
		}

		return $variant['content'] ?? '';
	}, $variants ) );
	if ( is_wp_error( $acf_error ) ) {
		return $acf_error;
	}

	if ( ! Recovery\acquire_lock( $block_id ) ) {
		return new WP_Error( 'recovery_in_progress', __( 'Another A/B-test create or restore request is already running for this synced pattern. Read the current state before retrying.', 'altis' ) );
	}

	try {
		// Re-read after acquiring the database-backed lock so an editor change
		// between the initial read and this request cannot be overwritten.
		$post = get_post( $block_id );
		if ( ! $post ) {
			return new WP_Error( 'invalid_block', __( 'Block not found or not a synced pattern.', 'altis' ) );
		}

		if ( $has_recovery_fields ) {
			$existing_receipt = Recovery\get_receipt( $block_id, (string) $request_id );
			if ( $existing_receipt ) {
				$current_hash = Recovery\content_hash( $post->post_content );
				if ( ( $existing_receipt['status'] ?? '' ) === 'created'
					&& hash_equals( (string) ( $existing_receipt['created_content_hash'] ?? '' ), $current_hash ) ) {
					return [
						'success'               => true,
						'block_id'              => $block_id,
						'variants_count'        => count( $variants ),
						'edit_url'              => get_edit_post_link( $block_id, 'raw' ),
						'request_id'            => $request_id,
						'experiment_id'         => (int) ( $existing_receipt['created_experiment_id'] ?? 0 ),
						'original_content_hash' => $existing_receipt['original_content_hash'],
						'current_content_hash'  => $current_hash,
						'recovery_available'    => true,
					];
				}

				return new WP_Error( 'ambiguous_request', __( 'This request ID already has a recovery receipt, but the current block does not match its created state. Read the block and reconcile it before making another change.', 'altis' ) );
			}

			if ( ! hash_equals( (string) $expected_content_hash, Recovery\content_hash( $post->post_content ) ) ) {
				return new WP_Error( 'stale_block_state', __( 'The synced pattern changed after it was reviewed. Read it again before creating an A/B test.', 'altis' ) );
			}
		}

		$block_type = get_post_meta( $block_id, '_xb_type', true ) ?: 'standard';
		$is_personalization = get_post_meta( $block_id, '_xb_personalization', true );
		$has_active_experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( $block_type === 'personalization' || $is_personalization || $has_active_experiment
			|| ( $has_recovery_fields && ( $block_type !== 'standard' || ! empty( Variants\get_variant_blocks( $block_id ) ) ) ) ) {
			return new WP_Error( 'unsupported_block_state', __( 'A/B-test creation cannot change an active experiment or personalization rule. Recoverable creation also requires a standard synced pattern.', 'altis' ) );
		}

		$receipt = null;
		if ( $has_recovery_fields ) {
			$receipt = Recovery\capture_receipt( $post, (string) $request_id );
			if ( is_wp_error( $receipt ) ) {
				return $receipt;
			}
			if ( ! Recovery\store_receipt( $block_id, (string) $request_id, $receipt ) ) {
				return new WP_Error( 'recovery_receipt_failed', __( 'Could not save the recovery receipt before changing this synced pattern.', 'altis' ) );
			}
		}

	// Round 2+: if a previous experiment on this block has already completed, its
	// block-level state (results winner, end_time, completed/ended flags) would
	// otherwise leak into the new generation and insta-complete it. Clear it
	// before writing any new state. Gate on "no active experiment but a prior one
	// ended" so we never reset a running/paused test being reconfigured.
	maybe_reset_stale_experiment_state( $block_id );

	// Build variant blocks using shared helpers.
	$variant_blocks = [];
	foreach ( $variants as $index => $variant ) {
		$variant_blocks[] = Variants\build_variant_block(
			$variant['content'] ?? '',
			[ 'title' => $variant['title'] ?? sprintf( 'Variant %d', $index + 1 ) ]
		);
	}

	// Save variant blocks and trigger metadata sync.
	$result = Variants\save_variant_blocks( $block_id, $variant_blocks );
	if ( is_wp_error( $result ) ) {
		if ( $has_recovery_fields ) {
			$rollback = Recovery\restore_receipt( $block_id, (string) $request_id, $receipt );
			if ( is_wp_error( $rollback ) ) {
				return $rollback;
			}
		}
		return $result;
	}
	if ( $has_recovery_fields ) {
		$written_post = get_post( $block_id );
		$receipt = Recovery\mark_created( $block_id, (string) $request_id, $receipt, 0, $written_post ? $written_post->post_content : '' );
	}

	// Set A/B test meta.
	update_post_meta( $block_id, '_xb_abtest', true );
	update_post_meta( $block_id, '_xb_type', 'abtest' );
	update_post_meta( $block_id, '_xb_goal', $goal );
	update_post_meta( $block_id, '_xb_traffic_percentage', $traffic_percentage );
	delete_post_meta( $block_id, '_xb_personalization' );

	if ( $hypothesis ) {
		update_post_meta( $block_id, '_xb_hypothesis', sanitize_text_field( $hypothesis ) );
	}

	// Start the experiment via the canonical editor path. save_variant_blocks()
	// already ran save_variants() once, but that was before the _xb_type meta
	// above was set, so it saw a 'standard' block and bailed without syncing the
	// _altis_ab_test_block_variants meta or the start metas. Re-run it now that
	// the type is 'abtest', then flip the started/paused state — which also
	// initialises test_mode + burn_in phase on the row (see
	// update_is_ab_test_started_for_post). Do NOT pre-set test_mode here; that
	// would disarm the phase init.
	GlobalBlocks\save_variants( get_post( $block_id ) );
	if ( $has_recovery_fields ) {
		$created_experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		$receipt = Recovery\mark_created(
			$block_id,
			(string) $request_id,
			$receipt,
			$created_experiment ? (int) $created_experiment->get_id() : 0,
			(string) get_post_field( 'post_content', $block_id )
		);
	}
	Experiments\update_is_ab_test_started_for_post( 'block', $block_id, true );
	Experiments\update_is_ab_test_paused_for_post( 'block', $block_id, false );

	// save_variants() resets traffic percentage to 100; restore the requested
	// value so a non-default traffic_percentage survives.
	Experiments\update_ab_test_traffic_percentage_for_post( 'block', $block_id, (int) $traffic_percentage );

	// Save annotations if provided.
	$annotations = $input['annotations'] ?? [];
	if ( ! empty( $annotations ) ) {
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( $experiment ) {
			$experiment->set_annotations( $annotations );
			$experiment->save();
		}
	}

		$current_post = get_post( $block_id );
		$current_content = $current_post ? $current_post->post_content : '';
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		$experiment_id = $experiment ? (int) $experiment->get_id() : 0;
		if ( $has_recovery_fields ) {
			$receipt = Recovery\mark_created( $block_id, (string) $request_id, $receipt, $experiment_id, $current_content );
		}

		$result = [
		'success'        => true,
		'block_id'       => $block_id,
		'variants_count' => count( $variants ),
		'edit_url'       => get_edit_post_link( $block_id, 'raw' ),
		];
		if ( $has_recovery_fields ) {
			$result['request_id'] = $request_id;
			$result['experiment_id'] = $experiment_id;
			$result['original_content_hash'] = $receipt['original_content_hash'];
			$result['current_content_hash'] = Recovery\content_hash( $current_content );
			$result['recovery_available'] = true;
		}

		return $result;
	} finally {
		Recovery\release_lock( $block_id );
	}
}

/**
 * Register accelerate/restore-ab-test ability.
 *
 * Restores a recoverable A/B-test creation when the block still has exactly
 * the content created by that request. It never overwrites a newer edit.
 *
 * @return void
 */
function register_restore_ab_test() : void {
	wp_register_ability( 'accelerate/restore-ab-test', [
		'label'       => __( 'Restore A/B Test', 'altis' ),
		'description' => __( 'Restore a synced pattern and its experiment metadata from a recoverable A/B-test creation.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [ 'type' => 'integer' ],
				'request_id' => [ 'type' => 'string', 'pattern' => '^[A-Za-z0-9._-]{1,128}$' ],
				'expected_current_hash' => [ 'type' => 'string', 'pattern' => '^[a-f0-9]{64}$' ],
			],
			'required' => [ 'block_id', 'request_id', 'expected_current_hash' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'               => [ 'type' => 'boolean' ],
				'block_id'              => [ 'type' => 'integer' ],
				'request_id'            => [ 'type' => 'string' ],
				'original_content_hash' => [ 'type' => 'string' ],
				'current_content_hash'  => [ 'type' => 'string' ],
				'restored'              => [ 'type' => 'boolean' ],
				'edit_url'              => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_restore_ab_test',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'          => true,
			'mcp' => [ 'public' => true ],
			'destructive'           => true,
			'requires_confirmation' => true,
			'thinking_message'      => __( 'Restoring A/B test changes...', 'altis' ),
		],
	] );
}

/**
 * Execute restore-ab-test ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_restore_ab_test( array $input ) {
	$block_id = (int) ( $input['block_id'] ?? 0 );
	$request_id = (string) ( $input['request_id'] ?? '' );
	$expected_current_hash = (string) ( $input['expected_current_hash'] ?? '' );

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}
	if ( ! Recovery\is_valid_request_id( $request_id ) || ! preg_match( '/^[a-f0-9]{64}$/', $expected_current_hash ) ) {
		return new WP_Error( 'invalid_recovery_request', __( 'block_id, request_id, and expected_current_hash are required to restore an A/B test.', 'altis' ) );
	}
	if ( ! Recovery\acquire_lock( $block_id ) ) {
		return new WP_Error( 'recovery_in_progress', __( 'Another A/B-test create or restore request is already running for this synced pattern. Read the current state before retrying.', 'altis' ) );
	}

	try {
		$post = get_post( $block_id );
		$receipt = Recovery\get_receipt( $block_id, $request_id );
		if ( ! $post || ! $receipt ) {
			return new WP_Error( 'recovery_not_found', __( 'No matching recovery receipt was found for this synced pattern and request.', 'altis' ) );
		}

		$current_hash = Recovery\content_hash( $post->post_content );
		if ( ( $receipt['status'] ?? '' ) === 'restored' ) {
			if ( hash_equals( (string) $receipt['original_content_hash'], $current_hash ) ) {
				return [
					'success'               => true,
					'block_id'              => $block_id,
					'request_id'            => $request_id,
					'original_content_hash' => $receipt['original_content_hash'],
					'current_content_hash'  => $current_hash,
					'restored'              => true,
					'edit_url'              => get_edit_post_link( $block_id, 'raw' ),
				];
			}
			return new WP_Error( 'stale_block_state', __( 'The synced pattern changed after it was restored. It will not be overwritten.', 'altis' ) );
		}

		if ( ( $receipt['status'] ?? '' ) !== 'created'
			|| ! hash_equals( (string) $receipt['created_content_hash'], $expected_current_hash )
			|| ! hash_equals( $expected_current_hash, $current_hash ) ) {
			return new WP_Error( 'stale_block_state', __( 'The synced pattern changed after A/B-test creation. It will not be overwritten.', 'altis' ) );
		}

		$restored = Recovery\restore_receipt( $block_id, $request_id, $receipt );
		if ( is_wp_error( $restored ) ) {
			return $restored;
		}
		$restored_hash = (string) $receipt['original_content_hash'];

		return [
			'success'               => true,
			'block_id'              => $block_id,
			'request_id'            => $request_id,
			'original_content_hash' => $receipt['original_content_hash'],
			'current_content_hash'  => $restored_hash,
			'restored'              => true,
			'edit_url'              => get_edit_post_link( $block_id, 'raw' ),
		];
	} finally {
		Recovery\release_lock( $block_id );
	}
}

/**
 * Register accelerate/create-personalization-rule ability.
 *
 * Sets up conditional display rules for targeted content.
 *
 * @return void
 */
function register_create_personalization_rule() : void {
	wp_register_ability( 'accelerate/create-personalization-rule', [
		'label'       => __( 'Create Personalization Rule', 'altis' ),
		'description' => __( 'Set up conditional display rules for targeted content based on audience segments.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern post ID.', 'altis' ),
				],
				'audience_id' => [
					'type'        => 'integer',
					'description' => __( 'Target audience post ID.', 'altis' ),
				],
				'personalized_content' => [
					'type'        => 'string',
					'description' => __( 'Content to show to matching audience.', 'altis' ),
				],
				'fallback_content' => [
					'type'        => 'string',
					'description' => __( 'Default content for non-matching visitors.', 'altis' ),
				],
				'annotations' => [
					'type'                 => 'object',
					'additionalProperties' => [ 'type' => 'string' ],
					'description'          => __( 'Key/value metadata. Use namespace:key format (e.g. "recommendation:pattern").', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'audience_id', 'personalized_content' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'  => [ 'type' => 'boolean' ],
				'block_id' => [ 'type' => 'integer' ],
				'edit_url' => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_create_personalization_rule',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Setting up personalization rule...', 'altis' ),
		],
	] );
}

/**
 * Execute create-personalization-rule ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_create_personalization_rule( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$audience_id = $input['audience_id'] ?? 0;
	$personalized_content = $input['personalized_content'] ?? '';
	$fallback_content = $input['fallback_content'] ?? '';

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( ! $audience_id ) {
		return new WP_Error( 'missing_audience_id', __( 'audience_id is required.', 'altis' ) );
	}

	$audience = validate_audience_post( (int) $audience_id );
	if ( is_wp_error( $audience ) ) {
		return $audience;
	}

	// Use existing content as fallback if none provided.
	if ( ! $fallback_content ) {
		$fallback_content = $post->post_content;
	}

	$acf_error = validate_acf_content_markups( [ $fallback_content, $personalized_content ] );
	if ( is_wp_error( $acf_error ) ) {
		return $acf_error;
	}

	// Build variant blocks using shared helpers.
	$variant_blocks = [
		Variants\build_variant_block( $fallback_content, [
			'title'    => __( 'Fallback', 'altis' ),
			'fallback' => true,
		] ),
		Variants\build_variant_block( $personalized_content, [
			'title'    => $audience->post_title,
			'audience' => $audience_id,
		] ),
	];

	// Round 2+: clear any completed prior generation's stale block state before
	// writing new state (see execute_create_ab_test for the rationale).
	maybe_reset_stale_experiment_state( $block_id );

	// Save variant blocks and trigger metadata sync.
	$result = Variants\save_variant_blocks( $block_id, $variant_blocks );
	if ( is_wp_error( $result ) ) {
		return $result;
	}

	// Set personalization meta.
	update_post_meta( $block_id, '_xb_personalization', true );
	update_post_meta( $block_id, '_xb_type', 'personalization' );
	delete_post_meta( $block_id, '_xb_abtest' );

	// Start the rule via the canonical editor path. save_variant_blocks() ran
	// save_variants() before the _xb_type meta above was set, so it saw a
	// 'standard' block and bailed. Re-run it now that the type is
	// 'personalization', then flip started/unpaused. Personalization has no
	// bandit phases, so update_is_ab_test_started_for_post() resolves the mode
	// but leaves the phase machinery untouched for this type at cron time.
	GlobalBlocks\save_variants( get_post( $block_id ) );
	Experiments\update_is_ab_test_started_for_post( 'block', $block_id, true );
	Experiments\update_is_ab_test_paused_for_post( 'block', $block_id, false );

	// Save annotations if provided.
	$annotations = $input['annotations'] ?? [];
	if ( ! empty( $annotations ) ) {
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( $experiment ) {
			$experiment->set_annotations( $annotations );
			$experiment->save();
		}
	}

	return [
		'success'  => true,
		'block_id' => $block_id,
		'edit_url' => get_edit_post_link( $block_id, 'raw' ),
	];
}

/**
 * Register accelerate/broadcast-content ability.
 *
 * Pushes content to multiple locations site-wide.
 *
 * @return void
 */
function register_broadcast_content() : void {
	wp_register_ability( 'accelerate/broadcast-content', [
		'label'       => __( 'Broadcast Content', 'altis' ),
		'description' => __( 'Create a broadcast campaign to push content to multiple locations site-wide.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_ids' => [
					'type'  => 'array',
					'items' => [ 'type' => 'integer' ],
					'description' => __( 'Synced Pattern IDs to include in broadcast.', 'altis' ),
				],
				'title' => [
					'type'        => 'string',
					'description' => __( 'Broadcast campaign title.', 'altis' ),
				],
			],
			'required' => [ 'block_ids', 'title' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'      => [ 'type' => 'boolean' ],
				'broadcast_id' => [ 'type' => 'integer' ],
				'edit_url'     => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_broadcast_content',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_manage_experiments',
		'meta' => [
			'show_in_rest'          => true,
			'destructive'           => true,
			'requires_confirmation' => true,
			'thinking_message'      => __( 'Creating broadcast campaign...', 'altis' ),
		],
	] );
}

/**
 * Execute broadcast-content ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_broadcast_content( array $input ) {
	$block_ids = $input['block_ids'] ?? [];
	$title = $input['title'] ?? '';

	if ( empty( $block_ids ) ) {
		return new WP_Error( 'missing_block_ids', __( 'block_ids is required.', 'altis' ) );
	}

	if ( empty( $title ) ) {
		return new WP_Error( 'missing_title', __( 'title is required.', 'altis' ) );
	}

	// Validate all blocks can be edited before publishing their content in a broadcast.
	foreach ( $block_ids as $block_id ) {
		$post = Variants\validate_block_post( (int) $block_id );
		if ( is_wp_error( $post ) ) {
			return $post;
		}
	}

	// Create broadcast post.
	$broadcast_id = wp_insert_post( [
		'post_type'   => 'broadcast',
		'post_title'  => sanitize_text_field( $title ),
		'post_status' => 'publish',
	], true );

	if ( is_wp_error( $broadcast_id ) ) {
		return $broadcast_id;
	}

	// Associate blocks with broadcast.
	update_post_meta( $broadcast_id, '_broadcast_blocks', $block_ids );

	return [
		'success'      => true,
		'broadcast_id' => $broadcast_id,
		'block_count'  => count( $block_ids ),
		'edit_url'     => get_edit_post_link( $broadcast_id, 'raw' ),
	];
}

/**
 * Register accelerate/create-audience ability.
 *
 * Creates a new audience segment from natural language or structured rules.
 *
 * @return void
 */
function register_create_audience() : void {
	wp_register_ability( 'accelerate/create-audience', [
		'label'       => __( 'Create Audience', 'altis' ),
		'description' => __( 'Create a new audience segment with targeting rules.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'title' => [
					'type'        => 'string',
					'description' => __( 'Audience name.', 'altis' ),
				],
				'description' => [
					'type'        => 'string',
					'description' => __( 'Audience description.', 'altis' ),
				],
				'rules' => Helpers\get_audience_rules_schema(),
			],
			'required' => [ 'title', 'rules' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'     => [ 'type' => 'boolean' ],
				'audience_id' => [ 'type' => 'integer' ],
				'edit_url'    => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_create_audience',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Creating audience segment...', 'altis' ),
		],
	] );
}

/**
 * Execute create-audience ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_create_audience( array $input ) {
	$title = $input['title'] ?? '';
	$description = $input['description'] ?? '';
	$rules = $input['rules'] ?? [];

	if ( empty( $title ) ) {
		return new WP_Error( 'missing_title', __( 'title is required.', 'altis' ) );
	}

	if ( empty( $rules ) ) {
		return new WP_Error( 'missing_rules', __( 'rules is required.', 'altis' ) );
	}

	// The audience is published straight away, so the user must be allowed to publish one.
	$audience_type = get_post_type_object( 'audience' );
	if ( ! $audience_type || ! current_user_can( $audience_type->cap->publish_posts ) ) {
		return new WP_Error( 'forbidden_audience', __( 'You do not have permission to create audiences.', 'altis' ), [ 'status' => 403 ] );
	}

	// Create audience post.
	$audience_id = wp_insert_post( [
		'post_type'    => 'audience',
		'post_title'   => sanitize_text_field( $title ),
		'post_excerpt' => sanitize_text_field( $description ),
		'post_status'  => 'publish',
	], true );

	if ( is_wp_error( $audience_id ) ) {
		return $audience_id;
	}

	// Save audience configuration.
	update_post_meta( $audience_id, 'audience', $rules );

	return [
		'success'     => true,
		'audience_id' => $audience_id,
		'edit_url'    => admin_url( 'admin.php?page=audience&id=' . $audience_id ),
	];
}

/**
 * Register accelerate/update-audience ability.
 *
 * Modifies existing audience targeting rules.
 *
 * @return void
 */
function register_update_audience() : void {
	wp_register_ability( 'accelerate/update-audience', [
		'label'       => __( 'Update Audience', 'altis' ),
		'description' => __( 'Modify existing audience segment targeting rules.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'audience_id' => [
					'type'        => 'integer',
					'description' => __( 'Audience post ID to update.', 'altis' ),
				],
				'title' => [
					'type'        => 'string',
					'description' => __( 'New title (optional).', 'altis' ),
				],
				'description' => [
					'type'        => 'string',
					'description' => __( 'New description (optional).', 'altis' ),
				],
				'rules' => Helpers\get_audience_rules_schema(),
			],
			'required' => [ 'audience_id' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'     => [ 'type' => 'boolean' ],
				'audience_id' => [ 'type' => 'integer' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_update_audience',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Updating audience segment...', 'altis' ),
		],
	] );
}

/**
 * Execute update-audience ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_update_audience( array $input ) {
	$audience_id = $input['audience_id'] ?? 0;

	if ( ! $audience_id ) {
		return new WP_Error( 'missing_audience_id', __( 'audience_id is required.', 'altis' ) );
	}

	$post = get_post( $audience_id );

	if ( ! $post || $post->post_type !== 'audience' ) {
		return new WP_Error( 'invalid_audience', __( 'Audience not found.', 'altis' ) );
	}

	if ( ! current_user_can( 'edit_post', $audience_id ) ) {
		return new WP_Error( 'forbidden_audience', __( 'You do not have permission to edit this audience.', 'altis' ), [ 'status' => 403 ] );
	}

	// Build update array.
	$update_args = [ 'ID' => $audience_id ];

	if ( isset( $input['title'] ) ) {
		$update_args['post_title'] = sanitize_text_field( $input['title'] );
	}

	if ( isset( $input['description'] ) ) {
		$update_args['post_excerpt'] = sanitize_text_field( $input['description'] );
	}

	// Update post if there are changes.
	if ( count( $update_args ) > 1 ) {
		$updated = wp_update_post( $update_args, true );
		if ( is_wp_error( $updated ) ) {
			return $updated;
		}
	}

	// Update rules if provided.
	if ( isset( $input['rules'] ) ) {
		update_post_meta( $audience_id, 'audience', $input['rules'] );
	}

	return [
		'success'     => true,
		'audience_id' => $audience_id,
	];
}

/**
 * Register accelerate/set-block-goal ability.
 *
 * Defines the conversion goal for a block.
 *
 * @return void
 */
function register_set_block_goal() : void {
	wp_register_ability( 'accelerate/set-block-goal', [
		'label'       => __( 'Set Block Goal', 'altis' ),
		'description' => __( 'Define the conversion goal metric for tracking block performance.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern post ID.', 'altis' ),
				],
				'goal' => [
					'type'        => 'string',
					'enum'        => array_keys( \Altis\Accelerate\Experiments\get_goals() ),
					'description' => __( 'Conversion goal type — one of the site\'s registered goals. Core goals: engagement, click_any_link, submit_form. The active theme may register additional goals.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'goal' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'  => [ 'type' => 'boolean' ],
				'block_id' => [ 'type' => 'integer' ],
				'goal'     => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_set_block_goal',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Setting block conversion goal...', 'altis' ),
		],
	] );
}

/**
 * Execute set-block-goal ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_set_block_goal( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$goal = $input['goal'] ?? '';

	if ( ! $block_id ) {
		return new WP_Error( 'missing_block_id', __( 'block_id is required.', 'altis' ) );
	}

	if ( ! $goal ) {
		return new WP_Error( 'missing_goal', __( 'goal is required.', 'altis' ) );
	}

	$post = Variants\validate_block_post( (int) $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	// Set goal meta.
	update_post_meta( $block_id, '_xb_goal', sanitize_text_field( $goal ) );

	return [
		'success'  => true,
		'block_id' => $block_id,
		'goal'     => $goal,
	];
}

/**
 * Register accelerate/set-traffic-percentage ability.
 *
 * Adjusts traffic allocation for an experiment.
 *
 * @return void
 */
function register_set_traffic_percentage() : void {
	wp_register_ability( 'accelerate/set-traffic-percentage', [
		'label'       => __( 'Set Traffic Percentage', 'altis' ),
		'description' => __( 'Adjust the percentage of traffic included in an experiment.', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern post ID.', 'altis' ),
				],
				'percentage' => [
					'type'        => 'integer',
					'minimum'     => 1,
					'maximum'     => 100,
					'description' => __( 'Traffic percentage (1-100).', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'percentage' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'    => [ 'type' => 'boolean' ],
				'block_id'   => [ 'type' => 'integer' ],
				'percentage' => [ 'type' => 'integer' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_set_traffic_percentage',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_create_experiments',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Adjusting traffic allocation...', 'altis' ),
		],
	] );
}

/**
 * Execute set-traffic-percentage ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_set_traffic_percentage( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$percentage = $input['percentage'] ?? 100;

	if ( ! $block_id ) {
		return new WP_Error( 'missing_block_id', __( 'block_id is required.', 'altis' ) );
	}

	$post = Variants\validate_block_post( (int) $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	// Validate percentage.
	$percentage = max( 1, min( 100, (int) $percentage ) );

	// Set traffic percentage meta.
	update_post_meta( $block_id, '_xb_traffic_percentage', $percentage );

	return [
		'success'    => true,
		'block_id'   => $block_id,
		'percentage' => $percentage,
	];
}

/**
 * Register accelerate/get-experiment-results ability.
 *
 * Retrieves detailed statistical results for running or completed experiments.
 *
 * @return void
 */
function register_get_experiment_results() : void {
	wp_register_ability( 'accelerate/get-experiment-results', [
		'label'       => __( 'Get Experiment Results', 'altis' ),
		'description' => __( 'Get detailed statistical results for a running or completed experiment (A/B test or personalization).', 'altis' ),
		'category'    => 'accelerate-discovery',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID. Provide this or experiment_id.', 'altis' ),
				],
				'experiment_id' => [
					'type'        => 'integer',
					'description' => __( 'Experiment row ID for historical lookups. Provide this or block_id.', 'altis' ),
				],
				'refresh' => [
					'type'        => 'boolean',
					'default'     => false,
					'description' => __( 'Force refresh of cached results.', 'altis' ),
				],
			],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'block_id'             => [ 'type' => 'integer' ],
				'experiment_id'        => [ 'type' => 'integer' ],
				'experiment_type'      => [ 'type' => 'string' ],
				'status'               => [ 'type' => 'string' ],
				'started_at'           => [ 'type' => 'string' ],
				'ended_at'             => [ 'type' => [ 'string', 'null' ] ],
				'traffic_percentage'   => [ 'type' => 'integer' ],
				'confidence_threshold' => [ 'type' => 'number' ],
				'has_winner'           => [ 'type' => 'boolean' ],
				'winner_variant_index' => [ 'type' => [ 'integer', 'null' ] ],
				'selection_provenance' => [ 'type' => [ 'string', 'null' ] ],
				'variants'             => [ 'type' => 'array' ],
				'recommendation'       => [ 'type' => 'object' ],
				'annotations'          => [
					'type'                 => 'object',
					'additionalProperties' => [ 'type' => 'string' ],
				],
				'edit_url'             => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_get_experiment_results',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_view_analytics',
		'meta' => [
			'show_in_rest'     => true,
			'mcp' => [ 'public' => true ],
			'thinking_message' => __( 'Fetching experiment results...', 'altis' ),
		],
	] );
}

/**
 * Execute get-experiment-results ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Experiment results or error.
 */
function execute_get_experiment_results( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$experiment_id = $input['experiment_id'] ?? 0;

	// Require at least one of block_id or experiment_id.
	if ( ! $block_id && ! $experiment_id ) {
		return new WP_Error( 'missing_identifier', __( 'Provide either block_id or experiment_id.', 'altis' ) );
	}

	if ( $experiment_id ) {
		// Direct lookup by experiment ID.
		$results = Experiments\Experiment::query(
			[ 'id' => $experiment_id ],
			[ 'per_page' => 1 ]
		)->get_results();
		if ( is_wp_error( $results ) ) {
			return $results;
		}
		$experiment = ! empty( $results ) ? $results[0] : null;

		if ( ! $experiment ) {
			return new WP_Error( 'not_found', __( 'Experiment not found.', 'altis' ) );
		}

		// The results carry the subject's titles, so reading them needs the same access as the subject.
		if ( ! Experiments\REST_API\can_read_subject_post( $experiment ) ) {
			return new WP_Error( 'forbidden_experiment', __( 'You do not have permission to view this experiment.', 'altis' ), [ 'status' => 403 ] );
		}

		// Derive block_id from the experiment.
		$block_id = $experiment->get_subject_post_id();
	} else {
		$post = Variants\validate_block_post( $block_id, 'read_post' );
		if ( is_wp_error( $post ) ) {
			return $post;
		}

		// Find the experiment via the Experiment model.
		// First try active (running/paused/draft), then fall back to most recent completed.
		$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );
		if ( ! $experiment ) {
			$completed = Experiments\Experiment::query(
				[
					'subject_post_id' => $block_id,
					'test_id'         => 'block',
					'status'          => Experiments\Experiment::STATUS_COMPLETED,
				],
				[
					'per_page' => 1,
					'order_by' => [ 'updated_at' => 'DESC' ],
				]
			)->get_results();
			if ( is_wp_error( $completed ) ) {
				return $completed;
			}
			$experiment = ! empty( $completed ) ? $completed[0] : null;
		}
	}

	if ( ! $experiment ) {
		return new WP_Error( 'not_experiment', __( 'No experiment found for this block.', 'altis' ) );
	}

	$experiment_type = $experiment->get_type();
	$test_id = $experiment->get_test_id();
	$status = $experiment->get_status();
	$goal = $experiment->get_goal();
	$traffic_percentage = $experiment->get_traffic_percentage();
	$start_time = $experiment->get_start_time();
	$end_time = $experiment->get_end_time();
	$results = $experiment->get_results();

	// Build variants list based on experiment test type.
	$variants = [];
	if ( $test_id === 'block' ) {
		// A completed experiment is historical data. Prefer its immutable
		// snapshot so a later round on the same block cannot relabel its results.
		$snapshot = $experiment->get_variants_snapshot();
		$variant_blocks = $status === Experiments\Experiment::STATUS_COMPLETED && ! empty( $snapshot )
			? []
			: Variants\get_variant_blocks( $block_id );
		foreach ( $variant_blocks as $idx => $block ) {
			$variants[] = [
				'index'       => $idx,
				'title'       => $block['attrs']['title'] ?? sprintf( 'Variant %d', $idx + 1 ),
				'is_control'  => $idx === 0,
				'is_fallback' => GlobalBlocks\is_fallback_variant( $block['attrs'] ?? [] ),
				'audience'    => $block['attrs']['audience'] ?? null,
			];
		}

		// Completed experiments whose block was later edited or downgraded no
		// longer carry variants in the live post content, so get_variant_blocks()
		// returns empty and the stored results would be dropped. Reconstruct the
		// variant list from the experiment's snapshot (titles/attrs) and, failing
		// that, from the stored result rows so historical stats still surface.
		if ( empty( $variants ) ) {
			if ( is_array( $snapshot ) && ! empty( $snapshot ) ) {
				foreach ( $snapshot as $idx => $value ) {
					$title = is_array( $value )
						? ( $value['attrs']['title'] ?? $value['title'] ?? sprintf( 'Variant %d', $idx + 1 ) )
						: ( is_string( $value ) && $value !== '' ? $value : sprintf( 'Variant %d', $idx + 1 ) );
					$variants[] = [
						'index'       => (int) $idx,
						'title'       => $title,
						'is_control'  => $idx === 0,
						'is_fallback' => is_array( $value ) && GlobalBlocks\is_fallback_variant( $value['attrs'] ?? [] ),
						'audience'    => is_array( $value ) ? ( $value['attrs']['audience'] ?? null ) : null,
					];
				}
			} elseif ( ! empty( $results['variants'] ) && is_array( $results['variants'] ) ) {
				foreach ( $results['variants'] as $idx => $value ) {
					$variants[] = [
						'index'       => (int) $idx,
						'title'       => sprintf( 'Variant %d', (int) $idx + 1 ),
						'is_control'  => (int) $idx === 0,
						'is_fallback' => false,
						'audience'    => null,
					];
				}
			}
		}
	} else {
		// Title / featured image experiments: use variants snapshot or post meta.
		$snapshot = $experiment->get_variants_snapshot();
		if ( empty( $snapshot ) ) {
			$snapshot = get_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_variants', true );
		}
		if ( is_array( $snapshot ) ) {
			foreach ( $snapshot as $idx => $value ) {
				$label = $test_id === 'titles' && is_string( $value )
					? $value
					: sprintf( 'Variant %d', $idx + 1 );
				$variants[] = [
					'index'       => (int) $idx,
					'title'       => $label,
					'is_control'  => $idx === 0,
					'is_fallback' => false,
					'audience'    => null,
				];
			}
		}
	}

	// Process results for each variant.
	$has_winner = isset( $results['winner'] );
	$winner_index = $has_winner ? (int) $results['winner'] : null;
	$selection_provenance = $results['selection_provenance'] ?? null;
	$result_variants = $results['variants'] ?? [];

	if ( $experiment_type === Experiments\Experiment::TYPE_PERSONALIZATION ) {
		// Personalization has no bandit/significance machinery, so the stored
		// results carry no per-variant aggregates. Read impressions/conversions
		// straight from ClickHouse the same way the dashboard does: views are
		// grouped by the `audience` column, where each variant's `audience`
		// attribute is the key and the fallback variant maps to audience 0.
		$views = \Altis\Accelerate\Blocks\get_views( $block_id );
		$by_audience = [];
		if ( ! is_wp_error( $views ) && ! empty( $views['variants'] ) ) {
			foreach ( $views['variants'] as $row ) {
				$by_audience[ (int) $row['id'] ] = $row;
			}
		}

		foreach ( $variants as $idx => &$variant ) {
			$audience_key = (int) ( $variant['audience'] ?? 0 );
			$row = $by_audience[ $audience_key ] ?? [];
			$impressions = (int) ( $row['views'] ?? 0 );
			$conversions = (int) ( $row['conversions'] ?? 0 );

			$variant['impressions'] = $impressions;
			$variant['conversions'] = $conversions;
			$variant['conversion_rate'] = $impressions > 0
				? round( ( $conversions / $impressions ) * 100, 2 )
				: 0;
			// No win-probability semantics for personalization.
			$variant['is_winner'] = false;
		}
		unset( $variant );
	} else {
		foreach ( $variants as $idx => &$variant ) {
			$result = $result_variants[ $idx ] ?? [];

			$variant['impressions'] = $result['size'] ?? 0;
			$variant['conversions'] = $result['hits'] ?? 0;
			$variant['conversion_rate'] = isset( $result['rate'] ) ? round( $result['rate'] * 100, 2 ) : 0;
			// Stored `p` IS the Bayesian win probability (0-1, higher = better) —
			// the same value the dashboard renders as P2BB directly. It is NOT a
			// frequentist p-value, so do not invert it.
			$variant['p_value'] = $result['p'] ?? 1;
			$variant['probability_to_beat_control'] = $idx === 0 ? 0 : ( isset( $result['p'] ) ? round( $result['p'] * 100, 2 ) : 0 );
			$variant['is_winner'] = $winner_index === $idx;
		}
		unset( $variant );
	}

	// Generate recommendation.
	$recommendation = generate_experiment_recommendation( $status, $has_winner, $winner_index, $variants, $selection_provenance );

	// Force object semantics for annotations so the read shape matches the
	// write shape: an empty PHP array serializes as `[]`, but annotations are a
	// key/value map (declared `type: object`), so callers must always see `{}`.
	$annotations = $experiment->get_annotations();
	if ( empty( $annotations ) ) {
		$annotations = (object) [];
	}

	return [
		'block_id'             => $block_id,
		'experiment_id'        => $experiment->get_id(),
		'experiment_type'      => $experiment_type,
		'goal'                 => $goal,
		'status'               => $status,
		'started_at'           => $start_time ? gmdate( 'c', intval( $start_time / 1000 ) ) : null,
		'ended_at'             => $end_time ? gmdate( 'c', intval( $end_time / 1000 ) ) : null,
		'traffic_percentage'   => $traffic_percentage,
		'confidence_threshold' => 0.95,
		'has_winner'           => $has_winner,
		'winner_variant_index' => $winner_index,
		'selection_provenance' => $selection_provenance,
		'variants'             => $variants,
		'recommendation'       => $recommendation,
		'annotations'          => $annotations,
		'edit_url'             => get_edit_post_link( $block_id, 'raw' ) ?? '',
	];
}

/**
 * Generate recommendation based on experiment state.
 *
 * @param string    $status       Current status.
 * @param bool      $has_winner   Whether there's a winner.
 * @param int|null  $winner_index Winner variant index.
 * @param array       $variants              Variant data.
 * @param string|null $selection_provenance How the winner was selected.
 * @return array Recommendation with action, message, confidence.
 */
function generate_experiment_recommendation( string $status, bool $has_winner, ?int $winner_index, array $variants, ?string $selection_provenance = null ) : array {
	if ( $has_winner && $winner_index !== null ) {
		$winner = $variants[ $winner_index ] ?? null;
		$winner_title = $winner['title'] ?? 'Variant ' . ( $winner_index + 1 );

		if ( $selection_provenance === 'manual' ) {
			return [
				'action'     => 'none',
				'message'    => sprintf(
					/* translators: %s: winner variant title */
					__( 'Variant "%s" was manually selected. This selection is not statistical evidence.', 'altis' ),
					$winner_title
				),
				'confidence' => 'medium',
			];
		}

		return [
			'action'     => 'declare_winner',
			'message'    => sprintf(
				/* translators: %s: winner variant title */
				__( 'Variant "%s" is the winner with statistical significance. Consider declaring it the winner.', 'altis' ),
				$winner_title
			),
			'confidence' => 'high',
		];
	}

	if ( $status === 'running' ) {
		// Check if we have enough data.
		$total_impressions = array_sum( array_column( $variants, 'impressions' ) );

		if ( $total_impressions < 100 ) {
			return [
				'action'     => 'continue',
				'message'    => __( 'Not enough data yet. Continue running the experiment to gather more impressions.', 'altis' ),
				'confidence' => 'low',
			];
		}

		// Check if any variant is clearly losing.
		$winning_variant = null;
		$winning_prob = 0;

		foreach ( $variants as $idx => $v ) {
			if ( $idx === 0 ) {
				continue;
			}
			if ( $v['probability_to_beat_control'] > $winning_prob ) {
				$winning_prob = $v['probability_to_beat_control'];
				$winning_variant = $v;
			}
		}

		if ( $winning_prob >= 90 ) {
			return [
				'action'     => 'continue',
				'message'    => sprintf(
					/* translators: %s: variant title, %d: probability percentage */
					__( 'Variant "%s" is performing well (%d%% probability to beat control). Continue to reach statistical significance.', 'altis' ),
					$winning_variant['title'],
					(int) $winning_prob
				),
				'confidence' => 'medium',
			];
		}

		return [
			'action'     => 'continue',
			'message'    => __( 'Experiment is running. No clear winner yet. Continue to gather more data.', 'altis' ),
			'confidence' => 'low',
		];
	}

	if ( $status === 'paused' ) {
		return [
			'action'     => 'resume',
			'message'    => __( 'Experiment is paused. Consider resuming to continue gathering data.', 'altis' ),
			'confidence' => 'medium',
		];
	}

	if ( $status === 'completed' && ! $has_winner ) {
		return [
			'action'     => 'no_winner',
			'message'    => __( 'Experiment completed without a statistically significant winner. Consider running a new test with different variants.', 'altis' ),
			'confidence' => 'high',
		];
	}

	return [
		'action'     => 'setup',
		'message'    => __( 'Experiment is not started. Configure variants and start the test.', 'altis' ),
		'confidence' => 'low',
	];
}

/**
 * Register accelerate/stop-experiment ability.
 *
 * Ends experiments with various actions: pause, resume, stop, declare_winner.
 *
 * @return void
 */
function register_stop_experiment() : void {
	wp_register_ability( 'accelerate/stop-experiment', [
		'label'       => __( 'Stop Experiment', 'altis' ),
		'description' => __( 'End, pause, resume, or declare a winner for an experiment (A/B test or personalization).', 'altis' ),
		'category'    => 'accelerate-execution',
		'input_schema' => [
			'type'                 => 'object',
			'additionalProperties' => false,
			'properties' => [
				'block_id' => [
					'type'        => 'integer',
					'description' => __( 'Synced Pattern (wp_block) post ID.', 'altis' ),
				],
				'action' => [
					'type'        => 'string',
					'enum'        => [ 'pause', 'resume', 'stop', 'declare_winner' ],
					'description' => __( 'Action to take on the experiment.', 'altis' ),
				],
				'winner_variant_index' => [
					'type'        => 'integer',
					'minimum'     => 0,
					'description' => __( 'Zero-based index of the winning variant. REQUIRED when action is "declare_winner" (enforced at runtime; the request fails with a clear error if omitted); ignored for other actions.', 'altis' ),
				],
			],
			'required' => [ 'block_id', 'action' ],
		],
		'output_schema' => [
			'type'       => 'object',
			'properties' => [
				'success'    => [ 'type' => 'boolean' ],
				'block_id'   => [ 'type' => 'integer' ],
				'action'     => [ 'type' => 'string' ],
				'new_status' => [ 'type' => 'string' ],
				'message'    => [ 'type' => 'string' ],
				'edit_url'   => [ 'type' => 'string' ],
			],
		],
		'execute_callback'    => __NAMESPACE__ . '\\execute_stop_experiment',
		'permission_callback' => 'Altis\\Accelerate\\Abilities\\can_manage_experiments',
		'meta' => [
			'show_in_rest'          => true,
			'mcp' => [ 'public' => true ],
			'destructive'           => true,
			'requires_confirmation' => true,
			'thinking_message'      => __( 'Processing experiment action...', 'altis' ),
		],
	] );
}

/**
 * Execute stop-experiment ability.
 *
 * @param array $input Input parameters.
 * @return array|WP_Error Result or error.
 */
function execute_stop_experiment( array $input ) {
	$block_id = $input['block_id'] ?? 0;
	$action = $input['action'] ?? '';
	$winner_index = $input['winner_variant_index'] ?? null;

	$post = Variants\validate_block_post( $block_id );
	if ( is_wp_error( $post ) ) {
		return $post;
	}

	if ( ! $action ) {
		return new WP_Error( 'missing_action', __( 'action is required.', 'altis' ) );
	}

	// Find the experiment via the Experiment model.
	$experiment = Experiments\Experiment::get_active_for_post( $block_id, 'block' );

	// declare_winner is allowed on a completed experiment so a winner can be
	// applied (or re-applied idempotently) after a test has already ended. All
	// other actions still require an active experiment.
	if ( ! $experiment && $action === 'declare_winner' ) {
		$completed = Experiments\Experiment::query(
			[
				'subject_post_id' => $block_id,
				'test_id'         => 'block',
				'status'          => Experiments\Experiment::STATUS_COMPLETED,
			],
			[
				'per_page' => 1,
				'order_by' => [ 'updated_at' => 'DESC' ],
			]
		)->get_results();
		if ( is_wp_error( $completed ) ) {
			return $completed;
		}
		$experiment = ! empty( $completed ) ? $completed[0] : null;
	}

	if ( ! $experiment ) {
		return new WP_Error( 'not_experiment', __( 'No active experiment found for this block.', 'altis' ) );
	}

	$message = '';
	$new_status = '';

	// The test ID is always 'block' for block-level experiments.
	$test_id = 'block';

	switch ( $action ) {
		case 'pause':
			update_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_paused', 'true' );
			$new_status = Experiments\Experiment::STATUS_PAUSED;
			$message = __( 'Experiment paused successfully.', 'altis' );
			break;

		case 'resume':
			update_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_paused', 'false' );
			$new_status = Experiments\Experiment::STATUS_RUNNING;
			$message = __( 'Experiment resumed successfully.', 'altis' );
			break;

		case 'stop':
			update_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_paused', 'true' );
			update_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_ended', 'true' );
			update_post_meta( $block_id, '_altis_ab_test_' . $test_id . '_end_time', Utils\milliseconds() );
			$new_status = Experiments\Experiment::STATUS_COMPLETED;
			$message = __( 'Experiment stopped successfully.', 'altis' );
			break;

		case 'declare_winner':
			if ( $winner_index === null ) {
				return new WP_Error( 'missing_winner', __( 'winner_variant_index is required for declare_winner action.', 'altis' ) );
			}

			// Apply the winning variant's content to the block and record the
			// winner. Idempotent: safe to call again on an already-harvested
			// (completed) experiment — the content rewrite is skipped once the
			// variant wrappers are gone, but the winner stays recorded.
			$applied = GlobalBlocks\apply_winner( $block_id, (int) $winner_index );
			if ( ! $applied ) {
				return new WP_Error(
					'invalid_winner',
					__( 'winner_variant_index is out of range for this block.', 'altis' )
				);
			}

			// apply_winner() records the selected index while collapsing the block.
			// Store the manual decision after that write so it remains attached to
			// the completed experiment instead of being overwritten by the collapse.
			$results = Experiments\get_ab_test_results_for_post( 'block', $block_id );
			$results['winner'] = (int) $winner_index;
			$results['selection_provenance'] = 'manual';
			$experiment->set_results( $results );
			$experiment->set_status( Experiments\Experiment::STATUS_COMPLETED );
			$experiment->save();

			$new_status = Experiments\Experiment::STATUS_COMPLETED;
			$message = sprintf(
				/* translators: %d: winner variant index */
				__( 'Variant %d declared as winner. Experiment completed.', 'altis' ),
				$winner_index + 1
			);

			// apply_winner() already synced the completed state to the table.
			return [
				'success'    => true,
				'block_id'   => $block_id,
				'action'     => $action,
				'new_status' => $new_status,
				'message'    => $message,
				'edit_url'   => get_edit_post_link( $block_id, 'raw' ),
			];

		default:
			return new WP_Error( 'invalid_action', __( 'Invalid action specified.', 'altis' ) );
	}

	// Sync the updated state to the experiments table.
	Variants\sync_post_experiment( $block_id, $experiment->get_type() );

	return [
		'success'    => true,
		'block_id'   => $block_id,
		'action'     => $action,
		'new_status' => $new_status,
		'message'    => $message,
		'edit_url'   => get_edit_post_link( $block_id, 'raw' ),
	];
}
