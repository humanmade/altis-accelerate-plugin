<?php
/**
 * Tests for audience size estimates when the analytics query fails.
 *
 * @package Altis\Accelerate\Tests
 */

namespace Altis\Accelerate\Tests;

use Altis\Accelerate\Audiences;
use Altis\Accelerate\Utils;
use WP_Error;
use WP_UnitTestCase;

class AudienceEstimateTest extends WP_UnitTestCase {

	protected function audience() : array {
		return [
			'include' => 'any',
			'groups' => [
				[
					'include' => 'any',
					'rules' => [
						[ 'field' => 'attributes.country', 'operator' => '=', 'value' => 'US' ],
					],
				],
			],
		];
	}

	public function set_up() {
		parent::set_up();
		wp_cache_flush();
	}

	public function tear_down() {
		remove_all_filters( 'pre_http_request' );
		parent::tear_down();
	}

	/**
	 * Fail every ClickHouse request and count how many are made.
	 *
	 * @return callable Returns the number of requests so far.
	 */
	protected function fail_requests() : callable {
		$requests = 0;
		add_filter( 'pre_http_request', function () use ( &$requests ) {
			$requests++;
			return new WP_Error( 'http_request_failed', 'ClickHouse is unreachable.' );
		} );

		return function () use ( &$requests ) {
			return $requests;
		};
	}

	public function test_failed_query_returns_an_empty_estimate() : void {
		$this->fail_requests();

		$estimate = Audiences\get_estimate( $this->audience() );

		$this->assertSame( 0, $estimate['count'] );
		$this->assertSame( 0, $estimate['total'] );
	}

	public function test_failed_estimate_is_cached_so_the_query_is_not_repeated() : void {
		$requests = $this->fail_requests();

		Audiences\get_estimate( $this->audience() );
		$after_first = $requests();
		$estimate = Audiences\get_estimate( $this->audience() );

		$this->assertSame( 2, $after_first, 'One failing query for the total and one for the estimate.' );
		$this->assertSame( $after_first, $requests(), 'The second call must be served from the cache.' );
		$this->assertSame( 0, $estimate['count'] );
	}

	public function test_failed_unique_count_is_not_cached() : void {
		$requests = $this->fail_requests();
		$since = Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS );

		$this->assertSame( 0, Audiences\get_unique_endpoint_count( $since ) );
		$this->assertSame( 0, Audiences\get_unique_endpoint_count( $since ) );

		$this->assertSame( 2, $requests(), 'Each call must retry the query.' );
	}

	public function test_recovered_query_does_not_combine_with_a_stale_unique_count() : void {
		$since = Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS );
		$responses = [
			new WP_Error( 'http_request_failed', 'ClickHouse is unreachable.' ),
			$this->clickhouse_response( [ 'uniques' => '50' ] ),
			$this->clickhouse_response( [ 'uniques' => '20', 'histogram' => [] ] ),
		];
		add_filter( 'pre_http_request', function () use ( &$responses ) {
			return array_shift( $responses );
		} );

		// The total fails, then ClickHouse recovers for the estimate.
		$this->assertSame( 0, Audiences\get_unique_endpoint_count( $since ) );
		$estimate = Audiences\get_estimate( $this->audience() );

		$this->assertSame( 20, $estimate['count'] );
		$this->assertSame( 50, $estimate['total'] );
	}

	/**
	 * Build a ClickHouse HTTP response containing one JSONEachRow row.
	 */
	protected function clickhouse_response( array $row ) : array {
		return [
			'headers'  => [],
			'body'     => wp_json_encode( $row ),
			'response' => [ 'code' => 200, 'message' => 'OK' ],
			'cookies'  => [],
			'filename' => null,
		];
	}

	public function test_forcing_an_update_retries_after_a_failure() : void {
		$requests = $this->fail_requests();
		$since = Utils\date_in_milliseconds( '-1 week', DAY_IN_SECONDS );

		Audiences\get_unique_endpoint_count( $since );
		Audiences\get_unique_endpoint_count( $since, true );

		$this->assertSame( 2, $requests() );
	}
}
