import {
	enphaseEnergyTable,
	enphaseIntervalSyncTable,
	enphaseProductionIntervalsTable,
	enphaseTokensTable,
	type EnphaseEnergy,
	type EnphaseToken
} from './schema';
import { sql, eq, and, gte, lte, desc } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.ts';

export async function saveEnphaseProductionIntervals(
	db: DrizzleD1Database<any>,
	systemId: string,
	intervals: Array<{ end_at: number; production_wh: number; devices_reporting: number }>
): Promise<void> {
	const statements = [];
	for (let i = 0; i < intervals.length; i += 25) {
		statements.push(
			db
				.insert(enphaseProductionIntervalsTable)
				.values(
					intervals.slice(i, i + 25).map((interval) => ({ system_id: systemId, ...interval }))
				)
				.onConflictDoUpdate({
					target: [
						enphaseProductionIntervalsTable.system_id,
						enphaseProductionIntervalsTable.end_at
					],
					set: {
						production_wh: sql`excluded.production_wh`,
						devices_reporting: sql`excluded.devices_reporting`
					}
				})
		);
	}
	for (let i = 0; i < statements.length; i += 50) {
		await db.batch(statements.slice(i, i + 50) as unknown as Parameters<typeof db.batch>[0]);
	}
}

export async function getEnphaseIntervalSyncTime(
	db: DrizzleD1Database<any>,
	systemId: string
): Promise<string | null> {
	const rows = await db
		.select()
		.from(enphaseIntervalSyncTable)
		.where(eq(enphaseIntervalSyncTable.system_id, systemId))
		.limit(1);
	return rows[0]?.last_sync_at ?? null;
}

export async function setEnphaseIntervalSyncTime(
	db: DrizzleD1Database<any>,
	systemId: string,
	lastSyncAt: string
): Promise<void> {
	await db
		.insert(enphaseIntervalSyncTable)
		.values({ system_id: systemId, last_sync_at: lastSyncAt })
		.onConflictDoUpdate({
			target: enphaseIntervalSyncTable.system_id,
			set: { last_sync_at: lastSyncAt }
		});
}

export async function getEnphaseToken(
	db: DrizzleD1Database<any>,
	userEmail?: string | null
): Promise<EnphaseToken | null> {
	if (!userEmail) {
		return null;
	}

	const result = await db
		.select()
		.from(enphaseTokensTable)
		.where(eq(enphaseTokensTable.user_email, userEmail))
		.orderBy(desc(enphaseTokensTable.updated_at))
		.limit(1);

	const row = result[0];
	if (!row) return null;

	const [accessToken, refreshToken] = await Promise.all([
		decryptSecret(row.access_token),
		decryptSecret(row.refresh_token)
	]);

	return {
		...row,
		access_token: accessToken ?? '',
		refresh_token: refreshToken ?? ''
	};
}

export async function saveEnphaseToken(
	db: DrizzleD1Database<any>,
	tokenData: {
		user_email?: string | null;
		system_id?: string | null;
		system_name?: string | null;
		access_token: string;
		refresh_token: string;
		expires_at?: number | null;
		last_sync_at?: string | null;
	}
): Promise<EnphaseToken> {
	const now = new Date().toISOString();
	const existing = await getEnphaseToken(db, tokenData.user_email);
	const [encryptedAccess, encryptedRefresh] = await Promise.all([
		encryptSecret(tokenData.access_token),
		encryptSecret(tokenData.refresh_token)
	]);

	if (existing) {
		await db
			.update(enphaseTokensTable)
			.set({
				...tokenData,
				access_token: encryptedAccess,
				refresh_token: encryptedRefresh,
				system_id: tokenData.system_id ?? existing.system_id,
				system_name: tokenData.system_name ?? existing.system_name,
				updated_at: now
			})
			.where(eq(enphaseTokensTable.id, existing.id));

		const updated = await db
			.select()
			.from(enphaseTokensTable)
			.where(eq(enphaseTokensTable.id, existing.id))
			.limit(1);
		return {
			...updated[0],
			access_token: tokenData.access_token,
			refresh_token: tokenData.refresh_token
		};
	} else {
		const inserted = await db
			.insert(enphaseTokensTable)
			.values({
				user_email: tokenData.user_email ?? null,
				system_id: tokenData.system_id ?? null,
				system_name: tokenData.system_name ?? null,
				access_token: encryptedAccess,
				refresh_token: encryptedRefresh,
				expires_at: tokenData.expires_at ?? null,
				last_sync_at: tokenData.last_sync_at ?? null,
				created_at: now,
				updated_at: now
			})
			.returning();
		return {
			...inserted[0],
			access_token: tokenData.access_token,
			refresh_token: tokenData.refresh_token
		};
	}
}

export async function updateEnphaseSystem(
	db: DrizzleD1Database<any>,
	tokenId: number,
	systemId: string,
	systemName?: string | null,
	userEmail?: string | null
): Promise<void> {
	const updates: {
		system_id: string;
		system_name?: string | null;
		updated_at: string;
	} = {
		system_id: systemId,
		updated_at: new Date().toISOString()
	};
	if (systemName) {
		updates.system_name = systemName;
	}

	const condition = userEmail
		? and(eq(enphaseTokensTable.id, tokenId), eq(enphaseTokensTable.user_email, userEmail))
		: eq(enphaseTokensTable.id, tokenId);

	await db.update(enphaseTokensTable).set(updates).where(condition);
}

