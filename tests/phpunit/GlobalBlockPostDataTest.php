<?php
/**
 * Tests for the wp_insert_post_data filter that slugs global block posts.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\GlobalBlocks;
use WP_UnitTestCase;

class GlobalBlockPostDataTest extends WP_UnitTestCase {

	protected function post_data() : array {
		return [
			'post_type' => GlobalBlocks\BLOCK_POST_TYPE,
			'post_title' => 'Hero Banner',
			'post_status' => 'publish',
			'post_parent' => 0,
		];
	}

	public function test_post_name_is_derived_from_the_title() : void {
		$data = GlobalBlocks\insert_reusable_block_post_data( $this->post_data(), [ 'ID' => 0 ] );

		$this->assertSame( 'hero-banner', $data['post_name'] );
	}

	public function test_missing_post_id_is_treated_as_a_new_post() : void {
		$data = GlobalBlocks\insert_reusable_block_post_data( $this->post_data(), [] );

		$this->assertSame( 'hero-banner', $data['post_name'] );
	}

	public function test_other_post_types_are_left_alone() : void {
		$data = $this->post_data();
		$data['post_type'] = 'post';

		$this->assertSame( $data, GlobalBlocks\insert_reusable_block_post_data( $data, [] ) );
	}
}
