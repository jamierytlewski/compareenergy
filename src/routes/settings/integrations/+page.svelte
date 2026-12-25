<script lang="ts">
	import { enhance } from '$app/forms';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { theme, type ColorSchemePreference } from '#lib/theme.svelte.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import type { ActionData, PageProps } from './$types';

	let { data, form }: PageProps & { form?: ActionData } = $props();
	let primarySite = $derived(data.sites[0] ?? null);

	const toasts = useToasts();
	let busyAction = $state<string | null>(null);
	let busyTokenId = $state<string | null>(null);
	let tokenName = $state('');
	let copied = $state(false);

	const schemeOptions = $derived<
		ReadonlyArray<{
			value: ColorSchemePreference;
			label: string;
			hint: string;
		}>
	>([
		{
			value: 'light dark',
			label: `System (${theme.systemScheme})`,
			hint: `Matches OS preference automatically (currently ${theme.systemScheme})`
		},
		{ value: 'light', label: 'Light', hint: 'ENCOM Daylight Blueprint' },
		{ value: 'dark', label: 'Dark', hint: 'The Grid Obsidian Circuit' }
	]);

	async function copyToken(value: string) {
		try {
			await navigator.clipboard.writeText(value);
			copied = true;
			toasts.success('API token copied to clipboard.', {
				key: 'copy-token',
				persistent: false,
				durationMs: 4000
			});
			setTimeout(() => (copied = false), 2000);
		} catch {
			// clipboard unavailable
		}
	}
</script>

