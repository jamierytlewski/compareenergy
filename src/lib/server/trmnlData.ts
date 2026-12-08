import { env } from 'cloudflare:workers';
import { and, desc, eq, or } from 'drizzle-orm';
import { sitesTable, utilityBillsTable, type Site } from '../../db/schema';
import { getJwtExpiry } from '#lib/jwt.ts';
import { getPaybackSummary } from '#lib/savingsEngine.ts';
import { getUnifiedComparison } from '#lib/server/comparisonEngine.ts';
import type { AppDb } from '#lib/server/db.ts';
import { getOrCreateDefaultSite, getUserProviderConnection } from '#lib/server/sites.ts';
import { refreshTeslaToken } from '#lib/tesla.ts';
import type { LiveStatus } from '../../models/LiveStatus';
import type { TeslaResponse } from '../../models/TeslaResponse';

export type TrmnlRecipeRange = '7d' | '30d' | '90d';

export interface TrmnlRecipePayload {
	site_name: string;
	timezone: string;
	range: TrmnlRecipeRange;
	updated_at: string;
	latest_date: string | null;
	powerwall: {
		battery_pct: number | null;
		solar_produced_kwh: number;
		energy_used_kwh: number;
		grid_imported_kwh: number;
		grid_exported_kwh: number;
	};
	solar_compare: {
		today_enphase_kwh: number;
		today_tesla_kwh: number;
		range_enphase_kwh: number;
		range_tesla_kwh: number;
		delta_kwh: number;
		variance_pct: number;
	};
	grid_compare: {
		today_utility_import_kwh: number;
		today_tesla_import_kwh: number;
		range_utility_import_kwh: number;
		range_tesla_import_kwh: number;
		import_delta_kwh: number;
		import_pct_diff: number;
		range_utility_export_kwh: number;
		range_tesla_export_kwh: number;
	};
	hvac: {
		today_hvac_kwh: number;
		today_load_kwh: number;
		today_runtime_min: number;
		today_outdoor_temp_f: number | null;
		range_hvac_kwh: number;
		range_load_kwh: number;
		hvac_share_pct: number;
		avg_outdoor_temp_f: number | null;
	};
	savings: {
		total_saved: number;
		percent_paid_off: number;
		average_monthly_savings: number;
		projected_annual_savings: number;
		latest_avoided_cost: number;
		latest_export_credit: number;
		estimated_break_even_date: string;
	};
}

export interface BuildTrmnlRecipeOptions {
	range?: TrmnlRecipeRange;
	siteId?: string | null;
	audience?: string;
	fetchLiveBattery?: boolean;
	now?: Date;
}

function round1(value: number): number {
	return Number(value.toFixed(1));
}

function round2(value: number): number {
	return Number(value.toFixed(2));
}

export function normalizeRecipeRange(raw?: string | null): TrmnlRecipeRange {
	if (raw === '30d' || raw === '90d') return raw;
	return '7d';
}

async function fetchLiveBatteryPct(
	db: AppDb,
	userId: string,
	teslaSiteId: string | null,
	audience: string
): Promise<number | null> {
	if (!teslaSiteId) return null;

	try {
		const teslaConn = await getUserProviderConnection(db, userId, 'tesla');
		if (!teslaConn?.access_token) return null;

		let accessToken = teslaConn.access_token;
		const expiry = getJwtExpiry(accessToken);
		const isExpiring = expiry ? Date.now() > expiry - 5 * 60 * 1000 : false;
		if (isExpiring && teslaConn.refresh_token) {
			const refreshed = await refreshTeslaToken(teslaConn.refresh_token);
			accessToken = refreshed.access_token;
		}

		const res = await fetch(`${audience}/api/1/energy_sites/${teslaSiteId}/live_status`, {
			headers: { Authorization: `Bearer ${accessToken}` }
		});
		if (!res.ok) return null;

		const payload = (await res.json()) as TeslaResponse<LiveStatus>;
		const pct = payload?.response?.percentage_charged;
		return typeof pct === 'number' && Number.isFinite(pct) ? round1(pct) : null;
	} catch {
		return null;
	}
}

