<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Select TRMNL Powerwall Site — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Select TRMNL Powerwall Site</h1>
			<p class="gw-subtitle">Choose which Tesla Energy site streams data to your TRMNL display.</p>
		</div>
		<a
			href={data.uuid ? `/trmnl/settings?uuid=${encodeURIComponent(data.uuid)}` : '/trmnl/settings'}
			class="gw-btn gw-btn-secondary"
		>
			Back to TRMNL Settings
		</a>
	</header>

	{#if data.error}
		<div role="alert" class="gw-alert gw-alert-danger">{data.error}</div>
	{:else if data.item?.response?.length}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Available Tesla Sites</h2>
				<span class="gw-badge gw-badge-battery">{data.item.response.length} Found</span>
			</div>
			<div class="gw-panel-body">
				<form method="POST" class="space-y-4">
					{#if data.uuid}
						<input type="hidden" name="uuid" value={data.uuid} />
					{/if}
					<fieldset class="space-y-2.5">
						<legend class="sr-only">Available Tesla Energy Sites</legend>
						{#each data.item.response as item (item.id)}
							<label
								for={String(item.id)}
								class="flex cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4 transition hover:border-[var(--color-accent-text)]"
							>
								<div class="flex items-center gap-3">
									<input
										type="radio"
										name="energy_site_id"
										id={String(item.id)}
										value={item.energy_site_id}
										required
										class="h-4 w-4"
									/>
									<div>
										<div class="text-sm font-semibold text-[var(--color-ink)]">
											{item.site_name || 'Tesla Energy Site'}
										</div>
										<div class="gw-mono text-xs text-[var(--color-ink-faint)]">
											Site ID {item.energy_site_id}
										</div>
									</div>
								</div>
								<span class="gw-badge gw-badge-neutral">Select</span>
							</label>
						{/each}
					</fieldset>

					<button type="submit" class="gw-btn gw-btn-primary">Bind Site to TRMNL</button>
				</form>
			</div>
		</section>
	{:else}
		<div class="gw-alert gw-alert-warn">No Tesla Energy sites returned for this account.</div>
	{/if}
</div>
