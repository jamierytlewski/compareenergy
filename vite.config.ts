import adapter from '@sveltejs/adapter-cloudflare';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteDevtools } from '@sveltejs/vite-devtools-svelte';
import { defineConfig, lazyPlugins, loadEnv } from 'vite-plus';

const loadedEnv = loadEnv(
	process.env.NODE_ENV === 'production' ? 'production' : 'development',
	process.cwd(),
	''
);
const rawTrustedOrigins = process.env.TRUSTED_ORIGINS || loadedEnv.TRUSTED_ORIGINS || '';

const trustedOrigins = rawTrustedOrigins
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);

const trustedHosts = trustedOrigins
	.map((origin) => {
		try {
			return new URL(origin).hostname;
		} catch {
			// Also support bare hostnames (without scheme) if provided in TRUSTED_ORIGINS
			return origin.includes('://') ? null : origin.split(':')[0] || null;
		}
	})
	.filter((host): host is string => Boolean(host));

const allowedHosts = Array.from(new Set(['localhost', ...trustedHosts]));

export default defineConfig(({ command }) => ({
	staged: {
		'*': 'vp check --fix'
	},
	lint: {
		jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
		rules: {
			'vite-plus/prefer-vite-plus-imports': 'error',
			'typescript/no-floating-promises': 'error'
		},
		options: { typeAware: true, typeCheck: true }
	},
	fmt: {
		useTabs: true,
		singleQuote: true,
		trailingComma: 'none',
		printWidth: 100,
		sortPackageJson: false,
		sortTailwindcss: {},
		svelte: {},
		ignorePatterns: [
			'package-lock.json',
			'pnpm-lock.json',
			'yarn.lock',
			'bun.lock',
			'.svelte-kit',
			'build',
			'.wrangler',
			'.cloudflare',
			'.agents',
			'drizzle',
			'skills-lock.json'
		]
	},
	plugins: lazyPlugins(() => [
		...(command === 'serve' ? [svelteDevtools()] : []),
		sveltekit({
			compilerOptions: {
				runes: true
			},
			...(process.env.VITEST ? {} : { adapter: adapter() }),
			// Route-aware CSRF protection is enforced at runtime in src/hooks.server.ts so
			// token-authenticated webhooks (/trmnl/markup, /api/cron/sync, etc.) are not blocked before hooks run.
			csrf: {
				trustedOrigins: ['*']
			}
		}),
		tailwindcss()
	]),
	server: {
		allowedHosts
	},
	test: {
		include: ['src/**/*.{test,spec}.{js,ts}']
	}
}));
