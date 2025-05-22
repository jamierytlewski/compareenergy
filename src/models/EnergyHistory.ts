export interface EnergyHistory {
	period: string;
	time_series: TimeSeries[];
}

export interface TimeSeries {
	timestamp: string;
	solar_energy_exported: number;
	generator_energy_exported: number;
	grid_energy_imported: number;
	grid_services_energy_imported: number;
	grid_services_energy_exported: number;
	grid_energy_exported_from_solar: number;
	grid_energy_exported_from_generator: number;
	grid_energy_exported_from_battery: number;
	battery_energy_exported: number;
	battery_energy_imported_from_grid: number;
	battery_energy_imported_from_solar: number;
	battery_energy_imported_from_generator: number;
	consumer_energy_imported_from_grid: number;
	consumer_energy_imported_from_solar: number;
	consumer_energy_imported_from_battery: number;
	consumer_energy_imported_from_generator: number;
}
