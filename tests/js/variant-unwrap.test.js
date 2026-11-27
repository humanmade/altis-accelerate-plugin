import { describe, expect, it } from 'vitest';

import { getVariantRun } from '../../src/global-blocks/blocks/variant/unwrap';

/**
 * Create fake block editor selectors over a flat list of root blocks.
 *
 * @param {object} order Map of root client ID to a list of [ clientId, blockName, attributes ] entries.
 * @returns {object} The selectors used by the run helpers.
 */
const createBlockEditor = order => {
	const names = {};
	const roots = {};
	const attributes = {};
	Object.entries( order ).forEach( ( [ rootClientId, blocks ] ) => blocks.forEach( ( [ clientId, name, attrs = {} ] ) => {
		names[ clientId ] = name;
		roots[ clientId ] = rootClientId;
		attributes[ clientId ] = attrs;
	} ) );

	return {
		getBlockName: clientId => names[ clientId ],
		getBlockAttributes: clientId => attributes[ clientId ],
		getBlockRootClientId: clientId => roots[ clientId ] || null,
		getBlockOrder: rootClientId => ( order[ rootClientId ] || [] ).map( ( [ clientId ] ) => clientId ),
		getBlockIndex: clientId => order[ roots[ clientId ] ].findIndex( ( [ id ] ) => id === clientId ),
	};
};

// Two detached groups of variants, separated by a paragraph, and one inside a Group block.
const blockEditor = createBlockEditor( {
	'': [
		[ 'p1', 'core/paragraph' ],
		[ 'a1', 'altis/variant' ],
		[ 'a2', 'altis/variant' ],
		[ 'p2', 'core/paragraph' ],
		[ 'b1', 'altis/variant' ],
		[ 'b2', 'altis/variant' ],
		[ 'b3', 'altis/variant' ],
		[ 'group', 'core/group' ],
	],
	group: [
		[ 'c1', 'altis/variant' ],
	],
} );

describe( 'getVariantRun', () => {
	it( 'returns only the adjacent variants around the given one', () => {
		expect( getVariantRun( blockEditor, 'a2' ) ).toEqual( [ 'a1', 'a2' ] );
		expect( getVariantRun( blockEditor, 'b2' ) ).toEqual( [ 'b1', 'b2', 'b3' ] );
		expect( getVariantRun( blockEditor, 'c1' ) ).toEqual( [ 'c1' ] );
	} );
} );

describe( 'getVariantRun with adjacent groups', () => {
	it( 'starts a new group at each fallback variant', () => {
		const adjacent = createBlockEditor( {
			'': [
				[ 'a1', 'altis/variant', { fallback: true } ],
				[ 'a2', 'altis/variant' ],
				[ 'b1', 'altis/variant', { fallback: true } ],
				[ 'b2', 'altis/variant' ],
				[ 'b3', 'altis/variant' ],
			],
		} );

		expect( getVariantRun( adjacent, 'a1' ) ).toEqual( [ 'a1', 'a2' ] );
		expect( getVariantRun( adjacent, 'a2' ) ).toEqual( [ 'a1', 'a2' ] );
		expect( getVariantRun( adjacent, 'b1' ) ).toEqual( [ 'b1', 'b2', 'b3' ] );
		expect( getVariantRun( adjacent, 'b3' ) ).toEqual( [ 'b1', 'b2', 'b3' ] );
	} );
} );