export async function buildTrmnlRecipePayload(
	db: AppDb,
	user: { id: string; email: string; name?: string | null },
	options: BuildTrmnlRecipeOptions = {}
): Promise<TrmnlRecipePayload> {
	const range = options.range ?? '7d';
	const now = options.now ?? new Date();
	const requestedSiteId = options.siteId?.trim();
	let site: Site | undefined;
	if (requestedSiteId) {
		const matched = await db
			.select()
			.from(sitesTable)
			.where(
				and(
					eq(sitesTable.user_id, user.id),
					or(eq(sitesTable.id, requestedSiteId), eq(sitesTable.tesla_site_id, requestedSiteId))
				)
			)
			.limit(1);
		site = matched[0];
	}
	if (!site) {
		site = await getOrCreateDefaultSite(db, user);
	}
	const siteKey = site.tesla_site_id || site.id;
	const audience =
		options.audience || env.AUDIENCE || 'https://fleet-api.prd.na.vn.cloud.tesla.com';

	const [comparison, payback, latestBills, batteryPct] = await Promise.all([
		getUnifiedComparison(db, {
			site: {
				id: site.id,
				name: site.name,
				timezone: site.timezone,
				tesla_site_id: site.tesla_site_id,
				enphase_system_id: site.enphase_system_id,
				utilityapi_meter_uid: site.utilityapi_meter_uid,
				ecobee_thermostat_id: site.ecobee_thermostat_id
			},
			range,
			now
		}),
		getPaybackSummary(db, siteKey, user.email),
		db
			.select()
			.from(utilityBillsTable)
			.where(
				and(eq(utilityBillsTable.site_id, siteKey), eq(utilityBillsTable.user_email, user.email))
			)
			.orderBy(desc(utilityBillsTable.start_date))
			.limit(1),
		options.fetchLiveBattery !== false
			? fetchLiveBatteryPct(db, user.id, site.tesla_site_id, audience)
			: Promise.resolve(null)
	]);

	// daily is sorted ascending by date (oldest first)
	const latestDay = comparison.daily.at(-1) ?? null;
	const latestBill = latestBills[0] ?? null;

	return {
		site_name: site.name,
		timezone: comparison.timezone,
		range,
		updated_at: now.toISOString(),
		latest_date: latestDay?.date ?? null,
		powerwall: {
			battery_pct: batteryPct,
			solar_produced_kwh: round1(latestDay?.teslaSolarKwh ?? 0),
			energy_used_kwh: round1(latestDay?.homeLoadKwh ?? 0),
			grid_imported_kwh: round1(latestDay?.teslaGridImportKwh ?? 0),
			grid_exported_kwh: round1(latestDay?.teslaGridExportKwh ?? 0)
		},
		solar_compare: {
			today_enphase_kwh: round1(latestDay?.enphaseSolarKwh ?? 0),
			today_tesla_kwh: round1(latestDay?.teslaSolarKwh ?? 0),
			range_enphase_kwh: round1(comparison.summary.solar.totalEnphaseKwh),
			range_tesla_kwh: round1(comparison.summary.solar.totalTeslaKwh),
			delta_kwh: round1(comparison.summary.solar.deltaKwh),
			variance_pct: round1(comparison.summary.solar.pctDiff)
		},
		grid_compare: {
			today_utility_import_kwh: round1(latestDay?.utilityFwdKwh ?? 0),
			today_tesla_import_kwh: round1(latestDay?.teslaGridImportKwh ?? 0),
			range_utility_import_kwh: round1(comparison.summary.grid.totalUtilityFwdKwh),
			range_tesla_import_kwh: round1(comparison.summary.grid.totalTeslaImportKwh),
			import_delta_kwh: round1(comparison.summary.grid.importDeltaKwh),
			import_pct_diff: round1(comparison.summary.grid.importPctDiff),
			range_utility_export_kwh: round1(comparison.summary.grid.totalUtilityRevKwh),
			range_tesla_export_kwh: round1(comparison.summary.grid.totalTeslaExportKwh)
		},
		hvac: {
			today_hvac_kwh: round1(latestDay?.ecobeeHvacKwh ?? 0),
			today_load_kwh: round1(latestDay?.homeLoadKwh ?? 0),
			today_runtime_min: Math.round(latestDay?.hvacRuntimeMinutes ?? 0),
			today_outdoor_temp_f: latestDay?.avgOutdoorTempF ?? null,
			range_hvac_kwh: round1(comparison.summary.hvac.totalEcobeeHvacKwh),
			range_load_kwh: round1(comparison.summary.hvac.totalHomeLoadKwh),
			hvac_share_pct: round1(comparison.summary.hvac.hvacSharePct),
			avg_outdoor_temp_f: comparison.summary.hvac.avgOutdoorTempF
		},
		savings: {
			total_saved: round2(payback.totalSavingsToDate),
			percent_paid_off: round1(payback.percentPaidOff),
			average_monthly_savings: round2(payback.averageMonthlySavings),
			projected_annual_savings: round2(payback.projectedAnnualSavings),
			latest_avoided_cost: round2(latestBill?.calculated_avoided_cost ?? 0),
			latest_export_credit: round2(latestBill?.calculated_export_credit ?? 0),
			estimated_break_even_date: payback.estimatedBreakEvenDate ?? 'Calculating'
		}
	};
}
