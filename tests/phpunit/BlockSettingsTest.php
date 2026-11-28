<?php
/**
 * Tests for reading block.json settings.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Blocks;
use WP_UnitTestCase;

class BlockSettingsTest extends WP_UnitTestCase {

	public function test_missing_block_json_logs_a_warning_naming_the_block_and_returns_null() : void {
		$warnings = [];
		set_error_handler(
			function ( int $errno, string $errstr ) use ( &$warnings ) : bool {
				$warnings[] = $errstr;
				return true;
			},
			E_USER_WARNING
		);

		$settings = Blocks\get_block_settings( 'no-such-block' );

		restore_error_handler();

		$this->assertNull( $settings );
		$this->assertSame( [ 'Error reading no-such-block/block.json: file does not exist.' ], $warnings );
	}
}
