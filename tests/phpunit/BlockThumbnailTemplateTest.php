<?php
/**
 * Tests for the block thumbnail preview template.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Dashboard;
use Exception;
use WP_UnitTestCase;

class BlockThumbnailTemplateTest extends WP_UnitTestCase {

	/**
	 * Run the template override and return the markup printed before the footer.
	 *
	 * The template ends with exit, so an exception thrown from the get_footer
	 * action stops it just before that point.
	 */
	protected function render_template() : string {
		$stop = function () {
			throw new Exception( 'stop before exit' );
		};
		add_action( 'get_footer', $stop );

		ob_start();
		try {
			Dashboard\block_thumbnail_template_override();
		} catch ( Exception $e ) {
			// Expected: raised by the get_footer callback.
		}
		$output = (string) ob_get_clean();

		remove_action( 'get_footer', $stop );

		return $output;
	}

	public function test_missing_dimensions_fall_back_to_the_default_thumbnail_size() : void {
		$GLOBALS['content_width'] = 650;
		$block_id = self::factory()->post->create( [ 'post_type' => 'wp_block' ] );
		$this->go_to( get_permalink( $block_id ) );

		$output = $this->render_template();

		// 650 / ( 210 / 94 ) rounds to 291.
		$this->assertStringContainsString( 'min-height: 291px', $output );
	}
}
