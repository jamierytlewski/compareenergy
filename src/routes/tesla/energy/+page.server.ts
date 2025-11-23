import { AUDIENCE } from '$env/static/private';
import type { EnergyHistory } from '../../../models/EnergyHistory';
import type { TeslaResponse } from '../../../models/TeslaResponse';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, fetch }) => {
	const access_token = cookies.get('access_token');

	const res = await fetch(
		`${AUDIENCE}/api/1/energy_sites/2252367786074084/calendar_history?kind=energy&period=day&start_date=2024-11-01T00:00:00Z&end_date=2024-11-15T00:00:00Z&time_zone=America/Detroit`,
		{
			headers: {
				Authorization: `Bearer ${access_token}`
			}
		}
	);
	const item = (await res.json()) as TeslaResponse<EnergyHistory>;

	const totals = item.response.time_series.reduce(
		(acc, curr) => {
			acc.solar_energy_exported += curr.solar_energy_exported;
			acc.generator_energy_exported += curr.generator_energy_exported;
			acc.grid_energy_imported += curr.grid_energy_imported;
			acc.grid_services_energy_imported += curr.grid_services_energy_imported;
			acc.grid_services_energy_exported += curr.grid_services_energy_exported;
			acc.grid_energy_exported_from_solar += curr.grid_energy_exported_from_solar;
			acc.grid_energy_exported_from_generator += curr.grid_energy_exported_from_generator;
			acc.grid_energy_exported_from_battery += curr.grid_energy_exported_from_battery;
			acc.battery_energy_exported += curr.battery_energy_exported;
			acc.battery_energy_imported_from_grid += curr.battery_energy_imported_from_grid;
			acc.battery_energy_imported_from_solar += curr.battery_energy_imported_from_solar;
			acc.battery_energy_imported_from_generator += curr.battery_energy_imported_from_generator;
			acc.consumer_energy_imported_from_grid += curr.consumer_energy_imported_from_grid;
			acc.consumer_energy_imported_from_solar += curr.consumer_energy_imported_from_solar;
			acc.consumer_energy_imported_from_battery += curr.consumer_energy_imported_from_battery;
			acc.consumer_energy_imported_from_generator += curr.consumer_energy_imported_from_generator;
			return acc;
		},
		{
			solar_energy_exported: 0,
			generator_energy_exported: 0,
			grid_energy_imported: 0,
			grid_services_energy_imported: 0,
			grid_services_energy_exported: 0,
			grid_energy_exported_from_solar: 0,
			grid_energy_exported_from_generator: 0,
			grid_energy_exported_from_battery: 0,
			battery_energy_exported: 0,
			battery_energy_imported_from_grid: 0,
			battery_energy_imported_from_solar: 0,
			battery_energy_imported_from_generator: 0,
			consumer_energy_imported_from_grid: 0,
			consumer_energy_imported_from_solar: 0,
			consumer_energy_imported_from_battery: 0,
			consumer_energy_imported_from_generator: 0
		}
	);

	return { item, totals };
};
