import type { Datapoint } from './Datapoint';

export interface Reading {
	start: string;
	end: string;
	datapoints: Array<Datapoint>;
}
