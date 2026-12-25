<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import type { ActionData, PageProps, SubmitFunction } from './$types';

	let { data, form }: PageProps & { form?: ActionData } = $props();

	const toasts = useToasts();
	let apiKey = $state('');
	let backfillDaysOverride = $state<string | null>(null);
	let backfillDays = $derived(backfillDaysOverride ?? '30');
	let auxIsGasOverride = $state<boolean | null>(null);
	let auxIsGas = $derived(auxIsGasOverride ?? data.profile.aux_is_gas === 1);
	let busyAction = $state<string | null>(null);

	const pendingMessages: Record<string, string> = {
		request_pin: 'Generating Ecobee PIN…',
		verify_pin: 'Completing Ecobee authorization…',
		select_thermostat: 'Saving thermostat selection…',
		disconnect: 'Disconnecting Ecobee cloud…',
		upload_csv: 'Importing Ecobee CSV…',
		auto_calibrate: 'Auto-calibrating HVAC stages from Tesla load…',
		save_profile: 'Saving HVAC profile & recalculating kWh…'
	};

	function enhanceAction(actionName: string, options: { reset?: boolean } = {}): SubmitFunction {
		return enhanceWithToast({
			toasts,
			key: `ecobee-${actionName}`,
			pendingMessage: pendingMessages[actionName] ?? 'Saving changes…',
			reset: options.reset ?? true,
			onStart: () => {
				busyAction = actionName;
			},
			onResult: () => {
				if (actionName === 'save_profile' || actionName === 'auto_calibrate') {
					auxIsGasOverride = null;
				}
			},
			onFinally: () => {
				busyAction = null;
			}
		});
	}

	type BackfillStatus = {
		state: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
		done: number;
		total: number;
		synced: number;
		message: string;
	};
	let backfill = $state<BackfillStatus>({
		state: 'idle',
		done: 0,
		total: 0,
		synced: 0,
		message: ''
	});
	let cancelRequested = false;
	let backfillAbortController: AbortController | null = null;

	$effect(() => {
		return () => {
			cancelRequested = true;
			backfillAbortController?.abort();
			backfillAbortController = null;
		};
	});

	function isoDay(d: Date) {
		return d.toISOString().slice(0, 10);
	}

	function buildChunks(days: number) {
		const end = new Date(`${new Date().toLocaleDateString('en-CA')}T00:00:00Z`);
		const start = new Date(end);
		start.setUTCDate(start.getUTCDate() - days);
		const chunks: { startDate: string; endDate: string }[] = [];
		const cursor = new Date(start);
		while (cursor <= end) {
			const chunkEnd = new Date(cursor);
			chunkEnd.setUTCDate(chunkEnd.getUTCDate() + 30);
			if (chunkEnd > end) chunkEnd.setTime(end.getTime());
			chunks.push({ startDate: isoDay(cursor), endDate: isoDay(chunkEnd) });
			cursor.setTime(chunkEnd.getTime());
			cursor.setUTCDate(cursor.getUTCDate() + 1);
		}
		return chunks;
	}

	function notify(title: string, body: string) {
		if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
			new Notification(title, { body });
		}
	}

	async function startBackfill(event: SubmitEvent) {
		event.preventDefault();
		if (backfill.state === 'running') return;

		if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
			void Notification.requestPermission();
		}

		const chunks = buildChunks(Math.min(3650, Math.max(1, Number(backfillDays) || 30)));
		cancelRequested = false;
		const controller = new AbortController();
		backfillAbortController = controller;
		backfill = { state: 'running', done: 0, total: chunks.length, synced: 0, message: '' };

		try {
			for (const chunk of chunks) {
				if (cancelRequested || controller.signal.aborted) {
					backfill.state = 'cancelled';
					backfill.message = `Cancelled after ${backfill.done}/${backfill.total} chunks (${backfill.synced} intervals saved).`;
					if (backfill.synced > 0 && !controller.signal.aborted) {
						await invalidateAll();
					}
					return;
				}
				try {
					const res = await fetch('/api/ecobee/backfill', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(chunk),
						signal: controller.signal
					});
					const payload = (await res.json().catch(() => ({}))) as {
						syncedCount?: number;
						error?: string;
					};
					if (!res.ok) throw new Error(payload.error ?? `Request failed (${res.status})`);
					backfill.synced += payload.syncedCount ?? 0;
					backfill.done += 1;
				} catch (err) {
					if (controller.signal.aborted || cancelRequested) {
						backfill.state = 'cancelled';
						backfill.message = `Cancelled after ${backfill.done}/${backfill.total} chunks (${backfill.synced} intervals saved).`;
						return;
					}
					const msg = err instanceof Error ? err.message : 'Backfill failed.';
					backfill.state = 'error';
					backfill.message = `Stopped at ${chunk.startDate}..${chunk.endDate}: ${msg}`;
					toasts.error(backfill.message, { key: 'ecobee-backfill' });
					notify('Ecobee backfill stopped', backfill.message);
					if (backfill.synced > 0) {
						await invalidateAll();
					}
					return;
				}
			}

			if (controller.signal.aborted || cancelRequested) {
				backfill.state = 'cancelled';
				return;
			}
			backfill.state = 'done';
			backfill.message = `Backfill complete: ${backfill.synced} intervals saved across ${backfill.total} chunks.`;
			toasts.success(backfill.message, { key: 'ecobee-backfill' });
			notify('Ecobee backfill complete', backfill.message);
			await invalidateAll();
		} finally {
			if (backfillAbortController === controller) {
				backfillAbortController = null;
			}
		}
	}
