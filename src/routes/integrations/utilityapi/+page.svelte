<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import type { ActionData, PageProps } from './$types';

	let { data, form }: PageProps & { form?: ActionData } = $props();

	const toasts = useToasts();
	let busyAction = $state<string | null>(null);
	let apiToken = $state('');
	let meterUidOverride = $state<string | null>(null);
	let meterUid = $derived(meterUidOverride ?? data.meterUid ?? '');
	let presetOverride = $state<string | null>(null);
	let preset = $derived(presetOverride ?? '30d');
	let customStart = $state('');
	let customEnd = $state('');

	function getConfigActionName(action: URL): 'discover_meters' | 'save_config' {
		return action.search.includes('discover_meters') ? 'discover_meters' : 'save_config';
	}
</script>

<svelte:head>
	<title>UtilityAPI Smart Meter — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">UtilityAPI Smart Meter</h1>
			<p class="gw-subtitle">
				Sync revenue-grade interval telemetry and configure automatic webhook ingestion into D1.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/compare" class="gw-btn gw-btn-primary">4-Way Compare</a>
			<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Integrations</a>
		</div>
	</header>

	{#if !data.authenticated}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Sign In Required</h2>
				<span class="gw-badge gw-badge-warn">Auth</span>
			</div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Sign in with your household account to configure your UtilityAPI token, select a smart
					meter, and backfill interval data.
				</p>
				<a href="/login?redirect=/integrations/utilityapi" class="gw-btn gw-btn-primary">
					Sign In to Continue &rarr;
				</a>
			</div>
		</section>
	{:else}
		{#if form?.error}
			<div class="gw-alert gw-alert-danger">{form.error}</div>
		{/if}
		{#if form?.message}
			<div class="gw-alert gw-alert-ok">{form.message}</div>
		{/if}

		<!-- KPI Summary Strip -->
		<section class="gw-kpi-strip">
			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">
					<span>Meter Link</span>
					<span
						class="gw-route-dot {data.meterUid
							? 'bg-[var(--color-brand-utilityapi)]'
							: 'bg-[var(--color-ink-faint)]'}"
						aria-hidden="true"
					></span>
				</div>
				<div class="gw-kpi-value text-lg">
					{data.meterUid || 'Unassigned'}
				</div>
				<p class="gw-kpi-meta">
					{data.meterUid ? 'UtilityAPI linked' : 'Save a Meter UID below'}
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">Synced Intervals</div>
				<div class="gw-kpi-value">{data.stats.intervalCount.toLocaleString()}</div>
				<p class="gw-kpi-meta">Stored in Cloudflare D1</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">Earliest / Latest</div>
				<div class="gw-mono mt-1 text-xs font-semibold text-[var(--color-ink)]">
					{data.stats.earliestStart ? data.stats.earliestStart.slice(0, 10) : '—'}
					<span class="mx-1 text-[var(--color-ink-faint)]">&rarr;</span>
					{data.stats.latestEnd ? data.stats.latestEnd.slice(0, 10) : '—'}
				</div>
				<p class="gw-kpi-meta">
					Last sync: {data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString() : 'Never'}
				</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">Webhook Endpoint</div>
				<div
					class="gw-mono mt-1 truncate text-xs font-semibold text-[var(--color-brand-utilityapi)]"
				>
					/utilityapi/webhook
				</div>
				<p class="gw-kpi-meta">
					Token:
					{data.hasSavedToken
						? 'User token saved'
						: data.hasEnvApiKey
							? 'Server UTILITY_API_KEY'
							: 'Not set'}
				</p>
			</div>
		</section>

		<!-- Connection & Historical Backfill -->
		<section class="grid grid-cols-1 gap-6 lg:grid-cols-2">
			<div class="gw-panel">
				<div class="gw-panel-header">
					<h2 class="gw-h2">1. Meter &amp; API Token</h2>
					<span class="gw-badge gw-badge-utilityapi">Credentials</span>
				</div>
				<div class="gw-panel-body space-y-4">
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Save your UtilityAPI token (or leave blank to use server
						<code class="gw-mono">UTILITY_API_KEY</code>) and select your Consumers Energy meter
						UID.
					</p>

					<form
						method="POST"
						action="?/save_config"
						{@attach enhance(
							enhanceWithToast({
								toasts,
								key: ({ action }) => `utilityapi-${getConfigActionName(action)}`,
								pendingMessage: ({ action }) =>
									getConfigActionName(action) === 'discover_meters'
										? 'Fetching UtilityAPI meters…'
										: 'Saving UtilityAPI configuration…',
								reset: false,
								onStart: ({ action }) => {
									busyAction = getConfigActionName(action);
								},
								onFinally: () => {
									busyAction = null;
								}
							})
						)}
						class="space-y-4"
					>
						<div>
							<label for="api_token" class="gw-label">UtilityAPI Token</label>
							<input
								id="api_token"
								name="api_token"
								type="password"
								bind:value={apiToken}
								placeholder={
									data.hasSavedToken
										? '•••••••• (saved — leave blank to keep)'
										: data.hasEnvApiKey
											? 'Using server UTILITY_API_KEY (optional override)'
											: 'Paste UtilityAPI bearer token'
								}
								class="gw-input text-sm"
							/>
						</div>

						{#if data.discoveredMeters.length > 0}
							<div>
								<label for="discovered_meter_select" class="gw-label">Discovered Meters</label>
								<select
									id="discovered_meter_select"
									value={meterUid}
									onchange={(e) => {
										meterUidOverride = (e.currentTarget as HTMLSelectElement).value;
									}}
									class="gw-select text-sm"
								>
									<option value="">-- Choose a discovered meter --</option>
									{#each data.discoveredMeters as m (m.uid)}
										<option value={m.uid}>
											{m.uid} ({m.utility || 'Utility'} · {m.status || 'active'})
										</option>
									{/each}
								</select>
							</div>
						{/if}

						<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
							<div>
								<label for="meter_uid" class="gw-label">Meter UID</label>
								<input
									id="meter_uid"
									name="meter_uid"
									type="text"
									value={meterUid}
									oninput={(e) => {
										meterUidOverride = (e.currentTarget as HTMLInputElement).value;
									}}
									placeholder="e.g. 123456"
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="utility_name" class="gw-label">Utility Name</label>
								<input
									id="utility_name"
									name="utility_name"
									type="text"
									value={data.site?.utility_name || 'Consumers Energy'}
									class="gw-input text-sm"
								/>
							</div>
						</div>

						<div class="flex flex-wrap items-center gap-2 pt-1">
							<button
								type="submit"
								disabled={busyAction === 'save_config' || busyAction === 'discover_meters'}
								aria-busy={busyAction === 'save_config'}
								class="gw-btn gw-btn-primary"
							>
								{#if busyAction === 'save_config'}
									<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
									<span>Saving…</span>
								{:else}
									Save Configuration
								{/if}
							</button>
							<button
								type="submit"
								formaction="?/discover_meters"
								disabled={busyAction === 'save_config' || busyAction === 'discover_meters'}
								aria-busy={busyAction === 'discover_meters'}
								class="gw-btn gw-btn-secondary"
							>
								{#if busyAction === 'discover_meters'}
									<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
									<span>Fetching…</span>
								{:else}
									Fetch Meters from API
								{/if}
							</button>
						</div>
					</form>

					{#if data.meterUid}
						<div class="border-t border-[var(--color-border)] pt-3">
							<form
								method="POST"
								action="?/disconnect"
								{@attach enhance(
									enhanceWithToast({
										toasts,
										key: 'utilityapi-disconnect',
										pendingMessage: 'Disconnecting UtilityAPI…',
										onStart: () => (busyAction = 'disconnect'),
										onFinally: () => (busyAction = null)
									})
								)}
							>
								<button
									type="submit"
									disabled={busyAction === 'disconnect'}
									aria-busy={busyAction === 'disconnect'}
									onclick={(e) => {
										if (!confirm('Disconnect UtilityAPI meter from this site?')) e.preventDefault();
									}}
									class="gw-btn gw-btn-danger gw-btn-sm"
								>
									{#if busyAction === 'disconnect'}
										<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
										<span>Disconnecting…</span>
									{:else}
										Disconnect UtilityAPI
									{/if}
								</button>
							</form>
						</div>
					{/if}
				</div>
			</div>

			<div class="gw-panel">
				<div class="gw-panel-header">
					<h2 class="gw-h2">2. Historical Backfill &amp; Sync</h2>
					<span class="gw-badge gw-badge-neutral">Intervals</span>
				</div>
				<div class="gw-panel-body space-y-4">
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Pull paginated smart-meter intervals directly from UtilityAPI (<code class="gw-mono">
							order=earliest_first
						</code>) without waiting for webhooks.
					</p>

					<form
						method="POST"
						action="?/backfill"
						{@attach enhance(
							enhanceWithToast({
								toasts,
								key: 'utilityapi-backfill',
								pendingMessage: 'Syncing UtilityAPI intervals…',
								reset: false,
								onStart: () => (busyAction = 'backfill'),
								onFinally: () => (busyAction = null)
							})
						)}
						class="space-y-4"
					>
						<div class="gw-segmented flex-wrap" role="group" aria-label="Backfill window">
							{#each
								[
									{ id: '30d', label: 'Last 30 Days' },
									{ id: '90d', label: 'Last 90 Days' },
									{ id: '365d', label: 'Last 365 Days' },
									{ id: 'custom', label: 'Custom Range' }
								] as opt (opt.id)
							}
								<button
									type="button"
									aria-pressed={preset === opt.id}
									onclick={() => (presetOverride = opt.id)}
									class="gw-segmented-item"
								>
									{opt.label}
								</button>
							{/each}
						</div>
						<input type="hidden" name="preset" value={preset} />

						{#if preset === 'custom'}
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<div>
									<label for="start_date" class="gw-label">Start Date</label>
									<input
										id="start_date"
										name="start_date"
										type="date"
										bind:value={customStart}
										required
										class="gw-input text-sm"
									/>
								</div>
								<div>
									<label for="end_date" class="gw-label">End Date</label>
									<input
										id="end_date"
										name="end_date"
										type="date"
										bind:value={customEnd}
										class="gw-input text-sm"
									/>
								</div>
							</div>
						{/if}

						<button
							type="submit"
							disabled={!data.meterUid || busyAction === 'backfill'}
							aria-busy={busyAction === 'backfill'}
							class="gw-btn gw-btn-primary"
						>
							{#if busyAction === 'backfill'}
								<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
								<span>Syncing…</span>
							{:else}
								Sync &amp; Backfill Intervals
							{/if}
						</button>
					</form>
				</div>
			</div>
		</section>

		<!-- Daily Summary Table -->
		<section class="gw-panel">
			<div class="gw-panel-header">
				<div>
					<h2 id="utilityapi-summary-title" class="gw-h2">Recent Daily Smart Meter Summary</h2>
					<p class="text-xs text-[var(--color-ink-muted)]">
						Grouped in site timezone ({data.site?.timezone || 'America/Detroit'})
					</p>
				</div>
				<span class="gw-mono text-xs text-[var(--color-ink-faint)]">
					{data.dailySummary.length} day(s)
				</span>
			</div>

			{#if data.dailySummary.length === 0}
				<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
					No UtilityAPI intervals synced yet. Save your Meter UID and run a backfill above.
				</div>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap rounded-none border-0"
					tabindex="0"
					role="region"
					aria-labelledby="utilityapi-summary-title"
				>
					<table class="gw-table gw-table-stack">
						<thead>
							<tr>
								<th scope="col">Date</th>
								<th scope="col" class="text-right">Imported (fwd kWh)</th>
								<th scope="col" class="text-right">Exported (rev kWh)</th>
								<th scope="col" class="text-right">Net Grid (kWh)</th>
								<th scope="col" class="text-right">Intervals</th>
							</tr>
						</thead>
						<tbody>
							{#each data.dailySummary as row (row.date)}
								<tr>
									<th scope="row" class="gw-mono">{row.date}</th>
									<td
										data-label="Imported (fwd)"
										class="gw-mono text-right text-[var(--color-route-hvac)]"
									>
										{row.fwdKwh}
									</td>
									<td
										data-label="Exported (rev)"
										class="gw-mono text-right text-[var(--color-route-battery)]"
									>
										{row.revKwh}
									</td>
									<td
										data-label="Net Grid"
										class="gw-mono text-right font-semibold text-[var(--color-ink)]"
									>
										{row.netKwh}
									</td>
									<td
										data-label="Intervals"
										class="gw-mono text-right text-xs text-[var(--color-ink-faint)]"
									>
										{row.intervals}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</section>
	{/if}
</div>
