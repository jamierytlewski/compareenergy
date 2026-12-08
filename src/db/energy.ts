import { energyTable } from './schema';
import { sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import type { TimeSeries } from '../models/EnergyHistory';
import { logError } from '../lib/server/log';

export async function upsertEnergyData(
	db: DrizzleD1Database<any>,
	siteId: string,
	timeSeries: TimeSeries[],
	onProgress?: (msg: string) => void
) {
	if (!timeSeries || timeSeries.length === 0) return { success: true, count: 0 };

	const dbInserts = timeSeries.map((curr: TimeSeries) => ({
		site_id: siteId,
		timestamp: curr.timestamp,
		solar_energy_exported: curr.solar_energy_exported ?? 0,
		generator_energy_exported: curr.generator_energy_exported ?? 0,
		grid_energy_imported: curr.grid_energy_imported ?? 0,
		grid_services_energy_imported: curr.grid_services_energy_imported ?? 0,
		grid_services_energy_exported: curr.grid_services_energy_exported ?? 0,
		grid_energy_exported_from_solar: curr.grid_energy_exported_from_solar ?? 0,
		grid_energy_exported_from_generator: curr.grid_energy_exported_from_generator ?? 0,
		grid_energy_exported_from_battery: curr.grid_energy_exported_from_battery ?? 0,
		battery_energy_exported: curr.battery_energy_exported ?? 0,
		battery_energy_imported_from_grid: curr.battery_energy_imported_from_grid ?? 0,
		battery_energy_imported_from_solar: curr.battery_energy_imported_from_solar ?? 0,
		battery_energy_imported_from_generator: curr.battery_energy_imported_from_generator ?? 0,
		consumer_energy_imported_from_grid: curr.consumer_energy_imported_from_grid ?? 0,
		consumer_energy_imported_from_solar: curr.consumer_energy_imported_from_solar ?? 0,
		consumer_energy_imported_from_battery: curr.consumer_energy_imported_from_battery ?? 0,
		consumer_energy_imported_from_generator: curr.consumer_energy_imported_from_generator ?? 0
	}));

	const chunkSize = 5;
	const statements = [];

	for (let i = 0; i < dbInserts.length; i += chunkSize) {
		const chunk = dbInserts.slice(i, i + chunkSize);
		statements.push(
			db
				.insert(energyTable)
				.values(chunk)
				.onConflictDoUpdate({
					target: sql`site_id, timestamp`,
					set: {
						solar_energy_exported: sql`excluded.solar_energy_exported`,
						generator_energy_exported: sql`excluded.generator_energy_exported`,
						grid_energy_imported: sql`excluded.grid_energy_imported`,
						grid_services_energy_imported: sql`excluded.grid_services_energy_imported`,
						grid_services_energy_exported: sql`excluded.grid_services_energy_exported`,
						grid_energy_exported_from_solar: sql`excluded.grid_energy_exported_from_solar`,
						grid_energy_exported_from_generator: sql`excluded.grid_energy_exported_from_generator`,
						grid_energy_exported_from_battery: sql`excluded.grid_energy_exported_from_battery`,
						battery_energy_exported: sql`excluded.battery_energy_exported`,
						battery_energy_imported_from_grid: sql`excluded.battery_energy_imported_from_grid`,
						battery_energy_imported_from_solar: sql`excluded.battery_energy_imported_from_solar`,
						battery_energy_imported_from_generator: sql`excluded.battery_energy_imported_from_generator`,
						consumer_energy_imported_from_grid: sql`excluded.consumer_energy_imported_from_grid`,
						consumer_energy_imported_from_solar: sql`excluded.consumer_energy_imported_from_solar`,
						consumer_energy_imported_from_battery: sql`excluded.consumer_energy_imported_from_battery`,
						consumer_energy_imported_from_generator: sql`excluded.consumer_energy_imported_from_generator`
					}
				})
		);
	}

	const maxBatchStatements = 50;
	for (let i = 0; i < statements.length; i += maxBatchStatements) {
		const batchChunk = statements.slice(i, i + maxBatchStatements);
		if (batchChunk.length === 0) continue;
		try {
			await db.batch(batchChunk as unknown as Parameters<typeof db.batch>[0]);
		} catch (e: unknown) {
			const errorMsg = `Error batch upserting energy data chunk: ${e instanceof Error ? e.message : String(e)}`;
			if (onProgress) {
				onProgress(errorMsg);
			} else {
				logError('energy_data_upsert_batch_failed', { siteId, count: batchChunk.length }, e);
			}
			throw e;
		}
	}

	return { success: true, count: timeSeries.length };
}
