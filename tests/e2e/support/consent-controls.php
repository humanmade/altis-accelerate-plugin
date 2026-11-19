<?php
/**
 * Plugin Name: E2E consent controls
 * Description: Test-only mu-plugin. Lets E2E visitors choose the analytics consent configuration with the e2e_consent_mode cookie.
 *
 * @package altis-accelerate
 */

// phpcs:disable WordPressVIPMinimum.Variables.RestrictedVariables.cache_constraints___COOKIE -- Test-only fixture, the site is never cached.

if ( wp_get_environment_type() !== 'local' || ! isset( $_COOKIE['e2e_consent_mode'] ) ) {
	return;
}

$e2e_consent_mode = sanitize_key( wp_unslash( $_COOKIE['e2e_consent_mode'] ) );

// "enabled" turns the consent API support on and keeps the default always allowed categories.
// "required" also removes the statistics-anonymous category so analytics wait for consent.
if ( $e2e_consent_mode === 'enabled' || $e2e_consent_mode === 'required' ) {
	add_filter( 'altis.analytics.consent_enabled', '__return_true' );
}

if ( $e2e_consent_mode === 'required' ) {
	add_filter( 'altis.consent.always_allow_categories', function () : array {
		return [ 'functional' ];
	} );
}
