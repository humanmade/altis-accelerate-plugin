<?php
/**
 * Tests that abilities return the error when an experiment lookup fails.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Abilities\Discovery;
use Altis\Accelerate\Abilities\Execution;
use WP_Error;
use WP_UnitTestCase;

require_once dirname( __DIR__, 2 ) . '/inc/abilities/helpers.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/namespace.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/discovery.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/engagement.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/variants.php';
require_once dirname( __DIR__, 2 ) . '/inc/abilities/execution.php';

class AbilitiesExperimentQueryErrorTest extends WP_UnitTestCase {

	/**
	 * @var callable|null
	 */
	protected $breaker;

	/**
	 * @var bool
	 */
	protected $suppress = false;

	public function set_up() {
		parent::set_up();
		wp_set_current_user( self::factory()->user->create( [ 'role' => 'administrator' ] ) );
	}

	/**
	 * Make every experiments table query fail until tear down.
	 */
	protected function break_experiment_queries() : void {
		global $wpdb;

		$table = $wpdb->prefix . 'accelerate_experiments';
		$breaker = function ( $sql ) use ( $table ) {
			if ( strpos( $sql, $table ) !== false ) {
				return 'SELECT * FROM `nonexistent_table_for_error_test`';
			}
			return $sql;
		};
		add_filter( 'query', $breaker );
		$this->breaker = $breaker;
		$this->suppress = $wpdb->suppress_errors( true );
	}

	public function tear_down() {
		global $wpdb;

		if ( $this->breaker ) {
			remove_filter( 'query', $this->breaker );
			$wpdb->suppress_errors( $this->suppress );
		}

		wp_set_current_user( 0 );
		parent::tear_down();
	}

	/**
	 * Assert the result is the database error, not an earlier unrelated one.
	 *
	 * @param mixed $result Ability result.
	 */
	protected function assertQueryError( $result ) : void {
		$this->assertInstanceOf( WP_Error::class, $result );
		$this->assertSame( 'foundry.database.query.could_not_execute', $result->get_error_code() );
	}

	protected function create_block() : int {
		return self::factory()->post->create( [
			'post_type' => 'wp_block',
			'post_author' => get_current_user_id(),
			'post_content' => '<!-- wp:altis/variant /--><!-- wp:altis/variant /-->',
		] );
	}

	public function test_get_variants_returns_the_query_error() : void {
		$block_id = $this->create_block();
		$this->break_experiment_queries();

		$result = Execution\execute_get_variants( [ 'block_id' => $block_id ] );

		$this->assertQueryError( $result );
	}

	public function test_get_experiment_results_by_id_returns_the_query_error() : void {
		$this->break_experiment_queries();

		$result = Execution\execute_get_experiment_results( [ 'experiment_id' => 1 ] );

		$this->assertQueryError( $result );
	}

	public function test_get_experiment_results_by_block_returns_the_query_error() : void {
		$block_id = $this->create_block();
		$this->break_experiment_queries();

		$result = Execution\execute_get_experiment_results( [ 'block_id' => $block_id ] );

		$this->assertQueryError( $result );
	}

	public function test_declare_winner_returns_the_query_error() : void {
		$block_id = $this->create_block();
		$this->break_experiment_queries();

		$result = Execution\execute_stop_experiment( [
			'block_id' => $block_id,
			'action' => 'declare_winner',
			'winner_variant_index' => 0,
		] );

		$this->assertQueryError( $result );
	}

	public function test_post_performance_returns_the_query_error() : void {
		$block_id = $this->create_block();
		$this->break_experiment_queries();

		$result = Discovery\execute_get_post_performance( [ 'post_id' => $block_id ] );

		$this->assertQueryError( $result );
	}
}
