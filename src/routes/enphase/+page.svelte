<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { enhanceWithToast } from '#lib/formFeedback.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import {
		ENPHASE_MAX_DAYS_PER_CHUNK,
		buildEnphaseDateChunks,
		countInclusiveDays,
		shiftIsoDate,
		splitEnphaseChunk,
		type EnphaseDateChunk
	} from '#lib/enphaseChunks.ts';
	import type { PageProps, ActionData } from './$types';

	let { data, form }: PageProps & { form?: ActionData } = $props();

	const toasts = useToasts();
	let busyAction = $state<string | null>(null);
	let manualCode = $state('');
	let manualRedirect = $state('https://api.enphaseenergy.com/oauth/redirect_uri');
	let showManualCode = $state(false);

	let backfillMode = $state('all');
	let customStartOverride = $state<string | null>(null);
	let customEndOverride = $state<string | null>(null);
	let customStartDate = $derived(
		customStartOverride ??
			data.operationalDate ??
			data.coverage?.earliestDate ??
			shiftIsoDate(data.todayDate, -365)
	);
	let customEndDate = $derived(customEndOverride ?? data.yesterdayDate);

	type BackfillStatus = {
		state: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
		done: number;
		total: number;
		synced: number;
		calls: number;
		earliestDate: string | null;
		latestDate: string | null;
		message: string;
		logs: string[];
	};

	let backfill = $state<BackfillStatus>({
		state: 'idle',
		done: 0,
		total: 0,
		synced: 0,
		calls: 0,
		earliestDate: null,
		latestDate: null,
		message: '',
		logs: []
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

	interface BackfillApiResponse {
		syncedCount?: number;
		startDate?: string | null;
		endDate?: string | null;
		operationalDate?: string | null;
		firstDate?: string | null;
		source?: 'summary' | 'lifetime';
		hasMore?: boolean;
		nextEndDate?: string | null;
		status?: number;
		retryAfterSeconds?: number | null;
		error?: string;
	}

	function mergeDateSpan(startDate?: string | null, endDate?: string | null) {
		if (startDate && (!backfill.earliestDate || startDate < backfill.earliestDate)) {
			backfill.earliestDate = startDate;
		}
		if (endDate && (!backfill.latestDate || endDate > backfill.latestDate)) {
			backfill.latestDate = endDate;
		}
	}

	async function sleepCancellable(ms: number): Promise<boolean> {
		const stepMs = 250;
		let remaining = ms;
		while (remaining > 0) {
			if (cancelRequested) return false;
			const wait = Math.min(stepMs, remaining);
			await new Promise((resolve) => setTimeout(resolve, wait));
			remaining -= wait;
		}
		return !cancelRequested;
	}

	async function callBackfillApi(
		payload: Record<string, unknown>,
		signal?: AbortSignal
	): Promise<{ ok: boolean; status: number; data: BackfillApiResponse }> {
		const res = await fetch('/api/enphase/backfill', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			signal
		});
		const body = (await res.json().catch(() => ({}))) as BackfillApiResponse;
		return { ok: res.ok, status: res.status, data: body };
	}

	function formatSummarySpan(): string {
		if (backfill.earliestDate && backfill.latestDate) {
			return ` (${backfill.earliestDate} → ${backfill.latestDate})`;
		}
		return '';
	}

	async function startBackfill(event: SubmitEvent) {
		event.preventDefault();
		if (backfill.state === 'running') return;

		cancelRequested = false;
		const controller = new AbortController();
		backfillAbortController = controller;
		backfill = {
			state: 'running',
			done: 0,
			total: 1,
			synced: 0,
			calls: 0,
			earliestDate: null,
			latestDate: null,
			message: 'Starting Enphase backfill…',
			logs: []
		};

		const queue: EnphaseDateChunk[] = [];
		const maxCallsPerRun = 30;
		let knownOperationalDate = data.operationalDate;

		try {
			if (backfillMode === 'all') {
				let firstDate = knownOperationalDate;
				let discoveredStartDate: string | null = null;
				let discoveredEndDate: string | null = null;

				if (!firstDate) {
					backfill.message = 'Discovering first operational date…';
					backfill.calls += 1;
					const discovered = await callBackfillApi(
						{
							mode: 'discover',
							timeZone: data.siteTimeZone
						},
						controller.signal
					);

					if (!discovered.ok) {
						throw new Error(discovered.data.error ?? `Request failed (${discovered.status})`);
					}

					backfill.synced += discovered.data.syncedCount ?? 0;
					mergeDateSpan(discovered.data.startDate, discovered.data.endDate);
					discoveredStartDate = discovered.data.startDate ?? null;
					discoveredEndDate = discovered.data.endDate ?? null;
					firstDate = discovered.data.firstDate ?? null;
					if (firstDate) {
						knownOperationalDate = firstDate;
					}
					if (discoveredStartDate && discoveredEndDate && (discovered.data.syncedCount ?? 0) > 0) {
						backfill.logs = [
							...backfill.logs,
							`${discoveredStartDate} → ${discoveredEndDate}: ${discovered.data.syncedCount ?? 0} days saved`
						];
					}
				}

				if (!firstDate) {
					throw new Error(
						'Could not determine the system first operational date. Please use Custom Date Range.'
					);
				}

				backfill.logs = [...backfill.logs, `First operational date: ${firstDate}`];

				if (discoveredStartDate && discoveredEndDate) {
					const extraChunks: EnphaseDateChunk[] = [];
					if (discoveredStartDate > firstDate) {
						extraChunks.push(
							...buildEnphaseDateChunks(
								firstDate,
								shiftIsoDate(discoveredStartDate, -1),
								ENPHASE_MAX_DAYS_PER_CHUNK
							)
						);
					}
					if (discoveredEndDate < data.yesterdayDate) {
						extraChunks.push(
							...buildEnphaseDateChunks(
								shiftIsoDate(discoveredEndDate, 1),
								data.todayDate,
								ENPHASE_MAX_DAYS_PER_CHUNK
							)
						);
					}
					queue.push(...extraChunks);
					backfill.total = Math.max(1, extraChunks.length);
				} else {
					const chunks = buildEnphaseDateChunks(
						firstDate,
						data.todayDate,
						ENPHASE_MAX_DAYS_PER_CHUNK
					);
					queue.push(...chunks);
					backfill.total = chunks.length;
				}
			} else {
				let startDateStr: string;
				let endDateStr: string;

				if (backfillMode === 'latest') {
					startDateStr = data.coverage?.latestDate ?? shiftIsoDate(data.todayDate, -30);
					endDateStr = data.todayDate;
				} else if (backfillMode === 'custom') {
					startDateStr = customStartDate;
					endDateStr = customEndDate;
				} else {
					const days = Math.min(3650, Math.max(1, Number(backfillMode) || 30));
					endDateStr = data.todayDate;
					startDateStr = shiftIsoDate(endDateStr, -(days - 1));
					if (knownOperationalDate && startDateStr < knownOperationalDate) {
						startDateStr = knownOperationalDate;
					}
				}

				const chunks = buildEnphaseDateChunks(startDateStr, endDateStr, ENPHASE_MAX_DAYS_PER_CHUNK);
				if (chunks.length === 0) {
					throw new Error('Please choose a valid start and end date (start <= end).');
				}
				queue.push(...chunks);
				backfill.total = chunks.length;
			}

			while (queue.length > 0) {
				if (cancelRequested) {
					backfill.state = 'cancelled';
					backfill.message = `Cancelled after ${backfill.done}/${backfill.total} chunks (${backfill.synced} days saved${formatSummarySpan()}).`;
					if (backfill.synced > 0) await invalidateAll();
					return;
				}

				if (backfill.calls >= maxCallsPerRun) {
					backfill.state = 'done';
					backfill.message = `Paused after ${backfill.calls} API calls (${backfill.synced} days saved${formatSummarySpan()}). Run again for remaining ranges.`;
					if (backfill.synced > 0) await invalidateAll();
					return;
				}

				// Watt plan rate limit is 10 hits/min; pace after 8 calls in one run
				if (backfill.calls >= 8) {
					backfill.message = `Pacing 6.5s for Enphase 10 req/min limit (${backfill.done}/${backfill.total} chunks)…`;
					const keptGoing = await sleepCancellable(6500);
					if (!keptGoing) {
						backfill.state = 'cancelled';
						backfill.message = `Cancelled after ${backfill.done}/${backfill.total} chunks (${backfill.synced} days saved${formatSummarySpan()}).`;
						if (backfill.synced > 0) await invalidateAll();
						return;
					}
				}

				const chunk = queue.shift()!;
				backfill.message = `Fetching ${chunk.startDate} → ${chunk.endDate}…`;
				backfill.calls += 1;

				let res = await callBackfillApi(
					{
						mode: 'chunk',
						startDate: chunk.startDate,
						endDate: chunk.endDate,
						operationalDate: knownOperationalDate,
						timeZone: data.siteTimeZone
					},
					controller.signal
				);

				if (!res.ok && res.status === 429) {
					const waitSec = Math.min(90, Math.max(10, res.data.retryAfterSeconds ?? 60));
					backfill.message = `Enphase rate limit hit; waiting ${waitSec}s before retrying ${chunk.startDate} → ${chunk.endDate}…`;
					const keptGoing = await sleepCancellable(waitSec * 1000);
					if (!keptGoing) {
						backfill.state = 'cancelled';
						backfill.message = `Cancelled after ${backfill.done}/${backfill.total} chunks (${backfill.synced} days saved${formatSummarySpan()}).`;
						if (backfill.synced > 0) await invalidateAll();
						return;
					}
					backfill.calls += 1;
					res = await callBackfillApi(
						{
							mode: 'chunk',
							startDate: chunk.startDate,
							endDate: chunk.endDate,
							operationalDate: knownOperationalDate,
							timeZone: data.siteTimeZone
						},
						controller.signal
					);
				}

				if (!res.ok) {
					if (res.status === 422) {
						const span = countInclusiveDays(chunk.startDate, chunk.endDate);
						if (span > 30 && backfill.calls + 2 <= maxCallsPerRun) {
							const halves = splitEnphaseChunk(chunk);
							if (halves) {
								const [olderHalf, newerHalf] = halves;
								// Keep chronological forward order: olderHalf first, then newerHalf
								queue.unshift(newerHalf);
								queue.unshift(olderHalf);
								backfill.total += 1;
								continue;
							}
						}
						if (span <= 30 && queue.length > 0) {
							backfill.logs = [
								...backfill.logs,
								`Skipped pre-activation window ${chunk.startDate} → ${chunk.endDate}`
							];
							backfill.done += 1;
							continue;
						}
						if (span <= 30 && backfill.synced > 0) {
							break;
						}
					}
					throw new Error(res.data.error ?? `Chunk ${chunk.startDate}..${chunk.endDate} failed.`);
				}

				const syncedCount = res.data.syncedCount ?? 0;
				backfill.synced += syncedCount;
				mergeDateSpan(res.data.startDate, res.data.endDate);
				if (res.data.operationalDate) {
					knownOperationalDate = res.data.operationalDate;
				}
				backfill.logs = [
					...backfill.logs,
					`${res.data.startDate ?? chunk.startDate} → ${res.data.endDate ?? chunk.endDate}: ${syncedCount} days saved`
				];
				backfill.done += 1;
			}

			backfill.state = 'done';
			backfill.message =
				backfill.synced > 0
					? `Backfill complete: ${backfill.synced} days saved${formatSummarySpan()} across ${backfill.calls} API ${backfill.calls === 1 ? 'call' : 'calls'}.`
					: 'No historical production data returned for that range.';
			toasts.success(backfill.message, { key: 'enphase-backfill' });
			await invalidateAll();
		} catch (err) {
			if (controller.signal.aborted || cancelRequested) {
				backfill.state = 'cancelled';
				return;
			}
			backfill.state = 'error';
			backfill.message = err instanceof Error ? err.message : 'Backfill failed.';
			toasts.error(backfill.message, { key: 'enphase-backfill' });
			if (backfill.synced > 0) {
				await invalidateAll();
			}
		} finally {
			if (backfillAbortController === controller) {
				backfillAbortController = null;
			}
		}
	}
</script>

<svelte:head>
	<title>Enphase Solar — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Enphase Solar Integration</h1>
			<p class="gw-subtitle">
				Connect Enphase Enlighten API v4 to track microinverter solar output against Tesla Powerwall
				CT readings.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/enphase/compare" class="gw-btn gw-btn-primary">Enphase vs. Tesla</a>
			<a href="/tesla/energy" class="gw-btn gw-btn-secondary">Tesla Sync</a>
			<a href="/savings" class="gw-btn gw-btn-secondary">Savings</a>
		</div>
	</header>

	{#if form?.error || data.error}
		<div role={data.error && !form?.error ? 'alert' : undefined} class="gw-alert gw-alert-danger">
			<div>
				<div class="font-semibold">Error</div>
				<div>{form?.error || data.error}</div>
			</div>
		</div>
	{/if}

	{#if form?.message || data.connected}
		<div class="gw-alert gw-alert-ok">
			<div>
				<div class="font-semibold">Enphase Status</div>
				<div>{form?.message || 'Enphase account successfully connected.'}</div>
			</div>
		</div>
	{/if}

	<section class="gw-panel">
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">Connection Status</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">Enphase Enlighten API v4 OAuth link</p>
			</div>
			<span class="gw-badge {data.isConnected ? 'gw-badge-enphase' : 'gw-badge-warn'}">
				<span
					class="gw-route-dot {data.isConnected
						? 'bg-[var(--color-brand-enphase)]'
						: 'bg-[var(--color-status-warn)]'}"
				></span>
				{data.isConnected ? 'Connected' : 'Not Connected'}
			</span>
		</div>

		<div class="gw-panel-body space-y-6">
			{#if data.isConnected}
				<dl class="gw-kpi-strip">
					<div class="gw-kpi-cell">
						<dt class="gw-kpi-label">Active System ID</dt>
						<dd class="gw-kpi-value text-lg">
							{data.tokenRecord?.system_id || 'Not set'}
						</dd>
					</div>
					<div class="gw-kpi-cell">
						<dt class="gw-kpi-label">System Name</dt>
						<dd class="mt-0.5 text-base font-semibold text-[var(--color-ink)]">
							{data.tokenRecord?.system_name || 'Enphase Microinverters'}
						</dd>
						{#if data.operationalDate}
							<dd class="gw-kpi-meta gw-mono">Operational since {data.operationalDate}</dd>
						{/if}
					</div>
					<div class="gw-kpi-cell">
						<dt class="gw-kpi-label">Stored History</dt>
						{#if data.coverage && data.coverage.dayCount > 0}
							<dd class="gw-mono mt-0.5 text-xs font-semibold text-[var(--color-ink)]">
								{data.coverage.earliestDate} &rarr; {data.coverage.latestDate}
							</dd>
							<dd class="gw-kpi-meta">
								{data.coverage.dayCount.toLocaleString()} days &middot;
								{(data.coverage.totalProductionWh / 1000).toLocaleString(undefined, {
									maximumFractionDigits: 1
								})}
								kWh
							</dd>
						{:else}
							<dd class="mt-0.5 text-sm text-[var(--color-ink-muted)]">No history stored yet</dd>
						{/if}
					</div>
					<div class="gw-kpi-cell">
						<dt class="gw-kpi-label">Last Sync</dt>
						<dd class="gw-mono mt-0.5 text-xs text-[var(--color-ink-muted)]">
							{data.tokenRecord?.last_sync_at
								? new Date(data.tokenRecord.last_sync_at).toLocaleString('en-US', {
										timeZone: data.siteTimeZone
									})
								: 'Never'}
						</dd>
					</div>
				</dl>

				{#if data.availableSystems.length > 1}
					<form
						method="POST"
						action="?/select_system"
						{@attach enhance(
							enhanceWithToast({
								toasts,
								key: 'enphase-select-system',
								pendingMessage: 'Saving Enphase system selection…',
								reset: false,
								onStart: () => (busyAction = 'select_system'),
								onFinally: () => (busyAction = null)
							})
						)}
						class="flex flex-wrap items-center gap-3"
					>
						<label for="system_select" class="text-xs font-semibold text-[var(--color-ink-muted)]">
							Switch System
						</label>
						<select
							id="system_select"
							name="system_id"
							class="gw-select gw-select-sm w-full max-w-xs"
						>
							{#each data.availableSystems as sys (sys.system_id)}
								<option
									value={String(sys.system_id)}
									selected={String(sys.system_id) === data.tokenRecord?.system_id}
								>
									{sys.name || sys.public_name} ({sys.system_id})
								</option>
							{/each}
						</select>
						<button
							type="submit"
							disabled={busyAction === 'select_system'}
							aria-busy={busyAction === 'select_system'}
							class="gw-btn gw-btn-secondary gw-btn-sm"
						>
							{#if busyAction === 'select_system'}
								<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
								<span>Saving…</span>
							{:else}
								Save
							{/if}
						</button>
					</form>
				{/if}

				<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div
						class="flex flex-col justify-between gap-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4"
					>
						<div>
							<h3 class="gw-h3">Sync Today's Solar</h3>
							<p class="mt-1 text-xs text-[var(--color-ink-muted)]">
								Fetches today's total production in 1 API call and writes to D1.
							</p>
						</div>
						<form
							method="POST"
							action="?/sync_today"
							{@attach enhance(
								enhanceWithToast({
									toasts,
									key: 'enphase-sync-today',
									pendingMessage: "Syncing today's Enphase production…",
									onStart: () => (busyAction = 'sync_today'),
									onFinally: () => (busyAction = null)
								})
							)}
						>
							<button
								type="submit"
								disabled={busyAction === 'sync_today'}
								aria-busy={busyAction === 'sync_today'}
								class="gw-btn gw-btn-primary gw-btn-sm"
							>
								{#if busyAction === 'sync_today'}
									<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
									<span>Syncing…</span>
								{:else}
									Sync Today
								{/if}
							</button>
						</form>
					</div>

					<div
						class="flex flex-col justify-between gap-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4"
					>
						<div>
							<h3 class="gw-h3">Backfill History</h3>
							<p class="mt-1 text-xs text-[var(--color-ink-muted)]">
								Discovers your system&rsquo;s first operational date and walks forward in
								&le;365-day <code class="gw-mono">energy_lifetime</code> chunks up to today.
							</p>
						</div>
						<form method="POST" action="?/backfill" onsubmit={startBackfill} class="space-y-3">
							<div class="flex flex-wrap items-center gap-2">
								<select
									name="days"
									aria-label="Backfill date range"
									bind:value={backfillMode}
									disabled={backfill.state === 'running'}
									class="gw-select gw-select-sm min-w-[170px] flex-1"
								>
									<option value="all">
										All History (from {data.operationalDate ?? 'first date'} &rarr; today)
									</option>
									{#if data.coverage?.latestDate}
										<option value="latest">
											Catch Up ({data.coverage.latestDate} &rarr; today)
										</option>
									{/if}
									<option value="30">Past 30 Days</option>
									<option value="90">Past 90 Days</option>
									<option value="180">Past 6 Months</option>
									<option value="365">Past 1 Year</option>
									<option value="730">Past 2 Years (2 chunks)</option>
									<option value="1095">Past 3 Years (3 chunks)</option>
									<option value="1825">Past 5 Years (5 chunks)</option>
									<option value="custom">Custom Date Range…</option>
								</select>
								<button
									type="submit"
									disabled={backfill.state === 'running'}
									class="gw-btn gw-btn-secondary gw-btn-sm"
								>
									{backfill.state === 'running' ? 'Running…' : 'Backfill'}
								</button>
								{#if backfill.state === 'running'}
									<button
										type="button"
										onclick={() => (cancelRequested = true)}
										class="gw-btn gw-btn-secondary gw-btn-sm"
									>
										Cancel
									</button>
								{/if}
							</div>

							{#if backfillMode === 'custom'}
								<div class="grid grid-cols-2 gap-2">
									<div>
										<label for="enphase_start_date" class="gw-label text-[11px]">Start Date</label>
										<input
											id="enphase_start_date"
											name="start_date"
											type="date"
											value={customStartDate}
											oninput={(e) => {
												customStartOverride = (e.currentTarget as HTMLInputElement).value;
											}}
											max={data.todayDate}
											disabled={backfill.state === 'running'}
											required
											class="gw-input gw-mono text-xs"
										/>
									</div>
									<div>
										<label for="enphase_end_date" class="gw-label text-[11px]">End Date</label>
										<input
											id="enphase_end_date"
											name="end_date"
											type="date"
											value={customEndDate}
											oninput={(e) => {
												customEndOverride = (e.currentTarget as HTMLInputElement).value;
											}}
											max={data.todayDate}
											disabled={backfill.state === 'running'}
											required
											class="gw-input gw-mono text-xs"
										/>
									</div>
								</div>
							{/if}

							{#if backfill.state !== 'idle'}
								<div
									role={backfill.state === 'error' ? 'alert' : 'status'}
									aria-live="polite"
									class="space-y-1 text-xs"
								>
									{#if backfill.total > 0}
										<progress class="w-full" value={backfill.done} max={backfill.total}></progress>
									{/if}
									<div
										class={
											backfill.state === 'error'
												? 'text-[var(--color-status-danger)]'
												: 'text-[var(--color-ink-muted)]'
										}
									>
										{backfill.message}
										{#if backfill.state === 'running' && backfill.synced > 0}
											<span class="gw-mono ml-1">({backfill.synced} days saved)</span>
										{/if}
									</div>
									{#if backfill.logs.length > 0}
										<ul
											class="gw-mono max-h-28 space-y-0.5 overflow-y-auto rounded border border-[var(--color-border)] bg-[var(--color-surface)] p-2 text-[11px] text-[var(--color-ink-muted)]"
										>
											{#each backfill.logs as entry, i (`${i}-${entry}`)}
												<li>{entry}</li>
											{/each}
										</ul>
									{/if}
								</div>
							{/if}
						</form>
					</div>
				</div>

				<div
					class="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-4"
				>
					<a
						href="/enphase/compare"
						class="text-xs font-semibold text-[var(--color-accent-text)] hover:underline"
					>
						View Daily Comparison: Enphase vs. Tesla &rarr;
					</a>

					<form
						method="POST"
						action="?/disconnect"
						{@attach enhance(
							enhanceWithToast({
								toasts,
								key: 'enphase-disconnect',
								pendingMessage: 'Disconnecting Enphase…',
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
								if (!confirm('Are you sure you want to disconnect Enphase?')) e.preventDefault();
							}}
							class="gw-btn gw-btn-danger gw-btn-sm"
						>
							{#if busyAction === 'disconnect'}
								<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
								<span>Disconnecting…</span>
							{:else}
								Disconnect Enphase
							{/if}
						</button>
					</form>
				</div>
			{:else}
				<div class="gw-alert gw-alert-warn">
					<div>
						<div class="font-semibold">Connect your Enphase Enlighten account</div>
						<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
							Authorize CompareEnergy to read microinverter solar production data.
						</p>
					</div>
				</div>

				<div class="flex flex-wrap items-center gap-3">
					<a href="/enphase/connect" class="gw-btn gw-btn-primary">
						Connect with Enphase OAuth &rarr;
					</a>
					<button
						type="button"
						onclick={() => (showManualCode = !showManualCode)}
						class="gw-btn gw-btn-secondary gw-btn-sm"
					>
						{showManualCode ? 'Hide manual code entry' : 'Paste authorization code manually'}
					</button>
				</div>

				<div class="gw-alert gw-alert-info flex-col items-start text-xs">
					<p class="font-semibold">How Enphase OAuth Redirects Work</p>
					<p class="text-[var(--color-ink-muted)]">
						The Enphase developer portal does not pre-register redirect URIs; instead CompareEnergy
						passes <code class="gw-mono">{data.redirectUri}</code> directly. If using the default
						Enphase confirmation page (<code class="gw-mono">
							https://api.enphaseenergy.com/oauth/redirect_uri?code=...
						</code>), copy the code and paste it manually.
					</p>
				</div>

				{#if showManualCode}
					<form
						method="POST"
						action="?/manual_code"
						{@attach enhance(
							enhanceWithToast({
								toasts,
								key: 'enphase-manual-code',
								pendingMessage: 'Exchanging Enphase authorization code…',
								redirectMessage: 'Enphase account connected.',
								onStart: () => (busyAction = 'manual_code'),
								onFinally: () => (busyAction = null)
							})
						)}
						class="space-y-4 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4"
					>
						<h3 class="gw-h3">Manual Authorization Code Exchange</h3>
						<div>
							<label for="auth_code_input" class="gw-label">Authorization Code</label>
							<input
								id="auth_code_input"
								name="code"
								type="text"
								bind:value={manualCode}
								placeholder="e.g. 2TJk7M"
								required
								class="gw-input gw-mono text-sm"
							/>
						</div>
						<div>
							<label for="redirect_uri_input" class="gw-label">Redirect URI Used</label>
							<input
								id="redirect_uri_input"
								name="redirect_uri"
								type="text"
								bind:value={manualRedirect}
								class="gw-input gw-mono text-xs"
							/>
						</div>
						<button
							type="submit"
							disabled={busyAction === 'manual_code'}
							aria-busy={busyAction === 'manual_code'}
							class="gw-btn gw-btn-primary gw-btn-sm"
						>
							{#if busyAction === 'manual_code'}
								<progress class="gw-spinner gw-spinner-sm" aria-hidden="true"></progress>
								<span>Connecting…</span>
							{:else}
								Exchange Code &amp; Connect
							{/if}
						</button>
					</form>
				{/if}
			{/if}
		</div>
	</section>

	<section class="gw-panel">
		<div class="gw-panel-header">
			<h2 class="gw-h2">Free Tier &amp; Hourly Sync Budget</h2>
			<span class="gw-badge gw-badge-neutral">Watt Plan Guardrails</span>
		</div>
		<div class="gw-panel-body space-y-4">
			<div class="gw-kpi-strip gw-kpi-strip-3">
				<div class="gw-kpi-cell">
					<div class="gw-kpi-label">Watt Plan Quota</div>
					<div class="gw-kpi-value text-xl">1,000 / mo</div>
					<p class="gw-kpi-meta">Free Enphase account limit (10 req/min)</p>
				</div>
				<div class="gw-kpi-cell">
					<div class="gw-kpi-label">Hourly TRMNL Sync</div>
					<div class="gw-kpi-value text-xl text-[var(--color-route-grid)]">~720 / mo</div>
					<p class="gw-kpi-meta">24 calls/day across 30 days</p>
				</div>
				<div class="gw-kpi-cell">
					<div class="gw-kpi-label">Safety Headroom</div>
					<div class="gw-kpi-value text-xl text-[var(--color-status-ok)]">~280 / mo</div>
					<p class="gw-kpi-meta">Reserved for backfills &amp; checks</p>
				</div>
			</div>

			<ul class="list-disc space-y-1 pl-5 text-xs text-[var(--color-ink-muted)]">
				<li>
					<strong>45-Minute Throttle Protection:</strong> Prevents duplicate calls if TRMNL polls
					more frequently.
				</li>
				<li>
					<strong>First-Date Forward Backfill:</strong> Discovers your system&rsquo;s first
					operational date and walks chronologically forward to today in &le;365-day
					<code class="gw-mono">energy_lifetime</code> chunks with automatic &le;10 req/min
					rate-limit pacing.
				</li>
			</ul>
		</div>
	</section>
</div>