</script>

<svelte:head>
	<title>Ecobee HVAC Integration — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Ecobee HVAC Integration</h1>
			<p class="gw-subtitle">
				Track 5-minute heating, cooling, fan runtime, and auto-calibrate stage kW against Tesla home
				load.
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
					Sign in with your household account to pair Ecobee or upload thermostat runtime CSV data.
				</p>
				<a href="/login?redirect=/integrations/ecobee" class="gw-btn gw-btn-primary">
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
					<span>Cloud Status</span>
					<span
						class="gw-route-dot {data.connected
							? 'bg-[var(--color-brand-ecobee)]'
							: 'bg-[var(--color-ink-faint)]'}"
						aria-hidden="true"
					></span>
				</div>
				<div>
					<span class="gw-badge {data.connected ? 'gw-badge-ecobee' : 'gw-badge-neutral'}">
						{data.connected ? 'Connected' : 'CSV / Disconnected'}
					</span>
				</div>
				<p class="gw-kpi-meta gw-mono">Thermostat: {data.thermostatId || 'None selected'}</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">5-Min Intervals</div>
				<div class="gw-kpi-value">{data.stats.intervalCount.toLocaleString()}</div>
				<p class="gw-kpi-meta">Stored in Cloudflare D1</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">Estimated HVAC Load</div>
				<div class="gw-kpi-value text-[var(--color-brand-ecobee)]">
					{data.stats.totalEstimatedKwh.toLocaleString()} <span class="gw-kpi-unit">kWh</span>
				</div>
				<p class="gw-kpi-meta">Across stored history</p>
			</div>

			<div class="gw-kpi-cell">
				<div class="gw-kpi-label">Coverage</div>
				<div class="gw-mono mt-1 text-xs font-semibold text-[var(--color-ink)]">
					{data.stats.earliestTimestamp ? data.stats.earliestTimestamp.slice(0, 10) : '—'}
					<span class="mx-1 text-[var(--color-ink-faint)]">&rarr;</span>
					{data.stats.latestTimestamp ? data.stats.latestTimestamp.slice(0, 10) : '—'}
				</div>
				<p class="gw-kpi-meta">
					Last sync: {data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString() : 'Never'}
				</p>
			</div>
		</section>

		<section class="grid grid-cols-1 gap-6 lg:grid-cols-2">
			<!-- PIN Pairing & Cloud / CSV Ingestion -->
			<div class="gw-panel">
				<div class="gw-panel-header">
					<h2 class="gw-h2">1. Ecobee PIN Pairing &amp; CSV Import</h2>
					<span class="gw-badge gw-badge-ecobee">Ingestion</span>
				</div>
				<div class="gw-panel-body space-y-5">
					<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
						Uses Ecobee PIN authorization (<code class="gw-mono">smartRead</code>) and chunked
						&le;31-day <code class="gw-mono">runtimeReport</code> calls up to 10 years back (Ecobee
						may have purged older data).
					</p>

					{#if !data.connected}
						<form
							method="POST"
							action="?/request_pin"
							{@attach enhance(enhanceAction('request_pin', { reset: false }))}
							class="space-y-3"
						>
							<div>
								<label for="api_key" class="gw-label">Ecobee Developer API Key</label>
								<input
									id="api_key"
									name="api_key"
									type="password"
									bind:value={apiKey}
									placeholder={
										data.hasEnvApiKey
											? 'Using server ECOBEE_API_KEY (optional override)'
											: 'Paste your Ecobee app API key'
									}
									class="gw-input text-sm"
								/>
							</div>
							<button
								type="submit"
								disabled={busyAction === 'request_pin'}
								class="gw-btn gw-btn-primary"
							>
								{busyAction === 'request_pin' ? 'Generating PIN…' : 'Generate Ecobee PIN'}
							</button>
						</form>

						{#if form?.pinData}
							<div class="gw-alert gw-alert-ok flex-col items-start gap-3">
								<div class="text-xs font-semibold">
									Enter this PIN in Ecobee.com &rarr; My Apps &rarr; Add Application:
								</div>
								<div class="gw-mono text-2xl font-bold tracking-widest text-[var(--color-ink)]">
									{form.pinData.ecobeePin}
								</div>
								<form
									method="POST"
									action="?/verify_pin"
									{@attach enhance(enhanceAction('verify_pin'))}
								>
									<input type="hidden" name="auth_code" value={form.pinData.code} />
									<input type="hidden" name="api_key" value={apiKey} />
									<button
										type="submit"
										disabled={busyAction === 'verify_pin'}
										class="gw-btn gw-btn-primary gw-btn-sm"
									>
										{busyAction === 'verify_pin' ? 'Authorizing…' : 'Complete Authorization →'}
									</button>
								</form>
							</div>
						{/if}
					{:else}
						{#if data.thermostats.length > 0}
							<form
								method="POST"
								action="?/select_thermostat"
								{@attach enhance(enhanceAction('select_thermostat', { reset: false }))}
								class="flex items-end gap-3"
							>
								<div class="flex-1">
									<label for="thermostat_id" class="gw-label">Active Thermostat</label>
									<select
										id="thermostat_id"
										name="thermostat_id"
										value={data.thermostatId}
										class="gw-select text-sm"
									>
										{#each data.thermostats as t (t.identifier)}
											<option value={t.identifier}>{t.name} ({t.identifier})</option>
										{/each}
									</select>
								</div>
								<button
									type="submit"
									disabled={busyAction === 'select_thermostat'}
									class="gw-btn gw-btn-secondary"
								>
									{busyAction === 'select_thermostat' ? 'Saving…' : 'Save'}
								</button>
							</form>
						{/if}

						<form
							method="POST"
							action="?/backfill"
							onsubmit={startBackfill}
							class="space-y-3 border-t border-[var(--color-border)] pt-4"
						>
							<label for="ecobee-backfill-days" class="gw-label">
								Historical <code class="gw-mono">runtimeReport</code> Backfill (&le;31-Day Chunks)
							</label>
							<div class="flex flex-wrap items-center gap-2">
								<select
									id="ecobee-backfill-days"
									name="days"
									value={backfillDays}
									onchange={(e) => {
										backfillDaysOverride = (e.currentTarget as HTMLSelectElement).value;
									}}
									class="gw-select min-w-[210px] flex-1 text-sm"
								>
									<option value="30">Past 30 Days (1 chunk)</option>
									<option value="180">Past 180 Days (~6 chunks)</option>
									<option value="365">Past 365 Days (~12 chunks)</option>
									<option value="540">Past 540 Days / 18 Months (~18 chunks)</option>
									<option value="730">Past 2 Years (~24 chunks)</option>
									<option value="1095">Past 3 Years (~36 chunks)</option>
									<option value="1460">Past 4 Years (~48 chunks)</option>
									<option value="2400">Back to May 2020 (~78 chunks)</option>
									<option value="3000">Back to Nov 2018 (~97 chunks)</option>
								</select>
								<button
									type="submit"
									class="gw-btn gw-btn-primary"
									disabled={backfill.state === 'running'}
								>
									{backfill.state === 'running' ? 'Running…' : 'Run Backfill'}
								</button>
								{#if backfill.state === 'running'}
									<button
										type="button"
										class="gw-btn gw-btn-secondary"
										onclick={() => (cancelRequested = true)}
									>
										Cancel
									</button>
								{/if}
							</div>
							{#if backfill.state !== 'idle'}
								<div
									role={backfill.state === 'error' ? 'alert' : 'status'}
									aria-live="polite"
									class="space-y-1 text-xs"
								>
									<progress class="w-full" value={backfill.done} max={backfill.total}></progress>
									<div>
										{#if backfill.state === 'running'}
											Chunk {backfill.done}/{backfill.total} · {backfill.synced} intervals saved.
											Keep this page open while backfilling completes.
										{:else}
											{backfill.message}
										{/if}
									</div>
								</div>
							{/if}
						</form>

						<form
							method="POST"
							action="?/disconnect"
							{@attach enhance(enhanceAction('disconnect'))}
							class="border-t border-[var(--color-border)] pt-3"
						>
							<button
								type="submit"
								disabled={busyAction === 'disconnect'}
								onclick={(e) => {
									if (!confirm('Disconnect Ecobee cloud token?')) e.preventDefault();
								}}
								class="gw-btn gw-btn-danger gw-btn-sm"
							>
								{busyAction === 'disconnect' ? 'Disconnecting…' : 'Disconnect Ecobee Cloud'}
							</button>
						</form>
					{/if}

					<div class="border-t border-[var(--color-border)] pt-4">
						<h3 class="gw-h3">Zero-API-Key CSV Upload</h3>
						<p class="mt-1 text-xs text-[var(--color-ink-muted)]">
							Export runtime data from
							<code class="gw-mono">
								ecobee.com &rarr; Home IQ &rarr; System Monitor &rarr; Download Data
							</code>
							and upload below.
						</p>
						<form
							method="POST"
							action="?/upload_csv"
							enctype="multipart/form-data"
							{@attach enhance(enhanceAction('upload_csv'))}
							class="mt-3 space-y-3"
						>
							<div>
								<label for="ecobee-csv-file" class="gw-label">Ecobee Runtime CSV File</label>
								<input
									id="ecobee-csv-file"
									type="file"
									name="csv_file"
									accept=".csv,text/csv"
									required
									class="block w-full text-xs text-[var(--color-ink-muted)]"
								/>
							</div>
							<button
								type="submit"
								disabled={busyAction === 'upload_csv'}
								class="gw-btn gw-btn-secondary gw-btn-sm"
							>
								{busyAction === 'upload_csv' ? 'Importing…' : 'Import Ecobee CSV'}
							</button>
						</form>
					</div>
				</div>
			</div>

			<!-- HVAC Equipment Profile & Tesla Auto-Calibration -->
			<div class="gw-panel">
				<div class="gw-panel-header">
					<div>
						<h2 class="gw-h2">2. HVAC Equipment kW Profile</h2>
						<p class="text-xs text-[var(--color-ink-muted)]">
							Converts runtime seconds into kWh across stored SQL history.
						</p>
					</div>
					{#if data.site?.tesla_site_id}
						<form
							method="POST"
							action="?/auto_calibrate"
							{@attach enhance(enhanceAction('auto_calibrate', { reset: false }))}
						>
							<button
								type="submit"
								disabled={busyAction === 'auto_calibrate'}
								aria-busy={busyAction === 'auto_calibrate'}
								class="gw-btn gw-btn-primary gw-btn-sm"
							>
								{#if busyAction === 'auto_calibrate'}
									<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
									<span>Calibrating…</span>
								{:else}
									Auto-Calibrate from Tesla
								{/if}
							</button>
						</form>
					{/if}
				</div>

				<div class="gw-panel-body space-y-5">
					{#if form?.calibration}
						<div class="gw-alert gw-alert-ok flex-col items-start text-xs">
							<div class="font-semibold">
								Calibration Result ({form.calibration.matchedIntervals} matched intervals ·
								{form.calibration.overallConfidence} confidence)
							</div>
							<ul class="mt-1 grid w-full grid-cols-2 gap-1.5 text-[var(--color-ink-muted)]">
								<li>
									Cool Stage 1:
									<strong class="gw-mono text-[var(--color-ink)]">
										{form.calibration.stages.cool_stage1.kw ?? '—'} kW
									</strong>
									({form.calibration.stages.cool_stage1.samples} samples,
									{form.calibration.stages.cool_stage1.confidence})
								</li>
								<li>
									Cool Stage 2:
									<strong class="gw-mono text-[var(--color-ink)]">
										{form.calibration.stages.cool_stage2.kw ?? '—'} kW
									</strong>
									({form.calibration.stages.cool_stage2.samples} samples,
									{form.calibration.stages.cool_stage2.confidence})
								</li>
								<li>
									Heat Stage 1:
									<strong class="gw-mono text-[var(--color-ink)]">
										{form.calibration.stages.heat_stage1.kw ?? '—'} kW
									</strong>
									({form.calibration.stages.heat_stage1.samples} samples,
									{form.calibration.stages.heat_stage1.confidence})
								</li>
								<li>
									Blower Fan:
									<strong class="gw-mono text-[var(--color-ink)]">
										{form.calibration.stages.fan.kw ?? '—'} kW
									</strong>
									({form.calibration.stages.fan.samples} samples,
									{form.calibration.stages.fan.confidence})
								</li>
							</ul>
						</div>
					{/if}

					<form
						method="POST"
						action="?/save_profile"
						{@attach enhance(enhanceAction('save_profile', { reset: false }))}
						class="space-y-4"
					>
						<div class="grid grid-cols-2 gap-4">
							<div>
								<label for="cool_stage1_kw" class="gw-label">Cool Stage 1 (kW)</label>
								<input
									id="cool_stage1_kw"
									name="cool_stage1_kw"
									type="number"
									step="0.05"
									min="0"
									value={data.profile.cool_stage1_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="cool_stage2_kw" class="gw-label">Cool Stage 2 (kW)</label>
								<input
									id="cool_stage2_kw"
									name="cool_stage2_kw"
									type="number"
									step="0.05"
									min="0"
									value={data.profile.cool_stage2_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="heat_stage1_kw" class="gw-label">Heat Stage 1 (kW)</label>
								<input
									id="heat_stage1_kw"
									name="heat_stage1_kw"
									type="number"
									step="0.05"
									min="0"
									value={data.profile.heat_stage1_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="heat_stage2_kw" class="gw-label">Heat Stage 2 (kW)</label>
								<input
									id="heat_stage2_kw"
									name="heat_stage2_kw"
									type="number"
									step="0.05"
									min="0"
									value={data.profile.heat_stage2_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="fan_kw" class="gw-label">Blower Fan (kW)</label>
								<input
									id="fan_kw"
									name="fan_kw"
									type="number"
									step="0.05"
									min="0"
									value={data.profile.fan_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
							<div>
								<label for="aux_electric_kw" class="gw-label">Aux Electric Strip (kW)</label>
								<input
									id="aux_electric_kw"
									name="aux_electric_kw"
									type="number"
									step="0.1"
									min="0"
									disabled={auxIsGas}
									value={data.profile.aux_electric_kw}
									class="gw-input gw-mono text-sm"
								/>
							</div>
						</div>

						<label
							class="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--color-ink-muted)]"
						>
							<input
								type="checkbox"
								name="aux_is_gas"
								value="1"
								checked={auxIsGas}
								onchange={(e) => {
									auxIsGasOverride = (e.currentTarget as HTMLInputElement).checked;
								}}
								class="h-4 w-4"
							/>
							Aux heat is Gas Furnace (counts blower fan kW only, 0 kW electric burner)
						</label>

						<button
							type="submit"
							disabled={busyAction === 'save_profile'}
							aria-busy={busyAction === 'save_profile'}
							class="gw-btn gw-btn-primary"
						>
							{#if busyAction === 'save_profile'}
								<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
								<span>Saving…</span>
							{:else}
								Save Profile &amp; Recalculate kWh
							{/if}
						</button>
					</form>
				</div>
			</div>
		</section>

		<!-- Recent Daily HVAC Summary -->
		<section class="gw-panel">
			<div class="gw-panel-header">
				<h2 id="ecobee-summary-title" class="gw-h2">Recent Daily HVAC Runtime &amp; Load</h2>
				<span class="gw-mono text-xs text-[var(--color-ink-faint)]">
					{data.dailySummary.length} day(s)
				</span>
			</div>

			{#if data.dailySummary.length === 0}
				<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
					No Ecobee runtime intervals stored yet. Pair via PIN or upload a CSV export above.
				</div>
			{:else}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap rounded-none border-0"
					tabindex="0"
					role="region"
					aria-labelledby="ecobee-summary-title"
				>
					<table class="gw-table gw-table-stack">
						<thead>
							<tr>
								<th scope="col">Date</th>
								<th scope="col" class="text-right">Est. HVAC (kWh)</th>
								<th scope="col" class="text-right">Cool (min)</th>
								<th scope="col" class="text-right">Heat (min)</th>
								<th scope="col" class="text-right">Fan (min)</th>
								<th scope="col" class="text-right">Avg Outdoor (°F)</th>
							</tr>
						</thead>
						<tbody>
							{#each data.dailySummary as row (row.date)}
								<tr>
									<th scope="row" class="gw-mono">{row.date}</th>
									<td
										data-label="Est. HVAC (kWh)"
										class="gw-mono text-right font-semibold text-[var(--color-route-hvac)]"
									>
										{row.estimatedKwh}
									</td>
									<td
										data-label="Cool (min)"
										class="gw-mono text-right text-[var(--color-route-grid)]"
									>
										{row.coolMinutes}
									</td>
									<td
										data-label="Heat (min)"
										class="gw-mono text-right text-[var(--color-route-solar)]"
									>
										{row.heatMinutes}
									</td>
									<td
										data-label="Fan (min)"
										class="gw-mono text-right text-[var(--color-ink-muted)]"
									>
										{row.fanMinutes}
									</td>
									<td
										data-label="Outdoor (°F)"
										class="gw-mono text-right text-[var(--color-ink-muted)]"
									>
										{row.avgOutdoorTempF !== null ? `${row.avgOutdoorTempF}°F` : '—'}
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
