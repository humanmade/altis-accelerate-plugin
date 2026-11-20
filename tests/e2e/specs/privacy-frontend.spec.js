const { test, expect } = require( '@wordpress/e2e-test-utils-playwright' );

const {
	deleteItems,
	newVisitor,
	paragraph,
	settleTracker,
} = require( '../utils' );

const runId = Date.now().toString( 36 );
const user = {
	username: `e2e-privacy-${ runId }`,
	email: `e2e-privacy-${ runId }@example.test`,
	name: `E2E Privacy Reader ${ runId }`,
	password: `Pw-${ runId }-${ Math.random().toString( 36 ).slice( 2 ) }`,
};

/**
 * Every string value in a nested object, with its path.
 *
 * @param {*} value Value to walk.
 * @param {string} [path] Path to the value.
 * @return {Array<{path: string, value: string}>} Strings found.
 */
const stringsIn = ( value, path = '' ) => {
	if ( typeof value === 'string' ) {
		return [ {
			path,
			value,
		} ];
	}
	if ( value && typeof value === 'object' ) {
		return Object.entries( value ).flatMap( ( [ key, child ] ) => stringsIn( child, `${ path }.${ key }` ) );
	}
	return [];
};

const queryEmail = 'a@example.test';

/**
 * Strings in a value that contain an email address, as written or URL-decoded.
 *
 * @param {*} value Value to walk, such as a tracker payload.
 * @param {string} email Email address to look for.
 * @return {Array<{path: string, value: string}>} Strings that contain the address.
 */
const findEmailLeaks = ( value, email ) => {
	const needle = email.toLowerCase();
	const encodedNeedle = encodeURIComponent( email ).toLowerCase();
	const decode = text => {
		try {
			return decodeURIComponent( text );
		} catch ( error ) {
			return text;
		}
	};
	return stringsIn( value ).filter( ( { value: text } ) => (
		[ text, decode( text ) ].some( candidate => candidate.toLowerCase().includes( needle ) )
		|| text.toLowerCase().includes( encodedNeedle )
	) );
};

test.describe( 'Email leak check', () => {
	test( 'finds an email address in a URL-encoded query string', () => {
		expect( findEmailLeaks( { queryString: '?email=a%40example.test' }, queryEmail ) ).toEqual( [ {
			path: '.queryString',
			value: '?email=a%40example.test',
		} ] );
	} );

	test( 'finds an encoded email address next to a stray percent sign', () => {
		expect( findEmailLeaks( { queryString: '?utm_campaign=100%&email=a%40example.test' }, queryEmail ) ).toHaveLength( 1 );
	} );

	test( 'finds an email address written as it is', () => {
		expect( findEmailLeaks( { url: 'https://example.test/?email=a@example.test' }, queryEmail ) ).toHaveLength( 1 );
	} );

	test( 'ignores a payload without the email address and malformed encoding', () => {
		expect( findEmailLeaks( {
			queryString: '?utm_campaign=100%',
			attributes: [ 'a', 'example.test' ],
		}, queryEmail ) ).toEqual( [] );
	} );
} );

