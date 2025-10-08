import type { Reading } from './Reading';

export interface Intervals {
	uid: string;
	meter_id: string;
	authorization_id: string;
	created: string;
	updated: string;
	notes: string;
	utility: string;
	readings: Array<Reading>;
}
