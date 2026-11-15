<?php
/**
 * Tests for the variants field of the blocks REST posts controller.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Blocks;
use Altis\Accelerate\Blocks\REST_API\Posts_Controller;
use WP_UnitTestCase;

class BlockVariantsFieldTest extends WP_UnitTestCase {

	protected function create_block( string $content, string $subtype = '' ) : int {
		$post_id = self::factory()->post->create( [
			'post_type' => Blocks\POST_TYPE,
			'post_content' => $content,
		] );

		if ( $subtype ) {
			update_post_meta( $post_id, '_xb_type', $subtype );
		}

		return $post_id;
	}

	public function test_standard_block_variants_are_lettered() : void {
		$post_id = $this->create_block(
			'<!-- wp:altis/variant {"title":"Hero"} /--><!-- wp:altis/variant /-->'
		);

		$variants = ( new Posts_Controller( Blocks\POST_TYPE ) )->get_variants( [ 'id' => $post_id ] );

		$this->assertSame( 'Hero', $variants[0]['title'] );
		$this->assertSame( 'Variant B', $variants[1]['title'] );
	}

	public function test_personalization_block_puts_the_fallback_first() : void {
		$audience_id = self::factory()->post->create( [ 'post_title' => 'Returning visitors' ] );
		$post_id = $this->create_block(
			sprintf(
				'<!-- wp:altis/variant {"audience":%d} /--><!-- wp:altis/variant /-->',
				$audience_id
			),
			'personalization'
		);

		$variants = ( new Posts_Controller( Blocks\POST_TYPE ) )->get_variants( [ 'id' => $post_id ] );

		$this->assertSame( 0, $variants[0]['id'] );
		$this->assertSame( 'Fallback', $variants[0]['title'] );
		$this->assertSame( $audience_id, $variants[1]['id'] );
		$this->assertSame( 'Returning visitors', $variants[1]['title'] );
	}
}
