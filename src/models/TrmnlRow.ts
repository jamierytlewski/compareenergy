import type { Token } from './Token';

export interface TrmnlRow extends Token {
	user_id: string;
	created_at: string;
	energy_site_id: string;
	access_token: string;
	refresh_token: string;
	trmnl_access_token: string;
}
