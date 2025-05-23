import type { Token } from './Token';

export interface TrmnlRow extends Token {
	uuid: string;
	created_at: string;
	energy_site_id: string;
	access_token: string;
	refresh_token: string;
	trmnl_access_token: string;
}
