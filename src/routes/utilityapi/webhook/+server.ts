import type { Webhook } from '../../../models/UtilityApi/WebHook';
import type { RequestHandler } from './$types';

import { UTILITY_API_BASE_URL, UTILITY_API_KEY } from '$env/static/private';
import { supabase } from '$lib/supabaseClient';
import type { IntervalList } from '../../../models/UtilityApi/IntervalList';

export const POST: RequestHandler = async ({ request, platform }) => {
	const response = (await request.json()) as Webhook;
	const { error } = await supabase.from('UtilityApiWebhook').insert({
		data: response
	});
	if (error) {
		console.error('Error inserting into Supabase:', error);
	}

	const processEvents = async () => {
		for (const event of response.events || []) {
			console.log('Processing event:', event.type);
			if (
				event.type === 'meter_historical_collection_finished_successful' ||
				event.type === 'meter_intervals_added'
			) {
				try {
					const { data, error } = await supabase
						.from('UtilityApiIntervals')
						.select('start')
						.order('start', { ascending: false })
						.eq('meter_uid', event.meter_uid)
						.limit(1);

					console.log('Fetching latest start from Supabase for meter_uid:', event.meter_uid);

					if (error) {
						console.error('Error fetching latest start from Supabase:', error);
						continue;
					}
					const latestRecord = data && data.length > 0 ? data[0] : null;

					console.log('Latest start from Supabase:', latestRecord);
					let next: string | null =
						`${UTILITY_API_BASE_URL}/intervals?meters=${event.meter_uid}&start=${latestRecord?.start.slice(0, 10)}&limit=1&order=earliest_first`;
					while (next !== null) {
						next = await updateIntervalsInSupabase(next, event.meter_uid);
					}
				} catch (err) {
					console.error('Error processing meter event:', err);
				}
			}
			if (event.type === 'archive') {
				let next: string | null =
					`${UTILITY_API_BASE_URL}/intervals?meters=${event.meter_uid}&start=${event.ts}&limit=1&order=earliest_first`;
				while (next !== null) {
					next = await updateIntervalsInSupabase(next, event.meter_uid);
				}
			}
		}
	};

	if (platform?.ctx) {
		platform.ctx.waitUntil(processEvents());
	} else {
		await processEvents();
	}

	console.log('response', response);

	return new Response('Webhook received', { status: 200 });
};

async function updateIntervalsInSupabase(url: string, meter_uid: string) {
	// Implement the logic to update intervals in Supabase
	const res = await fetch(url, {
		method: 'GET',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${UTILITY_API_KEY}`
		}
	});
	const intervalData = (await res.json()) as IntervalList;

	for (const intervals of intervalData.intervals) {
		const readingsWithMeter = intervals.readings.map((reading) => ({
			start: reading.start,
			end: reading.end,
			meter_uid: meter_uid,
			fwd: reading.datapoints.find((dp) => dp.type === 'fwd')?.value,
			rev: reading.datapoints.find((dp) => dp.type === 'rev')?.value,
			net: reading.datapoints.find((dp) => dp.type === 'net')?.value
		}));
		console.log('readingsWithMeter', readingsWithMeter);

		const { error } = await supabase
			.from('UtilityApiIntervals')
			.upsert(readingsWithMeter, { onConflict: 'meter_uid,start' });
		if (error) {
			console.error('Error upserting into Supabase:', error);
		}
	}
	return intervalData.next;
}
