import type { Intervals } from './Intervals';

export interface IntervalList {
	intervals: Array<Intervals>;
	next: string | null;
}
