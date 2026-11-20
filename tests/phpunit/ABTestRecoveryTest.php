<?php
/**
 * Recoverable A/B-test creation tests.
 *
 * @package altis-accelerate
 */

namespace Altis\Accelerate;

use Altis\Accelerate\Abilities\Execution;
use Altis\Accelerate\Abilities\Recovery;
use Altis\Accelerate\Abilities\Variants;
use Altis\Accelerate\Experiments;
use Altis\Accelerate\Experiments\Experiment;
use Altis\Accelerate\GlobalBlocks;
use WP_UnitTestCase;

require_once dirname( __DIR__, 2 ) . '/inc/abilities/helpers.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/namespace.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/variants.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/ab-test-recovery.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/execution.php';

class ABTestRecoveryTest extends WP_UnitTestCase {

	/** @var int */
	private $admin_id;

	/** @var bool */
	private $registered_audience = false;

	/** @var bool */
	private $added_audience_capabilities = false;

	public function set_up() : void {
		parent::set_up();
		Experiment::ensure_table();
		if ( ! post_type_exists( Audiences\POST_TYPE ) ) {
			Audiences\register_post_type();
			$this->registered_audience = true;
		}
		if ( ! has_filter( 'user_has_cap', 'Altis\\Accelerate\\Audiences\\maybe_grant_caps' ) ) {
			add_filter( 'user_has_cap', 'Altis\\Accelerate\\Audiences\\maybe_grant_caps', 1 );
			$this->added_audience_capabilities = true;
		}
		$this->admin_id = self::factory()->user->create( [ 'role' => 'administrator' ] );
		wp_set_current_user( $this->admin_id );
		Experiments\flush_experiment_resolver_cache();
	}

	public function tear_down() : void {
		global $wpdb;
		$table = $wpdb->prefix . 'accelerate_experiments';
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery
		$wpdb->query( "DELETE FROM `{$table}`" );
		Experiments\flush_experiment_resolver_cache();
		wp_set_current_user( 0 );
		if ( $this->added_audience_capabilities ) {
			remove_filter( 'user_has_cap', 'Altis\\Accelerate\\Audiences\\maybe_grant_caps', 1 );
		}
		if ( $this->registered_audience ) {
			unregister_post_type( Audiences\POST_TYPE );
		}
		parent::tear_down();
	}

	private function make_block( string $content = '<!-- wp:paragraph --><p>Original</p><!-- /wp:paragraph -->' ) : int {
		return self::factory()->post->create( [
			'post_type'    => 'wp_block',
			'post_author'  => $this->admin_id,
			'post_title'   => 'Recoverable block',
			'post_content' => $content,
		] );
	}

	private function input( int $block_id, string $request_id = 'recovery-test-1' ) : array {
		$content = (string) get_post_field( 'post_content', $block_id );
		return [
			'block_id'              => $block_id,
			'expected_content_hash' => Recovery\content_hash( $content ),
			'request_id'            => $request_id,
			'variants'              => [
				[ 'title' => 'Control', 'content' => '<!-- wp:paragraph --><p>Control</p><!-- /wp:paragraph -->' ],
				[ 'title' => 'Challenger', 'content' => '<!-- wp:paragraph --><p>Challenger</p><!-- /wp:paragraph -->' ],
			],
		];
	}

	private function count_rows( int $block_id ) : int {
		$rows = Experiment::query(
			[ 'subject_post_id' => $block_id, 'test_id' => 'block' ],
			[ 'per_page' => 100 ]
		)->get_results();
		return is_wp_error( $rows ) ? 0 : count( $rows );
	}

	public function test_empty_variant_is_rejected_without_mutation() : void {
		$block_id = $this->make_block();
		$original = (string) get_post_field( 'post_content', $block_id );
		$input = $this->input( $block_id );
		$input['variants'][1]['content'] = '  ';

		$result = Execution\execute_create_ab_test( $input );

		$this->assertWPError( $result );
		$this->assertSame( 'invalid_variant', $result->get_error_code() );
		$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
		$this->assertSame( 0, $this->count_rows( $block_id ) );
	}

