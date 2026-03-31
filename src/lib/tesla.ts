import { TESLA_TOKEN_URL, CLIENT_ID, AUDIENCE } from '$env/static/private';
import type { Me } from '../models/Me';
import type { Product } from '../models/Product';
import type { TeslaResponse } from '../models/TeslaResponse';
import type { Token } from '../models/Token';
import { supabase } from './supabaseClient';

export async function refreshTeslaToken(refresh_token: string, uuid: string) {
	const res = await fetch(TESLA_TOKEN_URL, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'refresh_token',
			refresh_token,
			client_id: CLIENT_ID
		})
	});

	// console.log(
	// 	'Response status from token refresh:',
	// 	refresh_token,
	// 	CLIENT_ID,
	// 	CLIENT_SECRET,
	// 	TESLA_TOKEN_URL,
	// 	AUDIENCE
	// );
	if (!res.ok) {
		const errorBody = await res.text();
		console.error(`Failed to refresh token. Status: ${res.status}, Body: ${errorBody}`);
		throw new Error(`Failed to refresh token: ${res.statusText} - ${errorBody}`);
	}
	const item = (await res.json()) as Token; // Parse JSON once

	let query = supabase
		.from('Trmnl')
		.update({
			access_token: item.access_token,
			refresh_token: item.refresh_token // Assuming refresh_token can also be updated/rotated
		});

	if (uuid) {
		query = query.eq('uuid', uuid);
	} else {
		query = query.eq('refresh_token', refresh_token);
	}

	const { error: dbError } = await query;

	if (dbError) {
		console.error('Error updating token in Supabase:', dbError);
		throw new Error('Failed to update token in database.', { cause: dbError });
	}
	return item; // Return the parsed token
}

export async function me(access_token: string) {
	const res = await fetch(`${AUDIENCE}/api/1/users/me`, {
		headers: { Authorization: `Bearer ${access_token}` }
	});
	if (!res.ok) {
		throw new Error('Failed to fetch products');
	}
	return (await res.json()) as TeslaResponse<Me>;
}

export async function getProducts(access_token: string) {
	const res = await fetch(`${AUDIENCE}/api/1/products`, {
		headers: { Authorization: `Bearer ${access_token}` }
	});
	if (!res.ok) {
		throw new Error('Failed to fetch products');
	}
	return (await res.json()) as TeslaResponse<Product[]>;
}
