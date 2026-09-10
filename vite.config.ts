import { defineConfig, lazyPlugins } from 'vite-plus';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
	staged: {
		'*': 'vp check --fix'
	},
	lint: {
		jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
		rules: { 'vite-plus/prefer-vite-plus-imports': 'error' },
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
			'pnpm-lock.yaml',
			'yarn.lock',
			'bun.lock',
			'.svelte-kit',
			'build',
			'.wrangler',
			'.agents',
			'drizzle',
			'skills-lock.json',
			'src/worker-configuration.d.ts'
		]
	},
	plugins: lazyPlugins(() => [sveltekit(), tailwindcss()]),
	server: {
		allowedHosts: ['energy.rytlew.ski', 'local.rytlew.ski', 'localhost']
	},
	test: {
		include: ['src/**/*.{test,spec}.{js,ts}']
	}
});
