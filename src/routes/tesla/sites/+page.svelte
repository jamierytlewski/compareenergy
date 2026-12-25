<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const toasts = useToasts();
	let isSubmitting = $state(false);

	let products = $derived(data.item?.response ?? []);
	let selectedSiteIds = $derived(new Set(data.selectedSiteIds ?? []));
	let siteCount = $derived(products.length);
	let linkedCount = $derived(
		products.filter((site) => selectedSiteIds.has(String(site.energy_site_id))).length
	);

	let selectionOverrides = $state<Record<string, boolean>>({});

	function isSiteSelected(id: string): boolean {
		return selectionOverrides[id] ?? (selectedSiteIds.has(id) || products.length === 1);
	}

	let activeSelectedCount = $derived(
		products.filter((site) => isSiteSelected(String(site.energy_site_id))).length
	);
</script>

<svelte:head>
	<title>Tesla Energy Sites — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Tesla Energy Sites</h1>
			<p class="gw-subtitle">
				Link Powerwall and solar sites to CompareEnergy for scheduled interval ingestion and TRMNL
				telemetry.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/tesla/energy" class="gw-btn gw-btn-primary">Tesla Sync Console</a>
			<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Integrations</a>
		</div>
	</header>

	{#if form?.error || data.error}
		<div role={data.error && !form?.error ? 'alert' : undefined} class="gw-alert gw-alert-danger">
			<div>
				<div class="font-semibold">Unable to load or save Tesla sites</div>
				<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">{form?.error || data.error}</p>
				{#if
					(form?.error || data.error || '').toLowerCase().includes('re-connect') ||
					(form?.error || data.error || '').toLowerCase().includes('reconnect') ||
					(form?.error || data.error || '').toLowerCase().includes('token')
				}
					<div class="mt-3">
						<a href="/tesla/connect" class="gw-btn gw-btn-primary gw-btn-sm">
							Reconnect Tesla Account
						</a>
					</div>
				{/if}
			</div>
		</div>
	{/if}

	{#if siteCount > 0}
		<section class="gw-kpi-strip gw-kpi-strip-3">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Discovered Sites</span>
					<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">{siteCount}</div>
				<p class="gw-kpi-meta">Returned by Tesla Fleet API</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Linked in Workspace</span>
					<span class="gw-route-dot bg-[var(--color-route-grid)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">{linkedCount}</div>
				<p class="gw-kpi-meta">Active in D1 sync roster</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Pending Selection</span>
					<span class="gw-route-dot bg-[var(--color-accent-text)]" aria-hidden="true"></span>
				</div>
				<div class="gw-kpi-value">{activeSelectedCount}</div>
				<p class="gw-kpi-meta">Checked in current form</p>
			</div>
		</section>
	{/if}

	<form
		method="POST"
		{@attach enhance(
			enhanceWithToast({
				toasts,
				key: 'tesla-sites-save',
				pendingMessage: 'Saving selected Tesla sites…',
				redirectMessage: 'Tesla energy sites saved.',
				onStart: () => (isSubmitting = true),
				onFinally: () => (isSubmitting = false)
			})
		)}
		class="gw-panel"
	>
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">Available Energy Sites</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Choose which sites are polled for 5-minute energy intervals.
				</p>
			</div>
			{#if siteCount > 0}
				<button
					type="submit"
					disabled={activeSelectedCount === 0 || isSubmitting}
					aria-busy={isSubmitting}
					class="gw-btn gw-btn-primary"
				>
					{#if isSubmitting}
						<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
						<span>Saving…</span>
					{:else}
						Save Selected Sites ({activeSelectedCount})
					{/if}
				</button>
			{/if}
		</div>

		{#if siteCount === 0}
			<div class="gw-panel-body py-10 text-center">
				<p class="text-sm font-semibold text-[var(--color-ink)]">
					No Tesla energy sites found on this account
				</p>
				<p class="mx-auto mt-1 max-w-md text-xs text-[var(--color-ink-muted)]">
					Verify that your Tesla account owns an active Powerwall or Solar site, or reconnect your
					Tesla Fleet OAuth session.
				</p>
				<div class="mt-5 flex items-center justify-center gap-2">
					<a href="/tesla/connect" class="gw-btn gw-btn-primary">Reconnect Tesla OAuth</a>
					<a href="/tesla/energy" class="gw-btn gw-btn-secondary">Open Sync Console</a>
				</div>
			</div>
		{:else}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="gw-table-wrap rounded-none border-0"
				tabindex="0"
				role="region"
				aria-label="Tesla energy sites"
			>
				<table class="gw-table gw-table-stack">
					<thead>
						<tr>
							<th scope="col" class="w-12">Sync</th>
							<th scope="col">Site Name &amp; ID</th>
							<th scope="col">Resource Type</th>
							<th scope="col">Product ID</th>
							<th scope="col" class="text-right">Status</th>
						</tr>
					</thead>
					<tbody>
						{#each products as site, index (site.energy_site_id)}
							{const siteId = $derived(String(site.energy_site_id))}
							{const isLinked = $derived(selectedSiteIds.has(siteId))}
							<tr>
								<th scope="row" class="w-12">
									<div class="inline-flex min-h-8 min-w-8 items-center justify-center">
										<input
											id={`site-${siteId}`}
											type="checkbox"
											name="energy_site_ids"
											value={siteId}
											checked={isSiteSelected(siteId)}
											onchange={(e) =>
												(selectionOverrides[siteId] = (e.currentTarget as HTMLInputElement).checked)
											}
											aria-label={`Select ${site.site_name || siteId}`}
											class="h-5 w-5 cursor-pointer"
										/>
									</div>
								</th>
								<td data-label="Site">
									<label
										for={`site-${siteId}`}
										class="cursor-pointer font-semibold text-[var(--color-ink)]"
									>
										{site.site_name || `Tesla Energy Site ${index + 1}`}
									</label>
									<div class="gw-mono text-[11px] text-[var(--color-ink-faint)]">ID {siteId}</div>
									<input type="hidden" name={`site_name_${siteId}`} value={site.site_name || ''} />
								</td>
								<td data-label="Resource" class="text-[var(--color-ink-muted)] capitalize">
									{site.resource_type || 'battery'}
								</td>
								<td data-label="Product ID" class="gw-mono text-xs text-[var(--color-ink-muted)]">
									{site.id || '—'}
								</td>
								<td data-label="Status" class="text-right">
									<span class="gw-badge {isLinked ? 'gw-badge-tesla' : 'gw-badge-neutral'}">
										{isLinked ? 'Linked' : 'Unlinked'}
									</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</form>
</div>
