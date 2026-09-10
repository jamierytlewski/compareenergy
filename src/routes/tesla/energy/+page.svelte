<script lang="ts">
	import type { PageServerData } from './$types';

	let { data }: { data: PageServerData } = $props();

	let isSyncing = $state(false);
	let syncError = $state<string | null>(null);
	let progressLogs = $state<string[]>([]);

	// Auto-scroll logic could go here, but for simplicity we rely on native overflow-y-auto

	async function runSync(type: 'latest' | 'all' | 'range', e?: Event) {
		if (e) e.preventDefault();

		isSyncing = true;
		syncError = null;
		progressLogs = [];

		let start, end;
		if (type === 'range' && e) {
			const formData = new FormData(e.target as HTMLFormElement);
			start = formData.get('start_date');
			end = formData.get('end_date');
		}

		try {
			const res = await fetch('/api/tesla/sync', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ type, start, end })
			});

			if (!res.ok) throw new Error('Failed to start sync');
			if (!res.body) throw new Error('No response body returned');

			const reader = res.body.getReader();
			const decoder = new TextDecoder();

			while (true) {
				const { value, done } = await reader.read();
				if (done) break;

				const chunk = decoder.decode(value);
				const lines = chunk.split('\n');

				for (const line of lines) {
					if (line.startsWith('data: ')) {
						try {
							const parsed = JSON.parse(line.substring(6));
							progressLogs = [...progressLogs, parsed.message];
						} catch (err) {
							/* ignore parse errors for partial lines */
						}
					}
				}
			}
		} catch (err: any) {
			syncError = err.message || 'An unknown error occurred.';
		} finally {
			isSyncing = false;
		}
	}
</script>

<main class="mx-auto max-w-4xl space-y-8 p-6">
	<div class="flex items-center justify-between">
		<h1 class="text-3xl font-bold text-gray-900">Compare Energy</h1>
		<a href="/tesla/sites" class="text-sm font-medium text-blue-600 hover:text-blue-800"
			>Manage Sites</a
		>
	</div>

	<!-- Feedback Message -->
	{#if syncError}
		<div class="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-700">
			{syncError}
		</div>
	{/if}

	<!-- Site List -->
	<div class="overflow-hidden rounded-lg border border-gray-200 bg-white shadow">
		<div class="border-b border-gray-200 px-6 py-5">
			<h2 class="text-xl font-semibold text-gray-800">Your Energy Sites</h2>
			<p class="mt-1 text-sm text-gray-500">
				These are the sites currently configured to sync data into CompareEnergy.
			</p>
		</div>

		<ul class="divide-y divide-gray-200">
			{#each data.userSites as site}
				<li class="flex flex-col justify-between px-6 py-4 sm:flex-row sm:items-center">
					<div>
						<p class="text-lg font-medium text-gray-900">{site.site_name || 'Unnamed Site'}</p>
						<p class="mt-1 font-mono text-sm text-gray-500">ID: {site.site_id}</p>
						<p class="mt-1 text-sm text-gray-500">
							Last Synced Record:
							<span class="font-medium {site.last_sync ? 'text-gray-900' : 'text-yellow-600'}">
								{site.last_sync
									? new Date(String(site.last_sync)).toLocaleDateString()
									: 'Never Synced'}
							</span>
						</p>
					</div>
				</li>
			{:else}
				<li class="px-6 py-8 text-center text-gray-500">
					No energy sites selected. <a href="/tesla/sites" class="text-blue-600 hover:underline"
						>Select one here</a
					>.
				</li>
			{/each}
		</ul>
	</div>

	{#if data.userSites.length > 0}
		<!-- Sync Actions -->
		<div class="grid grid-cols-1 gap-6 md:grid-cols-2">
			<!-- Quick Sync Options Card -->
			<div class="space-y-4 rounded-lg border border-gray-200 bg-white p-6 shadow">
				<h3 class="text-lg font-semibold text-gray-800">Quick Sync</h3>

				<form onsubmit={(e) => runSync('latest', e)} class="flex flex-col">
					<p class="mb-3 text-sm text-gray-600">
						Finds the newest date in the database and securely fetches up to today.
					</p>
					<button
						type="submit"
						disabled={isSyncing}
						class="mt-auto rounded bg-blue-600 px-4 py-2 font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
					>
						{isSyncing ? 'Syncing...' : 'Sync Latest Data'}
					</button>
				</form>

				<hr class="border-gray-100" />

				<form onsubmit={(e) => runSync('all', e)} class="flex flex-col">
					<p class="mb-3 text-sm text-gray-600">
						Recursively looks backwards through Tesla history to fetch all possible data.
					</p>
					<button
						type="submit"
						disabled={isSyncing}
						class="mt-auto flex items-center justify-center gap-2 rounded bg-gray-800 px-4 py-2 font-medium text-white transition hover:bg-gray-900 disabled:cursor-not-allowed disabled:opacity-50"
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path
								d="M21 3v5h-5"
							/></svg
						>
						{isSyncing ? 'Fetching...' : 'Deep Sync All History'}
					</button>
				</form>
			</div>

			<!-- Custom Range Form Card -->
			<div class="rounded-lg border border-gray-200 bg-white p-6 shadow">
				<h3 class="mb-4 text-lg font-semibold text-gray-800">Sync Custom Range</h3>
				<form onsubmit={(e) => runSync('range', e)} class="space-y-4">
					<div>
						<label for="start_date" class="mb-1 block text-sm font-medium text-gray-700"
							>Start Date</label
						>
						<input
							type="date"
							id="start_date"
							name="start_date"
							required
							disabled={isSyncing}
							class="w-full rounded-md border border-gray-300 px-3 py-2 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
						/>
					</div>
					<div>
						<label for="end_date" class="mb-1 block text-sm font-medium text-gray-700"
							>End Date</label
						>
						<input
							type="date"
							id="end_date"
							name="end_date"
							required
							disabled={isSyncing}
							class="w-full rounded-md border border-gray-300 px-3 py-2 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:bg-gray-100"
						/>
					</div>
					<button
						type="submit"
						disabled={isSyncing}
						class="mt-2 w-full rounded bg-blue-600 px-4 py-2 font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
					>
						{isSyncing ? 'Fetching...' : 'Fetch Range'}
					</button>
				</form>
			</div>
		</div>
	{/if}

	<!-- Progress Terminal -->
	{#if progressLogs.length > 0}
		<div
			class="mt-6 max-h-64 overflow-y-auto rounded-lg bg-gray-900 p-4 font-mono text-sm tracking-tight text-green-400 shadow-inner"
		>
			<h3
				class="mb-3 flex items-center gap-2 border-b border-gray-700 pb-2 font-semibold text-white"
			>
				{#if isSyncing}
					<span class="h-2 w-2 animate-pulse rounded-full bg-green-500"></span> Sync in Progress...
				{:else}
					<span class="h-2 w-2 rounded-full bg-gray-500"></span> Sync Finished
				{/if}
			</h3>
			<ul class="space-y-1">
				{#each progressLogs as log}
					<li>> {log}</li>
				{/each}
			</ul>
		</div>
	{/if}
</main>
