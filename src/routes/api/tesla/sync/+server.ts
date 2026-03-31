import { AUDIENCE } from '$env/static/private';
import type { EnergyHistory } from '../../../../models/EnergyHistory';
import type { TeslaResponse } from '../../../../models/TeslaResponse';
import { drizzle } from 'drizzle-orm/d1';
import { energyTable, userEnergySitesTable } from '../../../../db/schema';
import { eq, sql } from 'drizzle-orm';
import type { RequestHandler } from './$types';

import { upsertEnergyData } from '../../../../db/energy';

async function fetchAndUpsertTeslaData(
    db: any, 
    access_token: string, 
    site: any, 
    startDate: string, 
    endDate: string,
    onProgress: (msg: string) => void,
    period: 'day' | 'week' | 'month' | 'year' | 'lifetime' = 'day'
) {
	const res = await fetch(
		`${AUDIENCE}/api/1/energy_sites/${site.site_id}/calendar_history?kind=energy&period=${period}&start_date=${startDate}&end_date=${endDate}&time_zone=America/Detroit`,
		{ headers: { Authorization: `Bearer ${access_token}` } }
	);

    console.log(`${AUDIENCE}/api/1/energy_sites/${site.site_id}/calendar_history?kind=energy&period=${period}&start_date=${startDate}&end_date=${endDate}&time_zone=America/Detroit`);
	
	if (!res.ok) {
        onProgress(`Failed to fetch from Tesla for site ${site.site_name || site.site_id} (${res.status})`);
		return { success: false, count: 0, time_series: [] };
	}

	const item = (await res.json()) as TeslaResponse<EnergyHistory>;
	
	if (item.response && item.response.time_series && item.response.time_series.length > 0) {
        onProgress(`Successfully fetched ${item.response.time_series.length} records from Tesla. Upserting to Database...`);

		await upsertEnergyData(db, site.site_id, item.response.time_series, onProgress);

        onProgress(`Done inserting ${item.response.time_series.length} records!`);
		return { success: true, count: item.response.time_series.length, time_series: item.response.time_series };
	}
    
    onProgress(`No new data found from Tesla for this period.`);
	return { success: true, count: 0, time_series: [] };
}

export const POST: RequestHandler = async ({ request, cookies, platform }) => {
    const { type, start, end } = await request.json();
    
    const access_token = cookies.get('access_token');
    const email = cookies.get('email');
    
    const encoder = new TextEncoder();
    
    const stream = new ReadableStream({
        async start(controller) {
            const sendEvent = (msg: string) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ message: msg })}\n\n`));
            };

            if (!access_token || !email || !platform?.env.compare_energy) {
                sendEvent('Unauthorized or missing platform setup.');
                controller.close();
                return;
            }

            try {
                const db = drizzle(platform.env.compare_energy);
                const userSites = await db.select().from(userEnergySitesTable).where(eq(userEnergySitesTable.user_email, email));
                
                if (userSites.length === 0) {
                    sendEvent('No configured energy sites found for this user.');
                    controller.close();
                    return;
                }

                let totalCount = 0;

                for (const site of userSites) {
                    const siteName = site.site_name || site.site_id;
                    sendEvent(`Beginning sync for ${siteName}...`);

                    if (type === 'latest') {
                        const endDate = new Date().toISOString();
                        const result = await db.select({ max_timestamp: sql`MAX(${energyTable.timestamp})`})
                            .from(energyTable)
                            .where(eq(energyTable.site_id, site.site_id));
                        
                        let startDate = new Date();
                        if (result[0]?.max_timestamp) {
                            startDate = new Date(String(result[0].max_timestamp));
                            // Add one day to prevent re-fetching the same day continually if needed, but Tesla's period=day should be fine to overlap.
                        } else {
                            startDate.setDate(startDate.getDate() - 30);
                        }

                        sendEvent(`Fetching latest from ${startDate.toLocaleDateString()}`);
                        const fetchResult = await fetchAndUpsertTeslaData(db, access_token, site, startDate.toISOString(), endDate, sendEvent);
                        if (fetchResult.success) totalCount += fetchResult.count;

                    } else if (type === 'range') {
                        if (!start || !end) {
                            sendEvent('Missing start or end dates for range sync.');
                            continue;
                        }

                        const startIso = new Date(start).toISOString();
                        
                        const endDate = new Date(end);
                        endDate.setUTCHours(23, 59, 59, 0);
                        const endIso = endDate.toISOString();
                        
                        sendEvent(`Fetching range from ${new Date(start).toLocaleDateString()} to ${new Date(end).toLocaleDateString()}`);
                        
                        const fetchResult = await fetchAndUpsertTeslaData(db, access_token, site, startIso, endIso, sendEvent, 'month');
                        if (fetchResult.success) totalCount += fetchResult.count;

                    } else if (type === 'all') {
                        sendEvent(`Starting deep sync for all historical data for ${siteName}...`);
                        let keepIterating = true;
                        
                        let currentLocalDate = new Date(); // Start with current month
                        let emptyMonthsCount = 0;
                        
                        while (keepIterating) {
                            // Find the first day of the current month
                            const startOfMonth = new Date(currentLocalDate.getFullYear(), currentLocalDate.getMonth(), 1);
                            // Find the last day of the current month
                            const endOfMonth = new Date(currentLocalDate.getFullYear(), currentLocalDate.getMonth() + 1, 0);

                            const formatLocalDate = (year: number, month: number, day: number, time: string) => {
                                const m = String(month + 1).padStart(2, '0');
                                const d = String(day).padStart(2, '0');
                                return `${year}-${m}-${d}T${time}.000Z`;
                            };

                            const startStr = formatLocalDate(startOfMonth.getFullYear(), startOfMonth.getMonth(), startOfMonth.getDate(), '00:00:00');
                            const endStr = formatLocalDate(endOfMonth.getFullYear(), endOfMonth.getMonth(), endOfMonth.getDate(), '23:59:59');

                            sendEvent(`Fetching raw monthly data for ${startStr.split('T')[0].substring(0, 7)}`);
                            
                            // Ask for MONTHLY data, fetching exactly ONE calendar month at a time
                            const fetchResult = await fetchAndUpsertTeslaData(db, access_token, site, startStr, endStr, sendEvent, 'month');
                            
                            if (fetchResult.success && fetchResult.count > 0) {
                                totalCount += fetchResult.count;
                                emptyMonthsCount = 0; // Reset consecutive empty counter
                            } else {
                                emptyMonthsCount++;
                                if (emptyMonthsCount >= 3) { // Give up after 3 full consecutive empty months
                                    keepIterating = false;
                                    sendEvent(`No more historical data found. Deep Sync finished for this site.`);
                                } else {
                                    sendEvent(`No data found for this month, checking older months... (${emptyMonthsCount}/3)`);
                                }
                            }
                            
                            // Step back EXACTLY one month
                            currentLocalDate = new Date(currentLocalDate.getFullYear(), currentLocalDate.getMonth() - 1, 1);
                        }
                    }
                }

                sendEvent(`FINISHED: Sync complete. Total records updated: ${totalCount}`);
            } catch (err: any) {
                sendEvent(`CRITICAL ERROR: ${err.message}`);
            } finally {
                controller.close();
            }
        }
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        }
    });
};
