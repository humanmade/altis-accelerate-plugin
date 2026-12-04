const { execFileSync } = require( 'child_process' );
const fs = require( 'fs' );
const path = require( 'path' );

/**
 * Name of the WordPress container started by `composer start`.
 */
const WORDPRESS_CONTAINER = 'accelerate-wordpress-1';

/**
 * Name of the ClickHouse container started by `composer start`.
 */
const CLICKHOUSE_CONTAINER = 'accelerate-clickhouse-1';

const MU_PLUGIN_DIR = '/var/www/html/wp-content/mu-plugins';
const MU_PLUGIN_FILE = `${ MU_PLUGIN_DIR }/e2e-consent-controls.php`;
const FIXTURE_FILE = path.resolve( __dirname, '../support/consent-controls.php' );

/**
 * Run a command inside the WordPress container.
 *
 * @param {string[]} command Command and arguments.
 * @param {string} [input] Text to pass on standard input.
 */
const runInContainer = ( command, input ) => {
	execFileSync( 'docker', [ 'exec', '-i', WORDPRESS_CONTAINER, ...command ], {
		input,
		stdio: [ 'pipe', 'pipe', 'pipe' ],
	} );
};

/**
 * Install the test mu-plugin that lets visitors pick the consent configuration
 * with the `e2e_consent_mode` cookie. Without the cookie it does nothing.
 */
const installConsentControls = () => {
	runInContainer( [ 'mkdir', '-p', MU_PLUGIN_DIR ] );
	runInContainer( [ 'sh', '-c', `cat > ${ MU_PLUGIN_FILE }` ], fs.readFileSync( FIXTURE_FILE ) );
};

/**
 * Remove the test mu-plugin.
 */
const removeConsentControls = () => {
	runInContainer( [ 'rm', '-f', MU_PLUGIN_FILE ] );
};

module.exports = {
	WORDPRESS_CONTAINER,
	CLICKHOUSE_CONTAINER,
	installConsentControls,
	removeConsentControls,
};
