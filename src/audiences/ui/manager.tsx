import React, { Component } from 'react';

import { compose } from '@wordpress/compose';
import { withSelect, withDispatch } from '@wordpress/data';
import { __ } from '@wordpress/i18n';

import { store } from '../data';
import { defaultPost } from '../data/defaults';
import { Post } from '../types';

import Edit from './edit';
import List from './list';

import BlueprintsManager from '@/blueprints/components/Manager';
import { Button } from '@/components/ui/button';

interface ManagerProps {
	canCreate: boolean;
	onSetCurrentPost: ( post: Post | Partial<Post> ) => void;
	onSelect?: ( post: Post ) => void;
}

interface ManagerState { view: 'list' | 'edit'; }

class Manager extends Component<ManagerProps, ManagerState> {
	static defaultProps: Partial<ManagerProps> = { canCreate: false };

	state: ManagerState = { view: 'list' };

	render() {
		const { canCreate, onSelect, onSetCurrentPost } = this.props;
		const { view } = this.state;

		const states: Record<ManagerState['view'], { title: string; body: () => React.ReactElement }> = {
			list: {
				title: __( 'Audiences', 'altis' ),
				body: () => (
					<>
						<List
							controls={ () => canCreate ? (
								<Button
									onClick={ () => {
										onSetCurrentPost( defaultPost as Post );
										this.setState( { view: 'edit' } );
									} }
								>
									{ __( 'Add New', 'altis' ) }
								</Button>
							) : null }
							onEdit={ ( post?: Post ) => {
								onSetCurrentPost( ( post || defaultPost ) as Post );
								this.setState( { view: 'edit' } );
							} }
							onSelect={ onSelect }
						/>

						{ /* Blueprints — reusable personalization presets. Only on the
						     standalone management page, not when the manager is opened
						     as an audience picker (onSelect provided). */ }
						{ ! onSelect && (
							<div className="tailwind">
								<div className="mx-2 md:mx-4 lg:mx-16 mt-6">
									<div className="relative w-full rounded-lg border border-gray-200 bg-white p-6 text-left shadow-xs">
										<BlueprintsManager />
									</div>
								</div>
							</div>
						) }
					</>
				),
			},
			edit: {
				title: __( 'Edit Audience', 'altis' ),
				body: () => (
					<Edit
						onSelect={ onSelect }
						onViewList={ () => this.setState( { view: 'list' } ) }
					/>
				),
			},
		};

		const Body = states[ view ].body;
		return (
			<div className="accelerate-ui altis-audience-manager">
				<Body />
			</div>
		);
	}
}

const applyWithSelect = withSelect( ( select: any ) => {
	const { canUser } = select( 'core' );
	return { canCreate: canUser( 'create', 'audiences' ) };
} );

const applyWithDispatch = withDispatch( ( dispatch: any ) => {
	const { setCurrentPost } = dispatch( store );
	return { onSetCurrentPost: setCurrentPost };
} );

export default compose( applyWithSelect, applyWithDispatch )( Manager ) as React.ComponentType<ManagerProps>;
