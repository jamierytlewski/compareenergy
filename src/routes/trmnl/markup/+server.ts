import { env, waitUntil } from 'cloudflare:workers';
import { error as kitError, json, type RequestHandler } from '@sveltejs/kit';
import { and, desc, eq, gte, or } from 'drizzle-orm';
import { upsertEnergyData } from '../../../db/energy';
import { getEnphaseToken } from '../../../db/enphase';
import {
	enphaseEnergyTable,
	energyTable,
	sitesTable,
	trmnlDevicesTable,
	utilityBillsTable
} from '../../../db/schema';
import { syncEnphaseHourly } from '#lib/enphase.ts';
import { getJwtExpiry } from '#lib/jwt.ts';
import { getPaybackSummary } from '#lib/savingsEngine.ts';
import { decryptSecret, verifyTrmnlAccessToken } from '#lib/server/crypto.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';
import { formatDateInTimeZone, toSiteLocalDate } from '#lib/server/timezone.ts';
import { isValidTeslaSiteId } from '#lib/server/validation.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import {
	normalizeViewMode,
	renderPowerwallMarkup,
	renderSavingsMarkup,
	renderSolarCompareMarkup
} from '#lib/trmnlMarkup.ts';
import type { EnergyHistory, TimeSeries } from '../../../models/EnergyHistory';
import type { LiveStatus } from '../../../models/LiveStatus';
import type { TeslaResponse } from '../../../models/TeslaResponse';

