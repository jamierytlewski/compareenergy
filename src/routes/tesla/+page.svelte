<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Connect Tesla Energy — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Connect Tesla Energy</h1>
			<p class="gw-subtitle">
				Authorize CompareEnergy to read your Tesla Powerwall solar, battery, grid, and home load
				intervals.
			</p>
		</div>
		<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Back to Integrations</a>
	</header>

	<section class="gw-panel">
		<div class="gw-panel-header">
			<h2 class="gw-h2">Tesla Fleet API OAuth</h2>
			<span class="gw-badge gw-badge-tesla">Energy Telemetry</span>
		</div>
		<div class="gw-panel-body space-y-4">
			{#if data.hasTeslaClientId}
				<p class="text-sm text-[var(--color-ink-muted)]">
					You will be redirected to Tesla to grant read access to your Powerwall energy site data
					and offline refresh tokens.
				</p>
				<a href="/tesla/connect" class="gw-btn gw-btn-primary">Connect with Tesla</a>
			{:else}
				<div class="gw-alert gw-alert-warn">
					Tesla OAuth Client ID (<code class="gw-mono">CLIENT_ID</code>) is not configured on this
					server.
				</div>
			{/if}
		</div>
	</section>
</div>