test.describe( 'Visitor data sent to the tracker', () => {
	let pageId;
	let pageLink;
	let userId;

	test.beforeAll( async ( { requestUtils } ) => {
		const page = await requestUtils.rest( {
			path: '/wp/v2/pages',
			method: 'POST',
			data: {
				title: `E2E privacy page ${ runId }`,
				status: 'publish',
				content: paragraph( `Privacy page body ${ runId }` ),
			},
		} );
		pageId = page.id;
		pageLink = page.link;
		userId = ( await requestUtils.rest( {
			path: '/wp/v2/users',
			method: 'POST',
			data: {
				username: user.username,
				email: user.email,
				name: user.name,
				password: user.password,
				roles: [ 'editor' ],
			},
		} ) ).id;
	} );

	test.afterAll( async ( { requestUtils } ) => {
		const results = await Promise.allSettled( [
			deleteItems( requestUtils, [ [ '/wp/v2/pages', pageId ] ] ),
			userId && requestUtils.rest( {
				path: `/wp/v2/users/${ userId }`,
				method: 'DELETE',
				params: {
					force: true,
					reassign: 1,
				},
			} ),
		] );
		const failures = results.filter( result => result.status === 'rejected' ).map( result => result.reason?.message ?? String( result.reason ) );
		if ( failures.length ) {
			throw new Error( `Could not delete test fixtures:\n${ failures.join( '\n' ) }` );
		}
	} );

	/**
	 * Visit the page, optionally logged in as the test user, and wait for the
	 * page view to reach the tracker.
	 *
	 * @param {import('@playwright/test').Browser} browser Browser.
	 * @param {string} baseURL Site URL.
	 * @param {Object} [options] Visit options.
	 * @param {boolean} [options.loggedIn] Log in as the test user first.
	 * @param {Object<string, string>} [options.cookies] Cookies to start with.
	 * @param {Object<string, string>} [options.query] Query arguments to add to the page URL.
	 * @return {Promise<Object>} Visitor context, page, captured events and request bodies.
	 */
	const visit = async ( browser, baseURL, { loggedIn = false, cookies = {}, query = {} } = {} ) => {
		const visitor = await newVisitor( browser, baseURL, { cookies } );
		const { page } = visitor;

		if ( loggedIn ) {
			// Post the login form directly. The login page's own scripts can
			// rebuild the password field after it is filled in.
			await visitor.context.addCookies( [ {
				name: 'wordpress_test_cookie',
				value: 'WP Cookie check',
				url: baseURL,
			} ] );
			const login = await visitor.context.request.post( '/wp-login.php', {
				form: {
					log: user.username,
					pwd: user.password,
					'wp-submit': 'Log In',
					testcookie: '1',
				},
				maxRedirects: 0,
			} );
			expect( login.status(), 'Login should redirect to the admin' ).toBe( 302 );
		}

		const url = new URL( pageLink );
		Object.entries( query ).forEach( ( [ name, value ] ) => url.searchParams.set( name, value ) );
		await page.goto( url.toString() );
		await expect.poll( () => page.evaluate( () => window.Altis?.Analytics?.Ready ) ).toBe( true );
		await settleTracker( page, visitor.events );
		await expect.poll( () => visitor.events.some( ( { EventType } ) => EventType === 'pageView' ) ).toBe( true );
		return visitor;
	};

	/**
	 * Strings in the request bodies the tracker received.
	 *
	 * @param {Object[]} payloads Request bodies captured from the page.
	 * @return {Array<{path: string, value: string}>} Strings found.
	 */
	const sentStrings = payloads => payloads.flatMap( payload => stringsIn( payload.events.BatchItem, 'BatchItem' ) );

	test( 'an anonymous visit does not send the visitor IP address or account email', async ( { browser, baseURL, requestUtils } ) => {
		const visitor = await visit( browser, baseURL );
		const adminEmail = ( await requestUtils.rest( {
			path: '/wp/v2/users/me',
			params: { context: 'edit' },
		} ) ).email;

		expect( visitor.payloads.length ).toBeGreaterThan( 0 );
		const sent = sentStrings( visitor.payloads );
		expect( sent.length ).toBeGreaterThan( 0 );
		expect( sent.filter( ( { value } ) => /\b\d{1,3}(\.\d{1,3}){3}\b/.test( value ) ) ).toEqual( [] );
		expect( sent.filter( ( { value } ) => value.includes( adminEmail ) ) ).toEqual( [] );

		await visitor.context.close();
	} );

	// The tracker currently sends the URL and query string as they are (src/accelerate.js:140, 144).
	test.fixme( 'does not send an email address from the query string', async ( { browser, baseURL } ) => {
		const visitor = await visit( browser, baseURL, { query: { email: queryEmail } } );

		expect( findEmailLeaks( visitor.payloads.map( payload => payload.events.BatchItem ), queryEmail ) ).toEqual( [] );

		await visitor.context.close();
	} );

	test( 'a logged-in visit does not identify the user without full consent', async ( { browser, baseURL } ) => {
		const visitor = await visit( browser, baseURL, { loggedIn: true } );

		// The page knows who is logged in, but the tracker script does not pass it on.
		expect( await visitor.page.evaluate( () => window.Altis.Analytics.Data.Endpoint.User.UserId ) ).toBe( String( userId ) );
		const sent = JSON.stringify( visitor.payloads );
		[ user.username, user.email, user.name, `"UserId":"${ userId }"`, '"User":' ].forEach( text => {
			expect( sent ).not.toContain( text );
		} );
		expect( await visitor.page.evaluate( () => window.localStorage.getItem( 'accelerate.endpoint' ) ) ).not.toContain( '"User"' );
		expect( visitor.events.find( ( { EventType } ) => EventType === 'pageView' ).Attributes.loggedIn ).toBe( 'true' );

		await visitor.context.close();
	} );

	test( 'a logged-in visit with full consent sends the user ID and roles only', async ( { browser, baseURL } ) => {
		const visitor = await visit( browser, baseURL, {
			loggedIn: true,
			cookies: { wp_consent_statistics: 'allow' },
		} );

		const endpoints = visitor.payloads.map( payload => Object.values( payload.events.BatchItem )[ 0 ].Endpoint );
		expect( endpoints.length ).toBeGreaterThan( 0 );
		endpoints.forEach( endpoint => {
			expect( endpoint.User ).toEqual( {
				UserId: String( userId ),
				UserAttributes: { Roles: [ 'editor' ] },
			} );
		} );
		const sent = JSON.stringify( visitor.payloads );
		[ user.username, user.email, user.name ].forEach( text => {
			expect( sent ).not.toContain( text );
		} );

		await visitor.context.close();
	} );
} );
