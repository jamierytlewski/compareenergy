declare module '*.svelte' {
	import type { Component } from 'svelte';
	// Fallback for tools (like oxlint/tsrs) that read tsconfig.json without TS 7 contentMappers.
	// Excluded from tsconfig.svelte.json so svelte-check uses real @sveltejs/ts-content-mapper types.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const component: Component<any, any, any>;
	export default component;
}
