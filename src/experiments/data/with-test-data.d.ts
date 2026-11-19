import type { ComponentType } from 'react';

declare const withTestData: <P>( Component: ComponentType<P> ) => ComponentType;

export default withTestData;
