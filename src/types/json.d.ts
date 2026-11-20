declare module '*/world-countries.json' {
	const worldGeo: {
		type: 'FeatureCollection',
		features: {
			type: 'Feature',
			properties: { iso_a2: string },
			geometry: {
				type: 'Polygon' | 'MultiPolygon',
				coordinates: number[][][] | number[][][][],
			},
		}[],
	};
	export default worldGeo;
}