<svelte:head>
	<title>Integrations &amp; Preferences — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Integrations &amp; Preferences</h1>
			<p class="gw-subtitle">
				{#if primarySite}
					Site <strong class="text-[var(--color-ink)]">{primarySite.name}</strong> ({
						primarySite.timezone
					}) ·
				{/if}
				Connect meter sources, TRMNL displays, theme preference, and CLI tokens.
			</p>
		</div>
		<a href="/compare" class="gw-btn gw-btn-primary">4-Way Compare &rarr;</a>
	</header>

	{#if form?.error}
		<div class="gw-alert gw-alert-danger">{form.error}</div>
	{/if}

	{#if form?.message}
		<div class="gw-alert gw-alert-ok">{form.message}</div>
	{/if}

	{#if form?.newToken}
		<div class="gw-alert gw-alert-info flex-col items-stretch gap-3">
			<div class="flex items-center justify-between gap-2">
				<div class="text-xs font-semibold">
					New API Token Created: <span class="gw-mono">{form.newTokenName}</span>
				</div>
				<span class="gw-badge gw-badge-grid">Show Once</span>
			</div>
			<p class="text-xs text-[var(--color-ink-muted)]">
				Copy this token now for <code class="gw-mono">COMPARE_ENERGY_TOKEN</code> or your TRMNL
				Recipe Authorization header. It cannot be shown again.
			</p>
			<div class="flex flex-wrap items-center gap-2">
				<code
					class="gw-mono flex-1 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-xs text-[var(--color-ink)]"
				>
					{form.newToken}
				</code>
				<button
					type="button"
					onclick={() => copyToken(form.newToken ?? '')}
					class="gw-btn gw-btn-primary gw-btn-sm"
				>
					{copied ? 'Copied' : 'Copy Token'}
				</button>
			</div>
		</div>
	{/if}

	<!-- Display & Color Scheme Preference (3-state control per dark-mode-toggle guidance) -->
	<section class="gw-panel">
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">Display Theme</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Switch between System auto-detection, ENCOM Daylight Blueprint (Light), and The Grid
					(Dark).
				</p>
			</div>
			<span class="gw-badge gw-badge-grid capitalize">Active: {theme.resolved}</span>
		</div>
		<div class="gw-panel-body flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
			<div class="gw-segmented" role="group" aria-label="Color scheme preference">
				{#each schemeOptions as opt (opt.value)}
					<button
						type="button"
						aria-pressed={theme.preference === opt.value}
						onclick={() => theme.setPreference(opt.value)}
						class="gw-segmented-item"
					>
						{opt.label}
					</button>
				{/each}
			</div>
			<p class="text-xs text-[var(--color-ink-muted)]">
				{schemeOptions.find((o) => o.value === theme.preference)?.hint}
			</p>
		</div>
	</section>

	<!-- Connected Meter & Hardware Modules -->
	<section class="grid grid-cols-1 gap-4 md:grid-cols-2">
		<div class="gw-panel flex flex-col justify-between">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span class="gw-route-dot bg-[var(--color-brand-tesla)]" aria-hidden="true"></span>
					<h2 class="gw-h3">Tesla Powerwall</h2>
				</div>
				<span
					class="gw-badge {data.integrations.tesla.connected
						? 'gw-badge-tesla'
						: 'gw-badge-neutral'}"
				>
					{data.integrations.tesla.connected ? 'Connected' : 'Not Connected'}
				</span>
			</div>
			<div class="gw-panel-body flex flex-1 flex-col justify-between gap-4">
				<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
					{data.integrations.tesla.detail ||
						'Connect Powerwall solar, battery storage, grid CT, and home load telemetry.'}
				</p>
				<div class="flex flex-wrap gap-2">
					<a href="/tesla/sites" class="gw-btn gw-btn-primary gw-btn-sm">Manage Sites</a>
					<a href="/tesla/energy" class="gw-btn gw-btn-secondary gw-btn-sm">Sync Data</a>
				</div>
			</div>
		</div>

		<div class="gw-panel flex flex-col justify-between">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span class="gw-route-dot bg-[var(--color-brand-enphase)]" aria-hidden="true"></span>
					<h2 class="gw-h3">Enphase Solar</h2>
				</div>
				<span
					class="gw-badge {data.integrations.enphase.connected
						? 'gw-badge-enphase'
						: 'gw-badge-neutral'}"
				>
					{data.integrations.enphase.connected ? 'Connected' : 'Not Connected'}
				</span>
			</div>
			<div class="gw-panel-body flex flex-1 flex-col justify-between gap-4">
				<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
					{data.integrations.enphase.detail ||
						'Microinverter production tracking via Enphase Enlighten API v4.'}
				</p>
				<div class="flex flex-wrap gap-2">
					<a href="/enphase" class="gw-btn gw-btn-primary gw-btn-sm">Configure Enphase</a>
					<a href="/enphase/compare" class="gw-btn gw-btn-secondary gw-btn-sm">Compare</a>
				</div>
			</div>
		</div>

		<div class="gw-panel flex flex-col justify-between">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span class="gw-route-dot bg-[var(--color-brand-utilityapi)]" aria-hidden="true"></span>
					<h2 class="gw-h3">UtilityAPI Smart Meter</h2>
				</div>
				<span
					class="gw-badge {data.integrations.utilityapi.connected
						? 'gw-badge-utilityapi'
						: 'gw-badge-neutral'}"
				>
					{data.integrations.utilityapi.connected ? 'Connected' : 'Configure'}
				</span>
			</div>
			<div class="gw-panel-body flex flex-1 flex-col justify-between gap-4">
				<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
					{data.integrations.utilityapi.detail ||
						'Revenue-grade Consumers Energy intervals stored in Cloudflare D1.'}
				</p>
				<div class="flex flex-wrap gap-2">
					<a href="/integrations/utilityapi" class="gw-btn gw-btn-primary gw-btn-sm">
						{data.integrations.utilityapi.connected ? 'Manage & Backfill' : 'Connect Meter'}
					</a>
					<a href="/compare" class="gw-btn gw-btn-secondary gw-btn-sm">Compare</a>
				</div>
			</div>
		</div>

		<div class="gw-panel flex flex-col justify-between">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span class="gw-route-dot bg-[var(--color-brand-ecobee)]" aria-hidden="true"></span>
					<h2 class="gw-h3">Ecobee HVAC</h2>
				</div>
				<span
					class="gw-badge {data.integrations.ecobee.connected
						? 'gw-badge-ecobee'
						: 'gw-badge-neutral'}"
				>
					{data.integrations.ecobee.connected ? 'Connected' : 'Not Connected'}
				</span>
			</div>
			<div class="gw-panel-body flex flex-1 flex-col justify-between gap-4">
				<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
					{data.integrations.ecobee.detail ||
						'5-minute thermostat runtime, portal CSV upload, and Tesla kW calibration.'}
				</p>
				<div class="flex flex-wrap gap-2">
					<a href="/integrations/ecobee" class="gw-btn gw-btn-primary gw-btn-sm">
						{data.integrations.ecobee.connected ? 'Manage & Calibrate' : 'Connect Ecobee'}
					</a>
					<a href="/compare" class="gw-btn gw-btn-secondary gw-btn-sm">Compare</a>
				</div>
			</div>
		</div>

		<div class="gw-panel md:col-span-2">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span class="gw-route-dot bg-[var(--color-accent-text)]" aria-hidden="true"></span>
					<h2 class="gw-h3">TRMNL E-Ink Displays</h2>
				</div>
				<div class="flex items-center gap-2">
					<span
						class="gw-badge {data.integrations.trmnl.connected
							? 'gw-badge-ok'
							: 'gw-badge-neutral'}"
					>
						{data.integrations.trmnl.devices.length} Linked
					</span>
					<a href="/trmnl/settings" class="gw-btn gw-btn-secondary gw-btn-sm">Settings</a>
				</div>
			</div>
			<div class="gw-panel-body">
				{#if data.integrations.trmnl.devices.length === 0}
					<p class="text-xs text-[var(--color-ink-muted)]">
						No TRMNL devices linked to your account yet. Open your TRMNL plugin settings URL with
						<code class="gw-mono">?uuid=...</code> while signed in to link it.
					</p>
				{:else}
					<ul class="divide-y divide-[var(--color-border)] text-xs">
						{#each data.integrations.trmnl.devices as device (device.id)}
							<li class="flex items-center justify-between gap-3 py-2.5">
								<div class="flex items-center gap-2">
									<span class="gw-mono font-semibold text-[var(--color-ink)]">{device.uuid}</span>
									<span class="gw-badge gw-badge-neutral">{device.view_mode}</span>
								</div>
								<a
									href={`/trmnl/settings?uuid=${encodeURIComponent(device.uuid || '')}`}
									class="inline-flex min-h-9 items-center px-2 font-semibold text-[var(--color-accent-text)] hover:underline"
								>
									Configure <span aria-hidden="true">&rarr;</span>
								</a>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</div>
	</section>

	<!-- API Tokens -->
	<section class="gw-panel">
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">API Tokens (Bun TUI &amp; CLI)</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Generate bearer tokens (<code class="gw-mono">ce_...</code>) stored as SHA-256 hashes in
					D1.
				</p>
			</div>
			<span class="gw-badge gw-badge-neutral">{data.apiTokens.length} Active</span>
		</div>

		<div class="gw-panel-body space-y-5">
			<form
				method="POST"
				action="?/create_token"
				{@attach enhance(
					enhanceWithToast({
						toasts,
						key: 'integrations-create-token',
						pendingMessage: 'Generating API token…',
						reset: true,
						successMessage: (resultData) =>
							typeof resultData.message === 'string'
								? resultData.message
								: 'API token created. Copy it from the banner at the top of the page.',
						onStart: () => (busyAction = 'create_token'),
						onResult: (result) => {
							if (result.type === 'success') {
								tokenName = '';
							}
						},
						onFinally: () => (busyAction = null)
					})
				)}
				class="flex flex-col gap-3 sm:flex-row"
			>
				<label for="api-token-name" class="sr-only">API token name</label>
				<input
					id="api-token-name"
					type="text"
					name="name"
					bind:value={tokenName}
					placeholder="e.g. MacBook TUI"
					required
					class="gw-input flex-1 text-sm"
				/>
				<button
					type="submit"
					disabled={busyAction === 'create_token'}
					aria-busy={busyAction === 'create_token'}
					class="gw-btn gw-btn-primary"
				>
					{#if busyAction === 'create_token'}
						<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
						<span>Generating…</span>
					{:else}
						Generate Token
					{/if}
				</button>
			</form>

			{#if data.apiTokens.length > 0}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="gw-table-wrap" tabindex="0" role="region" aria-label="Issued API tokens">
					<table class="gw-table gw-table-stack">
						<thead>
							<tr>
								<th scope="col">Name</th>
								<th scope="col">Created</th>
								<th scope="col">Last Used</th>
								<th scope="col" class="text-right">Action</th>
							</tr>
						</thead>
						<tbody>
							{#each data.apiTokens as token (token.id)}
								<tr>
									<th scope="row">{token.name}</th>
									<td data-label="Created" class="gw-mono text-xs text-[var(--color-ink-muted)]">
										{new Date(token.created_at).toLocaleDateString()}
									</td>
									<td data-label="Last Used" class="gw-mono text-xs text-[var(--color-ink-muted)]">
										{token.last_used_at ? new Date(token.last_used_at).toLocaleString() : 'Never'}
									</td>
									<td data-label="Action" class="text-right">
										<form
											method="POST"
											action="?/revoke_token"
											{@attach enhance(
												enhanceWithToast({
													toasts,
													key: `integrations-revoke-${token.id}`,
													pendingMessage: `Revoking token ${token.name}…`,
													onStart: () => (busyTokenId = token.id),
													onFinally: () => {
														if (busyTokenId === token.id) busyTokenId = null;
													}
												})
											)}
											class="inline"
										>
											<input type="hidden" name="token_id" value={token.id} />
											<button
												type="submit"
												disabled={busyTokenId === token.id}
												aria-busy={busyTokenId === token.id}
												aria-label={`Revoke API token ${token.name}`}
												class="gw-btn gw-btn-danger gw-btn-sm"
											>
												{#if busyTokenId === token.id}
													<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
													<span>Revoking…</span>
												{:else}
													Revoke
												{/if}
											</button>
										</form>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</div>
	</section>
</div>