	public function test_object_permission_is_checked_before_creation() : void {
		$block_id = $this->make_block();
		$author_id = self::factory()->user->create( [ 'role' => 'author' ] );
		wp_set_current_user( $author_id );

		$result = Execution\execute_create_ab_test( $this->input( $block_id ) );

		$this->assertWPError( $result );
		$this->assertSame( 'forbidden_block', $result->get_error_code() );
		$this->assertSame( 0, $this->count_rows( $block_id ) );
	}

	public function test_stale_original_hash_is_rejected_before_receipt_or_write() : void {
		$block_id = $this->make_block();
		$input = $this->input( $block_id );
		$input['expected_content_hash'] = str_repeat( 'a', 64 );

		$result = Execution\execute_create_ab_test( $input );

		$this->assertWPError( $result );
		$this->assertSame( 'stale_block_state', $result->get_error_code() );
		$this->assertSame( 0, $this->count_rows( $block_id ) );
		$this->assertEmpty( get_post_meta( $block_id, Recovery\receipt_meta_key( $block_id, $input['request_id'] ), false ) );
	}

	public function test_personalization_and_active_experiment_states_are_rejected_before_write() : void {
		$personalized_block = $this->make_block();
		update_post_meta( $personalized_block, '_xb_type', 'personalization' );
		update_post_meta( $personalized_block, '_xb_personalization', true );

		$personalization_result = Execution\execute_create_ab_test( $this->input( $personalized_block, 'personalization-state' ) );
		$this->assertWPError( $personalization_result );
		$this->assertSame( 'unsupported_block_state', $personalization_result->get_error_code() );

		$active_block = $this->make_block();
		$active_input = $this->input( $active_block, 'first-active-test' );
		unset( $active_input['expected_content_hash'], $active_input['request_id'] );
		$this->assertNotWPError( Execution\execute_create_ab_test( $active_input ) );

		$active_result = Execution\execute_create_ab_test( $this->input( $active_block, 'active-state' ) );
		$this->assertWPError( $active_result );
		$this->assertSame( 'unsupported_block_state', $active_result->get_error_code() );
	}

	public function test_duplicate_request_reconciles_timeout_after_write_without_new_row() : void {
		$block_id = $this->make_block();
		$input = $this->input( $block_id, 'timeout-after-write' );

		$first = Execution\execute_create_ab_test( $input );
		$second = Execution\execute_create_ab_test( $input );

		$this->assertNotWPError( $first );
		$this->assertNotWPError( $second );
		$this->assertSame( $first['experiment_id'], $second['experiment_id'] );
		$this->assertSame( 1, $this->count_rows( $block_id ) );
		$this->assertSame( $first['current_content_hash'], $second['current_content_hash'] );
	}

	public function test_first_variant_is_the_fallback() : void {
		$block_id = $this->make_block();

		$created = Execution\execute_create_ab_test( $this->input( $block_id, 'first-variant-fallback' ) );
		$this->assertNotWPError( $created );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertCount( 2, $variant_blocks );
		$this->assertTrue( $variant_blocks[0]['attrs']['fallback'] );
		$this->assertArrayNotHasKey( 'fallback', $variant_blocks[1]['attrs'] );
	}

	public function test_removing_the_first_variant_flags_the_next_one_as_fallback() : void {
		$block_id = $this->make_block();
		$this->assertNotWPError( Execution\execute_create_ab_test( $this->input( $block_id, 'remove-first-variant' ) ) );

		$result = Execution\execute_remove_variant( [ 'block_id' => $block_id, 'variant_index' => 0 ] );
		$this->assertNotWPError( $result );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertCount( 1, $variant_blocks );
		$this->assertSame( 'Challenger', $variant_blocks[0]['attrs']['title'] );
		$this->assertTrue( $variant_blocks[0]['attrs']['fallback'] );
	}