function shiftDateDays(dateStr: string, deltaDays: number): string {
	const d = new Date(`${dateStr}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return d.toISOString().slice(0, 10);
}

export const POST: RequestHandler = async ({ request, url }) => {
	const authHeader = request.headers.get('authorization');
	if (!authHeader) {
		throw kitError(401, 'Missing Authorization header');
	}
	const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
	if (!token) {
		throw kitError(401, 'Invalid Authorization header format');
	}

	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		throw kitError(400, 'Invalid form payload');
	}

	const rawUuid = form.get('user_uuid');
	const uuid = typeof rawUuid === 'string' ? rawUuid.trim() : '';
	if (!uuid) {
		throw kitError(400, 'Missing user_uuid in form data');
	}

	const filters: Record<string, string> = {};
	for (const [key, value] of form.entries()) {
		if (key !== 'uuid' && key !== 'user_uuid' && typeof value === 'string') {
			filters[key] = value;
		}
	}

	const db = getDb();
	const rows = await db
		.select()
		.from(trmnlDevicesTable)
		.where(eq(trmnlDevicesTable.uuid, uuid))
		.limit(1);

	const device = rows[0];
	if (!device) {
		return json({ error: 'No TRMNL device found for user_uuid' }, { status: 404 });
	}

	if (!(await verifyTrmnlAccessToken(token, device.trmnl_access_token))) {
		throw kitError(401, 'Invalid TRMNL access token');
	}

	const siteId = device.energy_site_id || '';
	let timeZone = filters['trmnl[user][time_zone_iana]']?.trim() || 'America/Detroit';
	if (device.user_id) {
		const siteLookupConditions = [];
		if (device.site_id) siteLookupConditions.push(eq(sitesTable.id, device.site_id));
		if (siteId) siteLookupConditions.push(eq(sitesTable.tesla_site_id, siteId));
		const whereClause =
			siteLookupConditions.length > 0
				? and(eq(sitesTable.user_id, device.user_id), or(...siteLookupConditions))
				: eq(sitesTable.user_id, device.user_id);
		const siteRows = await db
			.select({ timezone: sitesTable.timezone })
			.from(sitesTable)
			.where(whereClause)
			.limit(1);
		if (siteRows[0]?.timezone) {
			timeZone = siteRows[0].timezone;
		}
	}

	const instanceLabel =
		device.instance_label ||
		filters['trmnl[plugin_settings][instance_name]']?.trim() ||
		url.hostname;
	const viewMode = normalizeViewMode(filters.view_mode || device.view_mode);
	const audience = env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com';

	// Refresh Tesla access token if needed and device has Tesla credentials
	let accessToken = (await decryptSecret(device.access_token)) || '';
	const refreshToken = await decryptSecret(device.refresh_token);
	if (accessToken && refreshToken) {
		const expiry = getJwtExpiry(accessToken);
		const expired = expiry ? Date.now() > expiry : true;
		if (expired) {
			try {
				const newToken = await refreshTeslaToken(refreshToken, {
					uuid,
					userId: device.user_id ?? undefined,
					email: device.user_email ?? undefined
				});
				accessToken = newToken.access_token;
			} catch (err) {
				logError('trmnl_markup_tesla_refresh_failed', { uuid }, err);
				throw kitError(500, 'Failed to refresh Tesla token');
			}
		}
	}

	let timeSeries: TimeSeries[] = [];
	let batteryPct = 0;

	if (accessToken && isValidTeslaSiteId(siteId)) {
		const encodedTz = encodeURIComponent(timeZone);
		const encodedSiteId = encodeURIComponent(siteId);
		const [historyRes, statusRes] = await Promise.all([
			fetch(
				`${audience}/api/1/energy_sites/${encodedSiteId}/calendar_history?kind=energy&period=day&time_zone=${encodedTz}`,
				{ headers: { Authorization: `Bearer ${accessToken}` } }
			),
			fetch(`${audience}/api/1/energy_sites/${encodedSiteId}/live_status`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			})
		]);

		if (historyRes.ok) {
			const historyPayload = (await historyRes.json()) as TeslaResponse<EnergyHistory>;
			timeSeries = historyPayload?.response?.time_series ?? [];
		}

		if (statusRes.ok) {
			const statusPayload = (await statusRes.json()) as TeslaResponse<LiveStatus>;
			batteryPct = statusPayload?.response?.percentage_charged ?? 0;
		}
	}

	// Persist fetched Tesla intervals and trigger throttled Enphase sync in background
	const bgPromises: Promise<unknown>[] = [];
	if (isValidTeslaSiteId(siteId) && timeSeries.length > 0) {
		bgPromises.push(upsertEnergyData(db, siteId, timeSeries));
	}
	if (device.user_email) {
		bgPromises.push(
			syncEnphaseHourly(db, device.user_email, false).catch((err) => {
				logWarn('trmnl_markup_enphase_bg_sync_failed', { uuid }, err);
			})
		);
	}
	if (bgPromises.length > 0) {
		waitUntil(Promise.all(bgPromises));
	}

	const totals = timeSeries.reduce(
		(acc, curr) => {
			acc.solar_energy_exported += curr.solar_energy_exported ?? 0;
			acc.grid_energy_imported += curr.grid_energy_imported ?? 0;
			acc.grid_energy_exported_from_solar += curr.grid_energy_exported_from_solar ?? 0;
			acc.grid_energy_exported_from_battery += curr.grid_energy_exported_from_battery ?? 0;
			acc.consumer_energy_imported_from_grid += curr.consumer_energy_imported_from_grid ?? 0;
			acc.consumer_energy_imported_from_solar += curr.consumer_energy_imported_from_solar ?? 0;
			acc.consumer_energy_imported_from_battery += curr.consumer_energy_imported_from_battery ?? 0;
			acc.consumer_energy_imported_from_generator +=
				curr.consumer_energy_imported_from_generator ?? 0;
			return acc;
		},
		{
			solar_energy_exported: 0,
			grid_energy_imported: 0,
			grid_energy_exported_from_solar: 0,
			grid_energy_exported_from_battery: 0,
			consumer_energy_imported_from_grid: 0,
			consumer_energy_imported_from_solar: 0,
			consumer_energy_imported_from_battery: 0,
			consumer_energy_imported_from_generator: 0
		}
	);

	let markupPayload;

	if (viewMode === 'solar_compare') {
		const todayStr = formatDateInTimeZone(new Date(), timeZone);
		const sevenDayStart = shiftDateDays(todayStr, -6);
		const bufferStart = shiftDateDays(sevenDayStart, -1);

		const enphaseToken = await getEnphaseToken(db, device.user_email);
		let todayEnphaseKwh = 0;
		let sevenDayEnphaseKwh = 0;

		if (enphaseToken?.system_id) {
			const enphaseRows = await db
				.select()
				.from(enphaseEnergyTable)
				.where(
					and(
						eq(enphaseEnergyTable.system_id, enphaseToken.system_id),
						gte(enphaseEnergyTable.date, sevenDayStart)
					)
				);
			for (const r of enphaseRows) {
				if (r.date > todayStr) continue;
				const kwh = r.production_wh / 1000;
				sevenDayEnphaseKwh += kwh;
				if (r.date === todayStr) {
					todayEnphaseKwh = kwh;
				}
			}
		}

		const todayTeslaKwh = totals.solar_energy_exported / 1000;
		let sevenDayTeslaKwh = todayTeslaKwh;
		if (device.user_id && isValidTeslaSiteId(siteId)) {
			const teslaRows = await db
				.select({
					timestamp: energyTable.timestamp,
					solar_energy_exported: energyTable.solar_energy_exported
				})
				.from(energyTable)
				.where(
					and(
						eq(energyTable.site_id, siteId),
						gte(energyTable.timestamp, `${bufferStart}T00:00:00`)
					)
				);

			let dbSevenDayWh = 0;
			for (const row of teslaRows) {
				const localDate = toSiteLocalDate(row.timestamp, timeZone);
				if (localDate && localDate >= sevenDayStart && localDate <= todayStr) {
					dbSevenDayWh += row.solar_energy_exported ?? 0;
				}
			}

			const dbSevenDay = dbSevenDayWh / 1000;
			if (dbSevenDay > 0) {
				sevenDayTeslaKwh = dbSevenDay;
			}
		}

		const variancePct =
			sevenDayTeslaKwh > 0 ? ((sevenDayEnphaseKwh - sevenDayTeslaKwh) / sevenDayTeslaKwh) * 100 : 0;

		markupPayload = renderSolarCompareMarkup(
			{
				todayEnphaseKwh,
				todayTeslaKwh,
				sevenDayEnphaseKwh,
				sevenDayTeslaKwh,
				variancePct
			},
			instanceLabel
		);
	} else if (viewMode === 'savings') {
		const hasOwnerScope = Boolean(device.user_email && siteId);
		const payback = hasOwnerScope
			? await getPaybackSummary(db, siteId, device.user_email ?? undefined)
			: {
					totalSavingsToDate: 0,
					percentPaidOff: 0,
					averageMonthlySavings: 0,
					estimatedBreakEvenDate: 'N/A'
				};

		const latestBills =
			hasOwnerScope && device.user_email
				? await db
						.select()
						.from(utilityBillsTable)
						.where(
							and(
								eq(utilityBillsTable.site_id, siteId),
								eq(utilityBillsTable.user_email, device.user_email)
							)
						)
						.orderBy(desc(utilityBillsTable.start_date))
						.limit(1)
				: [];

		markupPayload = renderSavingsMarkup(
			{
				totalSaved: payback.totalSavingsToDate,
				percentPaidOff: payback.percentPaidOff,
				averageMonthlySavings: payback.averageMonthlySavings,
				latestAvoidedCost: latestBills[0]?.calculated_avoided_cost ?? 0,
				latestExportCredit: latestBills[0]?.calculated_export_credit ?? 0,
				estimatedBreakEvenDate: payback.estimatedBreakEvenDate ?? 'Calculating'
			},
			instanceLabel
		);
	} else {
		const energyUsageWh =
			totals.consumer_energy_imported_from_battery +
			totals.consumer_energy_imported_from_generator +
			totals.consumer_energy_imported_from_grid +
			totals.consumer_energy_imported_from_solar;

		markupPayload = renderPowerwallMarkup(
			{
				solarProducedKwh: totals.solar_energy_exported / 1000,
				batteryPct,
				energyUsedKwh: energyUsageWh / 1000,
				gridImportedKwh: totals.grid_energy_imported / 1000,
				gridExportedKwh:
					(totals.grid_energy_exported_from_solar + totals.grid_energy_exported_from_battery) / 1000
			},
			instanceLabel
		);
	}

	const response = json(markupPayload);
	response.headers.set('Cache-Control', 'no-store');
	return response;
};
