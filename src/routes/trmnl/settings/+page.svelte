<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const toasts = useToasts();
	let busyAction = $state<string | null>(null);

	let selectedViewMode = $derived(data.device?.view_mode ?? 'powerwall');
	let instanceLabel = $derived(data.device?.instance_label ?? data.defaultInstanceLabel);

	const uuid = $derived(page.url.searchParams.get('uuid') ?? data.device?.uuid ?? null);
	const teslaAuthUrl = $derived(
		uuid ? `/tesla/connect?trmnl_uuid=${encodeURIComponent(uuid)}` : '/tesla/connect'
	);
	const teslaListUrl = $derived(
		uuid ? `${resolve('/tesla/list')}?uuid=${encodeURIComponent(uuid)}` : resolve('/tesla/list')
	);

	const recipeEndpoint = $derived(`${page.url.origin}/api/trmnl/data`);

	const viewModes = [
		{
			id: 'powerwall',
			title: 'Classic Powerwall',
			description: 'Solar produced, battery percentage, home load, and grid import/export.'
		},
		{
			id: 'solar_compare',
			title: 'Solar Compare: Tesla vs Enphase',
			description: 'Compare Enphase microinverters against Tesla Powerwall CT measurements.'
		},
		{
			id: 'savings',
			title: 'Monthly Savings & Payback',
			description: 'Cumulative solar savings, system payoff percentage, and break-even forecast.'
		}
	] as const;
</script>

