<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import type { PageServerData } from './$types';

	let { data }: { data: PageServerData } = $props();

	let isSyncing = $state(false);
	let syncError = $state<string | null>(null);
	let progressLogs = $state<string[]>([]);
	let syncAbortController: AbortController | null = null;
	let syncStreamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

	$effect(() => {
		return () => {
			syncAbortController?.abort();
			syncAbortController = null;
			const reader = syncStreamReader;
			syncStreamReader = null;
			void reader?.cancel().catch(() => {});
		};
	});

	function cancelSync() {
		if (!syncAbortController) return;
		syncAbortController.abort();
		syncAbortController = null;
		const reader = syncStreamReader;
		syncStreamReader = null;
		void reader?.cancel().catch(() => {});
		isSyncing = false;
		progressLogs = [...progressLogs, 'Sync stream cancelled by user.'];
	}

	async function runSync(type: 'latest' | 'all' | 'range', e?: Event) {
		if (e) e.preventDefault();
		if (isSyncing) return;

		isSyncing = true;
		syncError = null;
		progressLogs = [];
		const controller = new AbortController();
		syncAbortController = controller;
		let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
		let completedSuccessfully = false;

		let start;
		let end;
		if (type === 'range' && e) {
			const formData = new FormData(e.target as HTMLFormElement);
			start = formData.get('start_date');
			end = formData.get('end_date');
		}

		try {
			const res = await fetch('/api/tesla/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ type, start, end }),
				signal: controller.signal
			});

			if (!res.ok) throw new Error(`Failed to start sync (${res.status})`);
			if (!res.body) throw new Error('No response body returned');

			reader = res.body.getReader();
			syncStreamReader = reader;
			const decoder = new TextDecoder();
			let buffer = '';

			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				if (syncAbortController !== controller || controller.signal.aborted) break;

				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';

				for (const line of lines) {
					if (line.startsWith('data: ')) {
						try {
							const parsed = JSON.parse(line.substring(6));
							if (
								typeof parsed?.message === 'string' &&
								syncAbortController === controller &&
								!controller.signal.aborted
							) {
								progressLogs = [...progressLogs, parsed.message];
							}
						} catch {
							/* ignore malformed SSE lines */
						}
					}
				}
			}

			if (syncAbortController === controller && !controller.signal.aborted) {
				buffer += decoder.decode();
				for (const line of buffer.split('\n')) {
					if (line.startsWith('data: ')) {
						try {
							const parsed = JSON.parse(line.substring(6));
							if (
								typeof parsed?.message === 'string' &&
								syncAbortController === controller &&
								!controller.signal.aborted
							) {
								progressLogs = [...progressLogs, parsed.message];
							}
						} catch {
							/* ignore malformed trailing line */
						}
					}
				}
				completedSuccessfully = true;
			}
		} catch (err: unknown) {
			if (syncAbortController === controller && !controller.signal.aborted) {
				syncError = err instanceof Error ? err.message : 'An unknown error occurred.';
			}
		} finally {
			if (syncStreamReader === reader) {
				syncStreamReader = null;
			}
			if (syncAbortController === controller) {
				syncAbortController = null;
				isSyncing = false;
			}
		}

		if (completedSuccessfully && !controller.signal.aborted) {
			await invalidateAll();
		}
	}
</script>

