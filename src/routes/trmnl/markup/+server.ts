import { getJwtExpiry } from '$lib/jwt';
import { supabase } from '$lib/supabaseClient';
import { refreshTeslaToken } from '$lib/tesla';
import { error as kitError, json, type RequestHandler } from '@sveltejs/kit';
import type { TrmnlRow } from '../../../models/TrmnlRow';
import { AUDIENCE } from '$env/static/private';
import type { TeslaResponse } from '../../../models/TeslaResponse';
import type { EnergyHistory, TimeSeries } from '../../../models/EnergyHistory';
import type { LiveStatus } from '../../../models/LiveStatus';
import { upsertEnergyData } from '../../../db/energy';
import { drizzle } from 'drizzle-orm/d1';

export const POST: RequestHandler = async ({ request, platform }) => {
	console.log('POST /trmnl/markup called', request);
	console.log('Length', request.headers.get('content-length'));

	// 1. extract and validate Authorization header
	const authHeader = request.headers.get('authorization');
	if (!authHeader) {
		throw kitError(401, 'Missing Authorization header');
	}
	const token = authHeader.split(' ')[1];
	if (!token) {
		throw kitError(401, 'Invalid Authorization header format');
	}
	// 2. parse form data
	const form = await request.formData();
	const uuid = form.get('user_uuid') as string | null;
	if (!uuid) {
		throw kitError(400, 'Missing user_uuid in form data');
	}

	// collect any other form fields as filter params for Trmnl
	const filters: Record<string, string> = {};
	for (const [key, value] of form.entries()) {
		if (key !== 'uuid' && typeof value === 'string') {
			filters[key] = value;
		}
	}

	// 3. query the Trmnl table
	// Fetch token row from Supabase
	const { data, error: dbError } = await supabase
		.from('Trmnl')
		.select('*')
		.eq('uuid', uuid)
		.order('created_at', { ascending: false })
		.single<TrmnlRow>();
	if (dbError || !data) {
		if (dbError) {
			console.error('DB error:', dbError);
		}
		return json({ error: 'No token found for user' });
	}

	// Parse JWT for expiry
	const expiry = getJwtExpiry(data.access_token);
	const expired = expiry ? Date.now() > expiry : true;

	if (expired) {
		try {
			const newToken = await refreshTeslaToken(data.refresh_token, uuid);
			data.access_token = newToken.access_token;
		} catch {
			return kitError(500, 'Failed to refresh token');
		}
	}

	const res = await fetch(
		`${AUDIENCE}/api/1/energy_sites/${data.energy_site_id}/calendar_history?kind=energy&period=day&time_zone=America/Detroit`,
		{
			headers: {
				Authorization: `Bearer ${data.access_token}`
			}
		}
	);
	const item = (await res.json()) as TeslaResponse<EnergyHistory>;

	if (platform?.env?.compare_energy && item?.response?.time_series) {
		const db = drizzle(platform.env.compare_energy);
		const upsertPromise = upsertEnergyData(db, data.energy_site_id, item.response.time_series);
		if (platform?.ctx) {
			platform.ctx.waitUntil(upsertPromise);
		} else {
			await upsertPromise;
		}
	}

	const resStatus = await fetch(
		`${AUDIENCE}/api/1/energy_sites/${data.energy_site_id}/live_status`,
		{
			headers: {
				Authorization: `Bearer ${data.access_token}`
			}
		}
	);
	const status = (await resStatus.json()) as TeslaResponse<LiveStatus>;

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
		} as TimeSeries
	);

	const energyUsage =
		totals.consumer_energy_imported_from_battery +
		totals.consumer_energy_imported_from_generator +
		totals.consumer_energy_imported_from_grid +
		totals.consumer_energy_imported_from_solar;
	console.log('Totals:', totals);

	const response = json({
		markup: `<div class="view view--full"><div class="layout layout--col layout--stretch">
  <div class="grid grid--cols-2 gap--large">
    <div class="grid">
      <div class="col col--span-1 col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sun-icon lucide-sun">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>

      </div>
      <div class="col col--center col--span-3">
        <div class="item">
          <div class="content">
            <span class="value value--large value--tnums">${(totals.solar_energy_exported / 1000).toFixed(1)}kWh</span>
            <span class="label">Energy Produced</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--large value--tnums">${status.response.percentage_charged.toFixed(1)}%</span>
            <span class="label">Battery Percentage</span>
          </div>
        </div>
      </div>
      <div class="col col--center col--span-1 flex flex--end">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-smartphone-charging-icon lucide-smartphone-charging">
          <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
          <path d="M12.667 8 10 12h4l-2.667 4" />
        </svg>
      </div>

    </div>
    <div class="grid">
      <div class="col--span-1 col col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-house-icon lucide-house">
          <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
          <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </div>
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--large value--tnums">${(energyUsage / 1000).toFixed(1)}kWh</span>
            <span class="label">Energy Used</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col col--center col--span-3">
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--medium">${(totals.grid_energy_imported / 1000).toFixed(1)}kWh</span>
              <span class="label">Energy Imported</span>
            </div>
          </div>
        </div>
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--medium">${(totals.grid_energy_exported_from_solar / 1000).toFixed(1)}kWh</span>
              <span class="label">Energy Exported</span>
            </div>
          </div>
        </div>
      </div>
      <div class="col--span-1 col col--center flex flex--end">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-utility-pole-icon lucide-utility-pole">
          <path d="M12 2v20" />
          <path d="M2 5h20" />
          <path d="M3 3v2" />
          <path d="M7 3v2" />
          <path d="M17 3v2" />
          <path d="M21 3v2" />
          <path d="m19 5-7 7-7-7" />
        </svg>
      </div>
    </div>
  </div>

</div>

<div class="title_bar">
  <img class="image" src="https://usetrmnl.com/images/plugins/profitwell--render.svg">
  <span class="title">PwrWll</span>
  <span class="instance">jamie.rytlew.ski</span>
</div>
</div>
`,
		markup_half_horizontal: `<div class="view view--half_horizontal"><div class="layout layout--col layout--stretch">
  <div class="grid grid--cols-2 gap--large">
    <div class="grid">
      <div class="col col--span-1 col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sun-icon lucide-sun">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>

      </div>
      <div class="col col--center col--span-3">
        <div class="item">
          <div class="content">
            <span class="value value--medium value--tnums">${(totals.solar_energy_exported / 1000).toFixed(1)}</span>
            <span class="label">Energy Produced</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--medium value--tnums">${status.response.percentage_charged.toFixed(1)}%</span>
            <span class="label">Battery Percentage</span>
          </div>
        </div>
      </div>
      <div class="col col--center col--span-1 flex flex--end">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-smartphone-charging-icon lucide-smartphone-charging">
          <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
          <path d="M12.667 8 10 12h4l-2.667 4" />
        </svg>
      </div>

    </div>
    <div class="grid">
      <div class="col--span-1 col col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-house-icon lucide-house">
          <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
          <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </div>
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--medium value--tnums">${(energyUsage / 1000).toFixed(1)}kwh</span>
            <span class="label">Energy Used</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col col--center col--span-3">
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--small">${(totals.grid_energy_imported / 1000).toFixed(1)}kwh</span>
              <span class="label">Energy Imported</span>
            </div>
          </div>
        </div>
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--small">${(totals.grid_energy_exported_from_solar / 1000).toFixed(1)}kwh</span>
              <span class="label">Energy Exported</span>
            </div>
          </div>
        </div>
      </div>
      <div class="col--span-1 col col--center flex flex--end">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-utility-pole-icon lucide-utility-pole">
          <path d="M12 2v20" />
          <path d="M2 5h20" />
          <path d="M3 3v2" />
          <path d="M7 3v2" />
          <path d="M17 3v2" />
          <path d="M21 3v2" />
          <path d="m19 5-7 7-7-7" />
        </svg>
      </div>
    </div>
  </div>

</div>

<div class="title_bar">
  <img class="image" src="https://usetrmnl.com/images/plugins/profitwell--render.svg">
  <span class="title">PwrWll</span>
  <span class="instance">jamie.rytlew.ski</span>
</div>
</div>
`,
		markup_half_vertical: `<div class="view view--half_vertical">
    <div class="layout layout--col layout--stretch">
  <div class="grid grid--cols-1 gap--large">
    <div class="grid">
      <div class="col col--span-1 col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sun-icon lucide-sun">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>

      </div>
      <div class="col col--center col--span-3">
        <div class="item">
          <div class="content">
            <span class="value value--large value--tnums">${(totals.solar_energy_exported / 1000).toFixed(1)}</span>
            <span class="label">Energy Produced</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col col--center col--span-1 flex flex--end">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-smartphone-charging-icon lucide-smartphone-charging">
          <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
          <path d="M12.667 8 10 12h4l-2.667 4" />
        </svg>
      </div>
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--large value--tnums">${status.response.percentage_charged.toFixed(1)}%</span>
            <span class="label">Battery Percentage</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col--span-1 col col--center">
        <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-house-icon lucide-house">
          <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
          <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </div>
      <div class="col col--center col--span-3">
        <div class="item ">
          <div class="content">
            <span class="value value--large value--tnums">${(energyUsage / 1000).toFixed(1)}kwh</span>
            <span class="label">Energy Used</span>
          </div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="col--span-1 col col--center flex flex--end">
          <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-utility-pole-icon lucide-utility-pole">
            <path d="M12 2v20" />
            <path d="M2 5h20" />
            <path d="M3 3v2" />
            <path d="M7 3v2" />
            <path d="M17 3v2" />
            <path d="M21 3v2" />
            <path d="m19 5-7 7-7-7" />
          </svg>
        </div>
      <div class="col col--center col--span-3">
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--small">${(totals.grid_energy_imported / 1000).toFixed(1)}kwh</span>
              <span class="label">Energy Imported</span>
            </div>
          </div>
        </div>
        <div class="row">
          <div class="item">
            <div class="content">
              <span class="value value--small">${(totals.grid_energy_exported_from_solar / 1000).toFixed(1)}kwh</span>
              <span class="label">Energy Exported</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

</div>

<div class="title_bar">
  <img class="image" src="https://usetrmnl.com/images/plugins/profitwell--render.svg">
  <span class="title">PwrWll</span>
  <span class="instance">jamie.rytlew.ski</span>
</div>
    </div>`,
		markup_quadrant: `<div class="view  view--quadrant">
      <div class="layout layout--col layout--stretch">
        <div class="grid grid--cols-2">
          <div class="grid">
            <div class="col col--span-1 col--center">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-sun-icon lucide-sun">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
              </svg>

            </div>
            <div class="col col--center col--span-3">
              <div class="item">
                <div class="content">
                  <span class="value value--small">${(totals.solar_energy_exported / 1000).toFixed(1)}kwh</span>
                  <span class="label">Produced</span>
                </div>
              </div>
            </div>
          </div>
          <div class="grid">

            <div class="col col--center col--span-3">
              <div class="item ">
                <div class="content">
                  <span class="value value--small value--tnums">${status.response.percentage_charged.toFixed(1)}%</span>
                  <span class="label">Battery</span>
                </div>
              </div>
            </div>
            <div class="col col--center col--span-1 flex">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-smartphone-charging-icon lucide-smartphone-charging">
                <rect width="14" height="20" x="5" y="2" rx="2" ry="2" />
                <path d="M12.667 8 10 12h4l-2.667 4" />
              </svg>
            </div>
          </div>
          <div class="grid">
            <div class="col--span-1 col col--center">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-house-icon lucide-house">
                <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
                <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
            </div>
            <div class="col col--center col--span-3">
              <div class="item ">
                <div class="content">
                  <span class="value value--small">${(energyUsage / 1000).toFixed(1)}kwh</span>
                  <span class="label">Used</span>
                </div>
              </div>
            </div>
          </div>
          <div class="grid">
            <div class="col col--center col--span-3">
              <div class="row">
                <div class="item">
                  <div class="content">
                    <span class="value value--xsmall">${(totals.grid_energy_imported / 1000).toFixed(1)}kwh</span>
                    <span class="label">Imported</small>
                  </div>
                </div>
              </div>
              <div class="row">
                <div class="item">
                  <div class="content">
                    <span class="value value--xsmall">${(totals.solar_energy_exported / 1000).toFixed(1)}kwh</span>
                    <span class="label">Exported</small>
                  </div>
                </div>
              </div>
            </div>
            <div class="col--span-1 col col--center flex flex--end">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-utility-pole-icon lucide-utility-pole">
                <path d="M12 2v20" />
                <path d="M2 5h20" />
                <path d="M3 3v2" />
                <path d="M7 3v2" />
                <path d="M17 3v2" />
                <path d="M21 3v2" />
                <path d="m19 5-7 7-7-7" />
              </svg>
              </svg>
            </div>
          </div>
        </div>

      </div>

      <div class="title_bar">
  <img class="image" src="https://usetrmnl.com/images/plugins/profitwell--render.svg">
  <span class="title">PwrWll</span>
  <span class="instance">jamie.rytlew.ski</span>
</div>
    </div>`
	});
	response.headers.set('Cache-Control', 'no-store');
	return response;
};