<svelte:head>
	<title>TRMNL E-Ink Display — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">TRMNL E-Ink Display</h1>
			<p class="gw-subtitle">
				Configure your e-ink telemetry view mode, instance label, and connected Powerwall site.
			</p>
		</div>
		<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Back to Integrations</a>
	</header>

	{#if form?.error}
		<div class="gw-alert gw-alert-danger">{form.error}</div>
	{/if}

	{#if form?.message}
		<div class="gw-alert gw-alert-ok">{form.message}</div>
	{/if}

	{#if data.linkedDevices && data.linkedDevices.length > 1}
		<div class="flex flex-wrap items-center gap-2">
			<span class="text-xs font-semibold text-[var(--color-ink-muted)]">Linked Displays:</span>
			{#each data.linkedDevices as d (d.id)}
				{#if d.uuid}
					<a
						href={`/trmnl/settings?uuid=${encodeURIComponent(d.uuid)}`}
						class="gw-badge {uuid === d.uuid ? 'gw-badge-grid' : 'gw-badge-neutral'} gw-mono"
					>
						{d.instance_label || d.uuid.slice(0, 8)}
					</a>
				{/if}
			{/each}
		</div>
	{/if}

	{#if data.requiresAuth}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Sign In Required</h2>
				<span class="gw-badge gw-badge-warn">Auth</span>
			</div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Sign in with your CompareEnergy account to claim and configure this TRMNL display.
				</p>
				<a href={data.loginUrl || resolve('/login')} class="gw-btn gw-btn-primary">
					Sign In to Continue
				</a>
			</div>
		</section>
	{:else if data.pendingClaim}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">Claim TRMNL Display</h2>
				<span class="gw-badge gw-badge-warn">Confirmation Required</span>
			</div>
			<div class="gw-panel-body space-y-4">
				<p class="text-sm text-[var(--color-ink-muted)]">
					Link TRMNL display <code class="gw-mono">{data.pendingClaim.uuid}</code> to your
					CompareEnergy account (<span class="font-medium text-[var(--color-ink)]">
						{data.signedInEmail}
					</span>).
				</p>
				<form
					method="POST"
					action="?/claim_device"
					{@attach enhance(
						enhanceWithToast({
							toasts,
							key: 'trmnl-claim-device',
							pendingMessage: 'Claiming TRMNL display…',
							redirectMessage: 'TRMNL display claimed and linked to your account.',
							onStart: () => (busyAction = 'claim_device'),
							onFinally: () => (busyAction = null)
						})
					)}
					class="flex flex-wrap items-center gap-3"
				>
					<input type="hidden" name="uuid" value={data.pendingClaim.uuid} />
					{#if data.pendingClaim.jwt}
						<input type="hidden" name="jwt" value={data.pendingClaim.jwt} />
					{/if}
					<button
						type="submit"
						disabled={busyAction === 'claim_device'}
						aria-busy={busyAction === 'claim_device'}
						class="gw-btn gw-btn-primary"
					>
						{#if busyAction === 'claim_device'}
							<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
							<span>Claiming…</span>
						{:else}
							Claim &amp; Link Display
						{/if}
					</button>
					<a href="/settings/integrations" class="gw-btn gw-btn-secondary">Cancel</a>
				</form>
			</div>
		</section>
	{:else if !data.device}
		{#if data.jwtError}
			<div role="alert" class="gw-alert gw-alert-danger">{data.jwtError}</div>
		{:else}
			<div class="gw-alert gw-alert-warn">
				<div>
					{#if uuid}
						No TRMNL device found for UUID <code class="gw-mono">{uuid}</code>. Reinstall the
						CompareEnergy plugin from your TRMNL dashboard to provision this device, or use the
						TRMNL Recipe Polling API below.
					{:else}
						No TRMNL device UUID was provided in the URL. Open this page from your TRMNL plugin
						settings (<code class="gw-mono">?uuid=...</code>) to configure a managed device, or use
						the TRMNL Recipe Polling Endpoint below.
					{/if}
				</div>
			</div>
		{/if}
	{:else}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">1. Tesla Powerwall Connection</h2>
				<span class="gw-badge {data.device.energy_site_id ? 'gw-badge-tesla' : 'gw-badge-warn'}">
					{data.device.energy_site_id ? 'Streaming' : 'Pending'}
				</span>
			</div>
			<div class="gw-panel-body">
				{#if uuid && !data.device.hasTeslaToken}
					{#if data.hasTeslaClientId}
						<a href={teslaAuthUrl} class="gw-btn gw-btn-primary">Connect Tesla Account</a>
					{:else}
						<div class="gw-alert gw-alert-warn text-xs">
							Tesla OAuth Client ID (<code class="gw-mono">CLIENT_ID</code>) is not configured on
							this server.
						</div>
					{/if}
				{:else if !data.device.energy_site_id}
					<p class="text-sm text-[var(--color-ink-muted)]">
						Tesla connected, but no Energy Site ID is selected yet.
					</p>
					<a href={teslaListUrl} class="gw-btn gw-btn-primary mt-3">Select Tesla Energy Site</a>
				{:else}
					<div class="flex flex-wrap items-center justify-between gap-2 text-sm">
						<span class="font-medium text-[var(--color-status-ok)]">
							Streaming from Tesla Site <code class="gw-mono">{data.device.energy_site_id}</code>
						</span>
						<a
							href={teslaListUrl}
							class="inline-flex min-h-9 items-center px-2 text-xs font-semibold text-[var(--color-accent-text)] hover:underline"
						>
							Change Site <span aria-hidden="true">&rarr;</span>
						</a>
					</div>
				{/if}
			</div>
		</section>

		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 class="gw-h2">2. Display View Mode &amp; Label</h2>
			</div>
			<div class="gw-panel-body">
				<form
					method="POST"
					action={uuid ? `?/save_settings&uuid=${encodeURIComponent(uuid)}` : '?/save_settings'}
					{@attach enhance(
						enhanceWithToast({
							toasts,
							key: 'trmnl-save-settings',
							pendingMessage: 'Saving TRMNL display settings…',
							reset: false,
							onStart: () => (busyAction = 'save_settings'),
							onFinally: () => (busyAction = null)
						})
					)}
					class="space-y-5"
				>
					<input type="hidden" name="uuid" value={uuid ?? ''} />

					<fieldset class="grid grid-cols-1 gap-3">
						<legend class="gw-label">Display View Mode</legend>
						{#each viewModes as mode (mode.id)}
							<label
								class="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border p-4 transition {selectedViewMode ===
								mode.id
									? 'border-[var(--color-accent-text)] bg-[var(--color-accent-tint)]'
									: 'border-[var(--color-border)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-border-strong)]'}"
							>
								<input
									type="radio"
									name="view_mode"
									value={mode.id}
									checked={selectedViewMode === mode.id}
									onchange={() => (selectedViewMode = mode.id)}
									class="mt-1 h-4 w-4"
								/>
								<div>
									<div class="text-sm font-semibold text-[var(--color-ink)]">{mode.title}</div>
									<div class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
										{mode.description}
									</div>
								</div>
							</label>
						{/each}
					</fieldset>

					<div>
						<label for="instance_label" class="gw-label">Title Bar Instance Label</label>
						<input
							id="instance_label"
							name="instance_label"
							type="text"
							value={instanceLabel}
							oninput={(e) => (instanceLabel = e.currentTarget.value)}
							placeholder={data.defaultInstanceLabel}
							aria-describedby="instance-label-help"
							class="gw-input text-sm"
						/>
						<p id="instance-label-help" class="mt-1 text-xs text-[var(--color-ink-faint)]">
							Displayed on the bottom-right footer of your TRMNL e-ink display.
						</p>
					</div>

					<button
						type="submit"
						disabled={busyAction === 'save_settings'}
						aria-busy={busyAction === 'save_settings'}
						class="gw-btn gw-btn-primary"
					>
						{#if busyAction === 'save_settings'}
							<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
							<span>Saving…</span>
						{:else}
							Save Display Settings
						{/if}
					</button>
				</form>
			</div>
		</section>
	{/if}

	<section class="gw-panel">
		<div class="gw-panel-header">
			<h2 class="gw-h2">TRMNL Recipe Polling Endpoint</h2>
			<span class="gw-badge gw-badge-grid">Self-Hosted Strategy</span>
		</div>
		<div class="gw-panel-body space-y-3">
			<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
				Point a TRMNL Private Plugin or Recipe Polling URL at your CompareEnergy instance and
				authenticate with a <code class="gw-mono">ce_...</code> Bearer token generated in
				Integrations:
			</p>
			<div
				class="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 font-mono text-xs text-[var(--color-ink)]"
			>
				<div>
					<span class="text-[var(--color-accent-text)]">GET</span>
					{recipeEndpoint}?range=7d
				</div>
				<div>
					<span class="text-[var(--color-accent-text)]">Authorization:</span> Bearer
					ce_&lt;your_api_token&gt;
				</div>
			</div>
			<div>
				<a href={resolve('/settings/integrations')} class="gw-btn gw-btn-secondary gw-btn-sm">
					Generate API Token in Integrations
				</a>
			</div>
		</div>
	</section>
</div>
