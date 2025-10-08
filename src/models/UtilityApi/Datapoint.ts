export type DatapointType = 'fwd' | 'rev' | 'net';

export interface Datapoint {
	type: DatapointType;
	value: number;
	unit: string;
}
