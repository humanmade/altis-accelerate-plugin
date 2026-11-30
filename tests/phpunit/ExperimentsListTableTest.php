<?php
/**
 * Tests for the experiments admin list table.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Experiments\Experiments_List_Table;
use WP_UnitTestCase;

class ExperimentsListTableTest extends WP_UnitTestCase {

	public function test_failed_query_shows_no_items() : void {
		global $wpdb;

		require_once ABSPATH . 'wp-admin/includes/class-wp-list-table.php';
		set_current_screen( 'accelerate_page_experiments' );

		$table = new Experiments_List_Table();

		$table_name = $wpdb->prefix . 'accelerate_experiments';
		$breaker = function ( $sql ) use ( $table_name ) {
			if ( strpos( $sql, $table_name ) !== false ) {
				return 'SELECT * FROM `nonexistent_table_for_error_test`';
			}
			return $sql;
		};
		add_filter( 'query', $breaker );
		$suppress = $wpdb->suppress_errors( true );

		$table->prepare_items();

		$wpdb->suppress_errors( $suppress );
		remove_filter( 'query', $breaker );

		$this->assertFalse( $table->has_items() );
		$this->assertSame( 0, $table->get_pagination_arg( 'total_items' ) );
	}
}