export async function upsertEnphaseDailyProduction(
	db: DrizzleD1Database<any>,
	record: {
		system_id: string;
		date: string; // YYYY-MM-DD
		production_wh: number;
		micro_production_wh?: number | null;
		meter_production_wh?: number | null;
		last_report_at?: string | null;
	}
): Promise<void> {
	const now = new Date().toISOString();
	await db
		.insert(enphaseEnergyTable)
		.values({
			system_id: record.system_id,
			date: record.date,
			production_wh: record.production_wh,
			micro_production_wh: record.micro_production_wh ?? null,
			meter_production_wh: record.meter_production_wh ?? null,
			last_report_at: record.last_report_at ?? null,
			created_at: now,
			updated_at: now
		})
		.onConflictDoUpdate({
			target: [enphaseEnergyTable.system_id, enphaseEnergyTable.date],
			set: {
				production_wh: sql`excluded.production_wh`,
				micro_production_wh: sql`excluded.micro_production_wh`,
				meter_production_wh: sql`excluded.meter_production_wh`,
				last_report_at: sql`excluded.last_report_at`,
				updated_at: now
			}
		});
}

export async function batchUpsertEnphaseDailyProduction(
	db: DrizzleD1Database<any>,
	systemId: string,
	records: Array<{
		date: string;
		production_wh: number;
		micro_production_wh?: number | null;
		meter_production_wh?: number | null;
	}>
): Promise<{ count: number }> {
	if (!records || records.length === 0) return { count: 0 };

	const now = new Date().toISOString();
	// 7 columns per row * 14 rows = 98 bound params (under D1's 100-variable limit)
	const rowsPerInsert = 14;
	const statements = [];

	for (let i = 0; i < records.length; i += rowsPerInsert) {
		const chunk = records.slice(i, i + rowsPerInsert).map((r) => ({
			system_id: systemId,
			date: r.date,
			production_wh: r.production_wh,
			micro_production_wh: r.micro_production_wh ?? null,
			meter_production_wh: r.meter_production_wh ?? null,
			created_at: now,
			updated_at: now
		}));

		statements.push(
			db
				.insert(enphaseEnergyTable)
				.values(chunk)
				.onConflictDoUpdate({
					target: [enphaseEnergyTable.system_id, enphaseEnergyTable.date],
					set: {
						production_wh: sql`excluded.production_wh`,
						micro_production_wh: sql`excluded.micro_production_wh`,
						meter_production_wh: sql`excluded.meter_production_wh`,
						updated_at: sql`excluded.updated_at`
					}
				})
		);
	}

	const maxBatchStatements = 50;
	for (let i = 0; i < statements.length; i += maxBatchStatements) {
		const batchChunk = statements.slice(i, i + maxBatchStatements);
		if (batchChunk.length > 0) {
			await db.batch(batchChunk as unknown as Parameters<typeof db.batch>[0]);
		}
	}

	return { count: records.length };
}

export async function getEnphaseDailyEnergy(
	db: DrizzleD1Database<any>,
	systemId: string,
	startDate?: string,
	endDate?: string
): Promise<EnphaseEnergy[]> {
	let query = db
		.select()
		.from(enphaseEnergyTable)
		.where(eq(enphaseEnergyTable.system_id, systemId))
		.orderBy(desc(enphaseEnergyTable.date));

	if (startDate && endDate) {
		query = db
			.select()
			.from(enphaseEnergyTable)
			.where(
				and(
					eq(enphaseEnergyTable.system_id, systemId),
					gte(enphaseEnergyTable.date, startDate),
					lte(enphaseEnergyTable.date, endDate)
				)
			)
			.orderBy(desc(enphaseEnergyTable.date));
	} else if (startDate) {
		query = db
			.select()
			.from(enphaseEnergyTable)
			.where(
				and(eq(enphaseEnergyTable.system_id, systemId), gte(enphaseEnergyTable.date, startDate))
			)
			.orderBy(desc(enphaseEnergyTable.date));
	} else if (endDate) {
		query = db
			.select()
			.from(enphaseEnergyTable)
			.where(and(eq(enphaseEnergyTable.system_id, systemId), lte(enphaseEnergyTable.date, endDate)))
			.orderBy(desc(enphaseEnergyTable.date));
	}

	return await query;
}

export interface EnphaseCoverageStats {
	dayCount: number;
	earliestDate: string | null;
	latestDate: string | null;
	totalProductionWh: number;
}

export async function getEnphaseCoverageStats(
	db: DrizzleD1Database<any>,
	systemId: string
): Promise<EnphaseCoverageStats> {
	const rows = await db
		.select({
			dayCount: sql<number>`COUNT(*)`,
			earliestDate: sql<string | null>`MIN(${enphaseEnergyTable.date})`,
			latestDate: sql<string | null>`MAX(${enphaseEnergyTable.date})`,
			totalProductionWh: sql<number>`COALESCE(SUM(${enphaseEnergyTable.production_wh}), 0)`
		})
		.from(enphaseEnergyTable)
		.where(eq(enphaseEnergyTable.system_id, systemId));

	const row = rows[0];
	return {
		dayCount: Number(row?.dayCount ?? 0),
		earliestDate: row?.earliestDate ?? null,
		latestDate: row?.latestDate ?? null,
		totalProductionWh: Number(row?.totalProductionWh ?? 0)
	};
}
