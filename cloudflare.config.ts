import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'compareenergy',
		compatibilityDate: '2026-12-07',
		compatibilityFlags: ['nodejs_compat'],
		domains: ['energy.rytlew.ski'],
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				headSamplingRate: 1
			},
			traces: {
				enabled: true,
				headSamplingRate: 0.1
			}
		},
		triggers: [triggers.scheduled({ schedule: '15 * * * *' })],
		env: {
			AUDIENCE: bindings.text('https://fleet-api.prd.na.vn.cloud.tesla.com'),
			TESLA_TOKEN_URL: bindings.text('https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token'),
			ENPHASE_BASE_URL: bindings.text('https://api.enphaseenergy.com'),
			UTILITY_API_BASE_URL: bindings.text('https://utilityapi.com/api/v2/'),
			compare_energy: bindings.d1({
				id: '2c887aaf-0a01-4ad7-a429-1fdee9f9d948',
				name: 'compare_energy'
			}),
			BILLS_BUCKET: bindings.r2({
				name: 'compare-energy-bills'
			}),
			AI: bindings.ai()
		}
	}
});