	public function test_removing_a_fallback_with_only_audience_variants_left_is_rejected() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block();
		$this->assertNotWPError( Execution\execute_create_personalization_rule( [
			'block_id'             => $block_id,
			'audience_id'          => $audience_id,
			'personalized_content' => '<!-- wp:paragraph --><p>Personalized</p><!-- /wp:paragraph -->',
		] ) );
		$original = (string) get_post_field( 'post_content', $block_id );

		$result = Execution\execute_remove_variant( [ 'block_id' => $block_id, 'variant_index' => 0 ] );

		$this->assertWPError( $result );
		$this->assertSame( 'cannot_remove_fallback', $result->get_error_code() );
		$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
	}

	public function test_adding_a_variant_to_a_block_without_variants_is_rejected() : void {
		$block_id = $this->make_block();
		$original = (string) get_post_field( 'post_content', $block_id );

		$result = Execution\execute_add_variant( [
			'block_id' => $block_id,
			'content'  => '<!-- wp:paragraph --><p>First</p><!-- /wp:paragraph -->',
		] );

		$this->assertWPError( $result );
		$this->assertSame( 'no_variants', $result->get_error_code() );
		$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
	}

	private function make_unflagged_set( bool $audience_first ) : int {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$plain = [
			'<!-- wp:altis/variant {"title":"Plain"} -->',
			'<!-- wp:paragraph --><p>Plain</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		];
		$targeted = [
			'<!-- wp:altis/variant {"title":"Targeted","audience":' . $audience_id . '} -->',
			'<!-- wp:paragraph --><p>Targeted</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		];
		return $this->make_block( implode( "\n", $audience_first ? array_merge( $targeted, $plain ) : array_merge( $plain, $targeted ) ) );
	}

	public function test_removing_an_implicit_fallback_with_only_audience_variants_left_is_rejected() : void {
		foreach ( [ false => 0, true => 1 ] as $audience_first => $index ) {
			$block_id = $this->make_unflagged_set( (bool) $audience_first );
			$original = (string) get_post_field( 'post_content', $block_id );

			$result = Execution\execute_remove_variant( [ 'block_id' => $block_id, 'variant_index' => $index ] );

			$this->assertWPError( $result );
			$this->assertSame( 'cannot_remove_fallback', $result->get_error_code() );
			$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
		}
	}

	public function test_setting_an_audience_on_the_flagged_fallback_is_rejected() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block();
		$this->assertNotWPError( Execution\execute_create_ab_test( $this->input( $block_id, 'fallback-audience' ) ) );
		$original = (string) get_post_field( 'post_content', $block_id );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 0,
			'audience_id'   => $audience_id,
		] );

		$this->assertWPError( $result );
		$this->assertSame( 'fallback_audience', $result->get_error_code() );
		$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
	}

	public function test_setting_an_audience_on_the_implicit_fallback_is_rejected() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_unflagged_set( false );
		$original = (string) get_post_field( 'post_content', $block_id );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 0,
			'audience_id'   => $audience_id,
		] );

		$this->assertWPError( $result );
		$this->assertSame( 'fallback_audience', $result->get_error_code() );
		$this->assertSame( $original, get_post_field( 'post_content', $block_id ) );
	}

	public function test_setting_an_audience_on_a_non_fallback_variant_works() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block();
		$this->assertNotWPError( Execution\execute_create_ab_test( $this->input( $block_id, 'non-fallback-audience' ) ) );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 1,
			'audience_id'   => $audience_id,
		] );
		$this->assertNotWPError( $result );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertSame( $audience_id, $variant_blocks[1]['attrs']['audience'] );
		$this->assertTrue( $variant_blocks[0]['attrs']['fallback'] );
	}

	public function test_get_variants_reports_the_stored_fallback_state() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block( implode( "\n", [
			'<!-- wp:altis/variant {"title":"Targeted","audience":' . $audience_id . ',"fallback":true} -->',
			'<!-- wp:paragraph --><p>Targeted</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
			'<!-- wp:altis/variant {"title":"Plain"} -->',
			'<!-- wp:paragraph --><p>Plain</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		] ) );

		$result = Execution\execute_get_variants( [ 'block_id' => $block_id ] );

		$this->assertNotWPError( $result );
		$this->assertFalse( $result['variants'][0]['fallback'] );
		$this->assertFalse( $result['variants'][1]['fallback'] );
		$this->assertFalse( $result['has_fallback'] );
	}

	public function test_editing_a_targeted_flagged_fallback_promotes_the_untargeted_variant() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block( implode( "\n", [
			'<!-- wp:altis/variant {"title":"Targeted","audience":' . $audience_id . ',"fallback":true} -->',
			'<!-- wp:paragraph --><p>Targeted</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
			'<!-- wp:altis/variant {"title":"Plain"} -->',
			'<!-- wp:paragraph --><p>Plain</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		] ) );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 0,
			'content'       => '<!-- wp:paragraph --><p>Edited</p><!-- /wp:paragraph -->',
		] );
		$this->assertNotWPError( $result );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertSame( $audience_id, $variant_blocks[0]['attrs']['audience'] );
		$this->assertArrayNotHasKey( 'fallback', $variant_blocks[0]['attrs'] );
		$this->assertTrue( $variant_blocks[1]['attrs']['fallback'] );

		$fallback = GlobalBlocks\get_fallback_variant( parse_blocks( get_post_field( 'post_content', $block_id ) ) );
		$this->assertSame( 'Plain', $fallback['attrs']['title'] );
	}

	public function test_an_all_targeted_set_can_be_repaired_by_removing_an_audience() : void {
		$audience_id = self::factory()->post->create( [ 'post_type' => 'audience' ] );
		$block_id = $this->make_block( implode( "\n", [
			'<!-- wp:altis/variant {"title":"One","audience":' . $audience_id . ',"fallback":true} -->',
			'<!-- wp:paragraph --><p>One</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
			'<!-- wp:altis/variant {"title":"Two","audience":' . $audience_id . '} -->',
			'<!-- wp:paragraph --><p>Two</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		] ) );

		$before = Execution\execute_get_variants( [ 'block_id' => $block_id ] );
		$this->assertNotWPError( $before );
		$this->assertFalse( $before['has_fallback'] );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 1,
			'audience_id'   => 0,
		] );
		$this->assertNotWPError( $result );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertArrayNotHasKey( 'audience', $variant_blocks[1]['attrs'] );
		$this->assertTrue( $variant_blocks[1]['attrs']['fallback'] );
		$this->assertArrayNotHasKey( 'fallback', $variant_blocks[0]['attrs'] );

		$after = Execution\execute_get_variants( [ 'block_id' => $block_id ] );
		$this->assertNotWPError( $after );
		$this->assertTrue( $after['has_fallback'] );
	}

	public function test_saving_an_older_test_without_a_fallback_flags_the_first_variant() : void {
		$block_id = $this->make_block( implode( "\n", [
			'<!-- wp:altis/variant {"title":"Control"} -->',
			'<!-- wp:paragraph --><p>Control</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
			'<!-- wp:altis/variant {"title":"Challenger"} -->',
			'<!-- wp:paragraph --><p>Challenger</p><!-- /wp:paragraph -->',
			'<!-- /wp:altis/variant -->',
		] ) );

		$result = Execution\execute_update_variant( [
			'block_id'      => $block_id,
			'variant_index' => 1,
			'title'         => 'Renamed',
		] );
		$this->assertNotWPError( $result );

		$variant_blocks = Variants\get_variant_blocks( $block_id );
		$this->assertTrue( $variant_blocks[0]['attrs']['fallback'] );
		$this->assertArrayNotHasKey( 'fallback', $variant_blocks[1]['attrs'] );
		$this->assertSame( 'Renamed', $variant_blocks[1]['attrs']['title'] );
	}

	public function test_restore_rejects_a_concurrent_content_edit() : void {
		$block_id = $this->make_block();
		$created = Execution\execute_create_ab_test( $this->input( $block_id, 'concurrent-edit' ) );
		$this->assertNotWPError( $created );

		wp_update_post( [
			'ID'           => $block_id,
			'post_content' => wp_slash( '<!-- wp:paragraph --><p>New editor content</p><!-- /wp:paragraph -->' ),
		] );

		$result = Execution\execute_restore_ab_test( [
			'block_id'              => $block_id,
			'request_id'            => 'concurrent-edit',
			'expected_current_hash' => $created['current_content_hash'],
		] );

		$this->assertWPError( $result );
		$this->assertSame( 'stale_block_state', $result->get_error_code() );
		$this->assertStringContainsString( 'New editor content', (string) get_post_field( 'post_content', $block_id ) );
		$this->assertSame( 1, $this->count_rows( $block_id ) );
	}

	public function test_restore_reinstates_content_and_tracked_meta_without_ghost_history() : void {
		$block_id = $this->make_block();
		$original_content = (string) get_post_field( 'post_content', $block_id );
		update_post_meta( $block_id, '_xb_type', 'standard' );
		update_post_meta( $block_id, '_xb_goal', 'original-goal' );
		update_post_meta( $block_id, '_altis_ab_test_block_ended', 'true' );
		update_post_meta( $block_id, '_altis_ab_test_block_results', [ 'winner' => 0 ] );
		add_post_meta( $block_id, '_xb_hypothesis', 'first original note' );
		add_post_meta( $block_id, '_xb_hypothesis', 'second original note' );

		$historical = new Experiment();
		$historical->set_subject_post_id( $block_id );
		$historical->set_test_id( 'block' );
		$historical->set_type( Experiment::TYPE_ABTEST );
		$historical->set_status( Experiment::STATUS_COMPLETED );
		$historical->save();
		$this->assertSame( 1, $this->count_rows( $block_id ) );

		$created = Execution\execute_create_ab_test( $this->input( $block_id, 'complete-restore' ) );
		$this->assertNotWPError( $created );
		$this->assertSame( 2, $this->count_rows( $block_id ) );

		$restored = Execution\execute_restore_ab_test( [
			'block_id'              => $block_id,
			'request_id'            => 'complete-restore',
			'expected_current_hash' => $created['current_content_hash'],
		] );
		$this->assertNotWPError( $restored );
		$this->assertTrue( $restored['restored'] );
		$this->assertSame( $original_content, get_post_field( 'post_content', $block_id ) );
		$this->assertSame( 'standard', get_post_meta( $block_id, '_xb_type', true ) );
		$this->assertSame( 'original-goal', get_post_meta( $block_id, '_xb_goal', true ) );
		$this->assertSame( 'true', get_post_meta( $block_id, '_altis_ab_test_block_ended', true ) );
		$this->assertSame( [ 'winner' => 0 ], get_post_meta( $block_id, '_altis_ab_test_block_results', true ) );
		$this->assertSame( [ 'first original note', 'second original note' ], get_post_meta( $block_id, '_xb_hypothesis', false ) );
		$this->assertSame( 1, $this->count_rows( $block_id ), 'The recovery must delete only the newly created experiment row.' );

		$again = Execution\execute_restore_ab_test( [
			'block_id'              => $block_id,
			'request_id'            => 'complete-restore',
			'expected_current_hash' => $created['current_content_hash'],
		] );
		$this->assertNotWPError( $again );
		$this->assertSame( $restored, $again );
	}
}
