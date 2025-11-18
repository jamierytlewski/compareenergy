import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	// Consult https://svelte.dev/docs/kit/integrations
	// for more information about preprocessors
	preprocess: vitePreprocess(),
	// Enable Svelte 5 runes mode (disables legacy reactivity compatibility layer)
	compilerOptions: {
		runes: true
	},

	kit: {
		// adapter-auto only supports some environments, see https://svelte.dev/docs/kit/adapter-auto for a list.
		// If your environment is not supported, or you settled on a specific environment, switch out the adapter.
		// See https://svelte.dev/docs/kit/adapters for more information about adapters.
		adapter: adapter({
			// See https://kit.svelte.dev/docs/adapter-cloudflare
			// for information about creating a Worker site
			routes: {
				include: ['/*'],
				exclude: ['<build>', '<prerendered>']
			}
		}),
		csrf: {
			trustedOrigins: [
				'https://energy.rytlew.ski',
				'https://local.rytlew.ski',
				'https://trmnl-dsv.pages.dev'
			],
			checkOrigin: false
		}
	}
};

export default config;
