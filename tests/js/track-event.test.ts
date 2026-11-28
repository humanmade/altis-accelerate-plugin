import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stopTracking, trackEvent } from '../../src/utils/admin.js';

describe( 'trackEvent', () => {
	let capturedArgs: Array<{ event: string; payload: Record<string, any> }>;

	beforeEach( () => {
		capturedArgs = [];
		( window as any ).posthog = {
			accelerate: {
				capture: ( event: string, payload: Record<string, any> ) => {
					capturedArgs.push( {
						event,
						payload,
					} );
				},
				opt_out_capturing: vi.fn(),
			},
		};
		( window as any ).accelerateTelemetrySiteGroup = undefined;
		( window as any ).accelerateTelemetryDomain = undefined;
	} );

	afterEach( () => {
		delete ( window as any ).posthog;
		delete ( window as any ).accelerateTelemetrySiteGroup;
		delete ( window as any ).accelerateTelemetryDomain;
	} );

	it( 'injects $groups.site when accelerateTelemetrySiteGroup is set', () => {
		( window as any ).accelerateTelemetrySiteGroup = 'my-site-uuid';
		trackEvent( 'test_event' );
		expect( capturedArgs ).toHaveLength( 1 );
		expect( capturedArgs[ 0 ].payload.$groups ).toEqual( { site: 'my-site-uuid' } );
	} );

	it( 'merges caller $groups with injected site, site wins', () => {
		( window as any ).accelerateTelemetrySiteGroup = 'my-site-uuid';
		trackEvent( 'test_event', { $groups: { other: 'keep' } } );
		expect( capturedArgs[ 0 ].payload.$groups ).toEqual( {
			other: 'keep',
			site: 'my-site-uuid',
		} );
	} );

	it( 'omits $groups entirely when accelerateTelemetrySiteGroup is absent', () => {
		trackEvent( 'test_event' );
		expect( capturedArgs[ 0 ].payload ).not.toHaveProperty( '$groups' );
	} );

	it( 'does not throw and does not call capture when posthog is absent', () => {
		delete ( window as any ).posthog;
		expect( () => trackEvent( 'test_event' ) ).not.toThrow();
		expect( capturedArgs ).toHaveLength( 0 );
	} );
} );

describe( 'another plugin\'s PostHog', () => {
	let other: { capture: ReturnType<typeof vi.fn>; opt_out_capturing: ReturnType<typeof vi.fn> };

	beforeEach( () => {
		other = {
			capture: vi.fn(),
			opt_out_capturing: vi.fn(),
		};
		( window as any ).posthog = other;
	} );

	afterEach( () => {
		delete ( window as any ).posthog;
	} );

	it( 'is not used by trackEvent when Accelerate has not started PostHog', () => {
		trackEvent( 'list_search' );
		expect( other.capture ).not.toHaveBeenCalled();
	} );

	it( 'is not opted out by stopTracking', () => {
		stopTracking();
		expect( other.opt_out_capturing ).not.toHaveBeenCalled();
	} );

	it( 'is left alone when Accelerate\'s instance runs beside it', () => {
		const accelerate = {
			capture: vi.fn(),
			opt_out_capturing: vi.fn(),
		};
		( other as any ).accelerate = accelerate;

		trackEvent( 'list_search' );
		stopTracking();

		expect( accelerate.capture ).toHaveBeenCalledOnce();
		expect( accelerate.opt_out_capturing ).toHaveBeenCalledOnce();
		expect( other.capture ).not.toHaveBeenCalled();
		expect( other.opt_out_capturing ).not.toHaveBeenCalled();
	} );
} );