<svelte:head>
	<title>Tesla Sync Console — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Tesla Sync Console</h1>
			<p class="gw-subtitle">
				Stream 5-minute Powerwall energy intervals and backfill historical history into Cloudflare
				D1.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/tesla/sites" class="gw-btn gw-btn-secondary">Manage Sites</a>
			<a href="/enphase/compare" class="gw-btn gw-btn-secondary">Enphase vs. Tesla</a>
			<a href="/compare" class="gw-btn gw-btn-primary">4-Way Compare</a>
		</div>
	</header>

	{#if syncError}
		<div role="alert" class="gw-alert gw-alert-danger">
			{syncError}
		</div>
	{/if}

	<section class="gw-panel">
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">Linked Energy Sites</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Powerwall sites actively syncing telemetry into CompareEnergy.
				</p>
			</div>
			<span class="gw-badge gw-badge-battery">{data.userSites.length} Linked</span>
		</div>

		{#if data.userSites.length === 0}
			<div class="gw-panel-body py-8 text-center">
				<p class="text-sm text-[var(--color-ink-muted)]">No Tesla energy sites selected yet.</p>
				<a href="/tesla/sites" class="gw-btn gw-btn-primary mt-4">Select Energy Sites</a>
			</div>
		{:else}
			<ul class="divide-y divide-[var(--color-border)]">
				{#each data.userSites as site (site.site_id)}
					<li class="flex flex-col justify-between gap-2 px-5 py-4 sm:flex-row sm:items-center">
						<div>
							<div class="text-sm font-semibold text-[var(--color-ink)]">
								{site.site_name || 'Unnamed Site'}
							</div>
							<div class="gw-mono mt-0.5 text-xs text-[var(--color-ink-faint)]">
								ID {site.site_id}
							</div>
						</div>
						<div class="text-xs text-[var(--color-ink-muted)] sm:text-right">
							<span
								class="block text-[11px] tracking-wider text-[var(--color-ink-faint)] uppercase"
							>
								Last Synced Record
							</span>
							<span
								class="gw-mono font-semibold {site.last_sync
									? 'text-[var(--color-ink)]'
									: 'text-[var(--color-status-warn)]'}"
							>
								{site.last_sync
									? new Date(String(site.last_sync)).toLocaleDateString()
									: 'Never Synced'}
							</span>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.userSites.length > 0}
		<section class="grid grid-cols-1 gap-6 md:grid-cols-2">
			<div class="gw-panel flex flex-col">
				<div class="gw-panel-header">
					<h2 class="gw-h2">Quick &amp; Deep Sync</h2>
					<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
				</div>
				<div class="gw-panel-body flex flex-1 flex-col justify-between gap-5">
					<form onsubmit={(e) => runSync('latest', e)} class="space-y-3">
						<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
							Finds the newest stored interval date in D1 and fetches everything up to today.
						</p>
						<button type="submit" disabled={isSyncing} class="gw-btn gw-btn-primary w-full">
							{isSyncing ? 'Syncing Telemetry...' : 'Sync Latest Data'}
						</button>
					</form>

					<hr class="border-[var(--color-border)]" />

					<form onsubmit={(e) => runSync('all', e)} class="space-y-3">
						<p class="text-xs leading-relaxed text-[var(--color-ink-muted)]">
							Recursively walks backwards through Tesla Fleet history to backfill all available
							intervals.
						</p>
						<button type="submit" disabled={isSyncing} class="gw-btn gw-btn-secondary w-full">
							<svg
								width="14"
								height="14"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
								<path d="M21 3v5h-5" />
							</svg>
							<span>{isSyncing ? 'Fetching History...' : 'Deep Sync All History'}</span>
						</button>
					</form>
				</div>
			</div>

			<div class="gw-panel">
				<div class="gw-panel-header">
					<h2 class="gw-h2">Sync Custom Window</h2>
					<span class="gw-badge gw-badge-neutral">Date Range</span>
				</div>
				<div class="gw-panel-body">
					<form onsubmit={(e) => runSync('range', e)} class="space-y-4">
						<div>
							<label for="start_date" class="gw-label">Start Date</label>
							<input
								type="date"
								id="start_date"
								name="start_date"
								required
								disabled={isSyncing}
								class="gw-input"
							/>
						</div>
						<div>
							<label for="end_date" class="gw-label">End Date</label>
							<input
								type="date"
								id="end_date"
								name="end_date"
								required
								disabled={isSyncing}
								class="gw-input"
							/>
						</div>
						<button type="submit" disabled={isSyncing} class="gw-btn gw-btn-primary w-full">
							{isSyncing ? 'Fetching Range...' : 'Fetch Date Range'}
						</button>
					</form>
				</div>
			</div>
		</section>
	{/if}

	{#if progressLogs.length > 0}
		<section class="gw-panel" aria-live="polite">
			<div class="gw-panel-header">
				<div class="flex items-center gap-2">
					<span
						class="gw-route-dot {isSyncing
							? 'animate-pulse bg-[var(--color-status-ok)]'
							: 'bg-[var(--color-accent-text)]'}"
						aria-hidden="true"
					></span>
					<h2 class="gw-h3">{isSyncing ? 'Sync Stream Active' : 'Sync Stream Complete'}</h2>
				</div>
				<div class="flex items-center gap-2">
					<span class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
						{progressLogs.length} lines
					</span>
					{#if isSyncing}
						<button type="button" onclick={cancelSync} class="gw-btn gw-btn-danger gw-btn-sm">
							Cancel Sync
						</button>
					{/if}
				</div>
			</div>
			<div class="max-h-64 overflow-y-auto bg-[#040810] p-4 font-mono text-xs text-[#34d399]">
				<ul class="space-y-1">
					{#each progressLogs as log, index (`${index}-${log}`)}
						<li><span class="text-[#22d3ee]" aria-hidden="true">&gt;</span> {log}</li>
					{/each}
				</ul>
			</div>
		</section>
	{/if}
</div>
