<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>OAuth Callback — CompareEnergy</title>
</svelte:head>

<div class="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md items-center px-4 py-12">
	<div class="gw-panel w-full">
		<div class="gw-panel-header">
			<h1 class="gw-h2">OAuth Callback</h1>
			<span
				class="gw-route-dot {data.error
					? 'bg-[var(--color-danger-solid)]'
					: 'animate-pulse bg-[var(--color-accent-text)]'}"
				aria-hidden="true"
			></span>
		</div>
		<div class="gw-panel-body space-y-4">
			{#if data.error}
				<div role="alert" class="gw-alert gw-alert-danger text-sm">{data.error}</div>
				<div class="flex flex-wrap gap-2">
					<a href="/tesla" class="gw-btn gw-btn-primary">Retry Tesla Connection</a>
					<a href="/" class="gw-btn gw-btn-secondary">Return to Overview</a>
				</div>
			{:else}
				<p class="text-sm text-[var(--color-ink-muted)]">
					Authentication handshake completed. If your browser does not automatically advance, return
					to the command center.
				</p>
				<a href="/" class="gw-btn gw-btn-primary">Return to Overview</a>
			{/if}
		</div>
	</div>
</div>
