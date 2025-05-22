export interface Product {
	energy_site_id: number;
	device_type: string;
	resource_type: string;
	site_name: string;
	id: string;
	gateway_id: string;
	energy_left: number;
	total_pack_energy: number;
	percentage_charged: number;
	battery_power: number;
}
