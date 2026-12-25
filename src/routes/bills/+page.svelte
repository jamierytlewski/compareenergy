<script lang="ts">
	import type { PageServerData } from './$types';
	import type { BillParseConfidence, ParsedBill, ParsedBillCharge } from '#lib/billParser.ts';
	import { useToasts } from '#lib/toast.svelte.ts';
	import { goto, invalidateAll } from '$app/navigation';

	type ParserUsed = 'regex' | 'gemini' | 'workers_ai';
	type HistoryLoadingPhase =
		| 'saving'
		| 'refreshing'
		| 'recalculating'
		| 'recalculating_all'
		| 'deleting'
		| null;

	let { data }: { data: PageServerData } = $props();

	// Svelte 5 derived state from data
	const toasts = useToasts();
	const activeSiteId = $derived(data.activeSiteId);
	const bills = $derived(data.bills);
	const reconciliationsByBillId = $derived(data.reconciliationsByBillId ?? {});

	// Local UI state
	let isParsing = $state(false);
	let isSaving = $state(false);
	let isDeleting = $state<number | null>(null);
	let isRecalculating = $state<number | null>(null);
	let isRecalculatingAll = $state(false);
	let historyLoadingPhase = $state<HistoryLoadingPhase>(null);
	let savingHasPdf = $state(false);
	let billHistoryEl = $state<HTMLElement | null>(null);
	let isDragging = $state(false);
	let forceAi = $state(false);
	let parseError = $state<string | null>(null);
	let successMsg = $state<string | null>(null);

	const isHistoryLoading = $derived(historyLoadingPhase !== null);
	const historyLoadingCopy = $derived.by(() => {
		switch (historyLoadingPhase) {
			case 'saving':
				return {
					title: savingHasPdf
						? 'Saving bill, archiving PDF & calculating savings…'
						: 'Saving bill & calculating savings…',
					subtitle: 'Writing bill charges and computing solar & battery savings.',
					showSaveSteps: true,
					saveStepDone: false
				};
			case 'refreshing':
				return {
					title: 'Refreshing Bill History…',
					subtitle: 'Cross-checking UtilityAPI, Tesla Powerwall, and Enphase meters.',
					showSaveSteps: true,
					saveStepDone: true
				};
			case 'recalculating':
				return {
					title: 'Recalculating bill savings…',
					subtitle: 'Re-running tariff savings and refreshing 4-source meter totals.',
					showSaveSteps: false,
					saveStepDone: false
				};
			case 'recalculating_all':
				return {
					title: `Recalculating all ${bills.length} bill${bills.length === 1 ? '' : 's'}…`,
					subtitle: 'Updating every statement against tariff rates and synced meter intervals.',
					showSaveSteps: false,
					saveStepDone: false
				};
			case 'deleting':
				return {
					title: 'Updating Bill History…',
					subtitle: 'Removing statement and refreshing archived bill history.',
					showSaveSteps: false,
					saveStepDone: false
				};
			default:
				return null;
		}
	});

	// Preview / edit state
	let parsedBill = $state<ParsedBill | null>(null);
	let uploadedFilename = $state<string | null>(null);
	let stagedR2Key = $state<string | null>(null);
	let parserUsed = $state<ParserUsed>('regex');
	let parseConfidence = $state<BillParseConfidence | null>(null);
	let aiFallbackError = $state<string | null>(null);
	let pasteTextMode = $state(false);
	let rawInputText = $state('');

	// Expanded 4-source reconciliation drawer state
	let expandedBillId = $state<number | null>(null);

	const previewChargesSum = $derived(
		parsedBill
			? parsedBill.charges.reduce(
					(sum, c) => sum + (Number.isFinite(c.billed_amount) ? c.billed_amount : 0),
					0
				)
			: 0
	);

	function handleSiteChange(newSiteId: string) {
		goto(`/bills?site_id=${encodeURIComponent(newSiteId)}`);
	}

	function parserBadgeInfo(source: string | null | undefined) {
		if (source === 'gemini') {
			return { label: 'Gemini AI', classes: 'gw-badge gw-badge-grid' };
		}
		if (source === 'workers_ai') {
			return { label: 'Workers AI', classes: 'gw-badge gw-badge-solar' };
		}
		if (source === 'csv_backfill') {
			return { label: 'CSV Backfill', classes: 'gw-badge gw-badge-warn' };
		}
		return { label: 'Regex', classes: 'gw-badge gw-badge-neutral' };
	}

	function reconciliationBadge(status: string | undefined) {
		if (status === 'alert') {
			return { label: 'Alert (>15% Δ)', classes: 'gw-badge gw-badge-hvac' };
		}
		if (status === 'warning') {
			return { label: 'Drift (>5% Δ)', classes: 'gw-badge gw-badge-warn' };
		}
		if (status === 'matched') {
			return { label: 'Matched', classes: 'gw-badge gw-badge-ok' };
		}
		return { label: 'Partial', classes: 'gw-badge gw-badge-neutral' };
	}

	async function readJsonSafe<T>(res: Response): Promise<T | null> {
		const rawText = await res.text();
		if (!rawText) return null;
		try {
			return JSON.parse(rawText) as T;
		} catch {
			return null;
		}
	}

	async function parseFile(file: File) {
		if (isParsing || isSaving) return;
		isParsing = true;
		parseError = null;
		successMsg = null;
		aiFallbackError = null;
		uploadedFilename = file.name;

		try {
			const formData = new FormData();
			formData.append('file', file);
			if (forceAi) {
				formData.append('forceAi', 'true');
			}

			const res = await fetch('/api/bills/parse', {
				method: 'POST',
				body: formData
			});

			const result = await readJsonSafe<{
				error?: string;
				bill?: ParsedBill;
				staged_r2_key?: string;
				parser_used?: ParserUsed;
				confidence?: BillParseConfidence;
				ai_fallback_error?: string;
			}>(res);

			if (!res.ok || result?.error || !result?.bill) {
				throw new Error(result?.error || `Failed to parse bill file (${res.status})`);
			}

			parsedBill = result.bill;
			stagedR2Key = result.staged_r2_key ?? null;
			parserUsed = result.parser_used ?? 'regex';
			parseConfidence = result.confidence ?? null;
			aiFallbackError = result.ai_fallback_error ?? null;
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Error processing bill file';
			parsedBill = null;
			stagedR2Key = null;
		} finally {
			isParsing = false;
		}
	}

	async function handleFileUpload(e: Event) {
		const target = e.target as HTMLInputElement;
		const file = target.files?.[0];
		if (!file) return;
		await parseFile(file);
		target.value = '';
	}

	function handleDragOver(e: DragEvent) {
		e.preventDefault();
		isDragging = true;
	}

	function handleDragLeave(e: DragEvent) {
		const container = e.currentTarget as HTMLElement | null;
		const related = e.relatedTarget as Node | null;
		if (container && related && container.contains(related)) return;
		isDragging = false;
	}

	async function handleDrop(e: DragEvent) {
		e.preventDefault();
		isDragging = false;
		const file = e.dataTransfer?.files?.[0];
		if (file) {
			await parseFile(file);
		}
	}

	async function handleTextParse() {
		if (!rawInputText.trim() || isParsing || isSaving) return;

		isParsing = true;
		parseError = null;
		successMsg = null;
		aiFallbackError = null;
		uploadedFilename = 'Pasted Text';
		stagedR2Key = null;

		try {
			const res = await fetch('/api/bills/parse', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: rawInputText, forceAi })
			});

			const result = await readJsonSafe<{
				error?: string;
				bill?: ParsedBill;
				parser_used?: ParserUsed;
				confidence?: BillParseConfidence;
				ai_fallback_error?: string;
			}>(res);

			if (!res.ok || result?.error || !result?.bill) {
				throw new Error(result?.error || `Failed to parse bill text (${res.status})`);
			}

			parsedBill = result.bill;
			parserUsed = result.parser_used ?? 'regex';
			parseConfidence = result.confidence ?? null;
			aiFallbackError = result.ai_fallback_error ?? null;
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Error processing bill text';
			parsedBill = null;
		} finally {
			isParsing = false;
		}
	}

	function addChargeLine() {
		if (!parsedBill) return;
		const newCharge: ParsedBillCharge = {
			charge_category: 'energy',
			charge_name: 'New Line Item',
			start_date: parsedBill.start_date,
			end_date: parsedBill.end_date,
			is_all_day: true,
			days_of_week: 'all',
			rate: 0.1,
			billed_kwh: 0,
			billed_amount: 0,
			is_credit: false
		};
		parsedBill.charges = [...parsedBill.charges, newCharge];
	}

	function removeChargeLine(index: number) {
		if (!parsedBill) return;
		parsedBill.charges = parsedBill.charges.filter((_, idx) => idx !== index);
	}

	function toggleChargeWindow(charge: ParsedBillCharge) {
		if (charge.is_all_day) {
			charge.is_all_day = false;
			charge.start_time = charge.start_time || '14:00';
			charge.end_time = charge.end_time || '19:00';
			charge.days_of_week = 'mon-fri';
		} else {
			charge.is_all_day = true;
			charge.start_time = undefined;
			charge.end_time = undefined;
			charge.days_of_week = 'all';
		}
	}

	function discardPreview() {
		parsedBill = null;
		stagedR2Key = null;
		parseConfidence = null;
		aiFallbackError = null;
	}

	async function saveBill() {
		if (isSaving || isParsing || isHistoryLoading) return;
		if (!parsedBill || !activeSiteId) {
			parseError = 'Please select a site and upload a valid bill.';
			return;
		}

		isSaving = true;
		savingHasPdf = Boolean(stagedR2Key);
		historyLoadingPhase = 'saving';
		parseError = null;
		successMsg = null;

		try {
			const res = await fetch('/api/bills/save', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					site_id: activeSiteId,
					bill: parsedBill,
					pdf_filename: uploadedFilename,
					staged_r2_key: stagedR2Key,
					parser_used: parserUsed
				})
			});

			const result = await readJsonSafe<{
				error?: string;
				r2_object_key?: string | null;
				savings?: { totalNetSavings?: number };
			}>(res);

			if (!res.ok || result?.error) {
				throw new Error(result?.error || `Failed to save bill (${res.status})`);
			}

			const archivedNote = result?.r2_object_key ? ' PDF archived to R2.' : '';
			successMsg = `Bill saved! Calculated Net Savings: $${(result?.savings?.totalNetSavings ?? 0).toFixed(2)}.${archivedNote}`;
			toasts.success(successMsg, { key: 'bills-action' });
			discardPreview();
			rawInputText = '';
			historyLoadingPhase = 'refreshing';

			const prefersReducedMotion =
				typeof window !== 'undefined' &&
				window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			billHistoryEl?.scrollIntoView({
				behavior: prefersReducedMotion ? 'auto' : 'smooth',
				block: 'nearest'
			});

			await invalidateAll();
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Error saving bill to database';
			toasts.error(parseError, { key: 'bills-action' });
		} finally {
			isSaving = false;
			savingHasPdf = false;
			historyLoadingPhase = null;
		}
	}

	async function deleteBill(billId: number) {
		if (isDeleting !== null || isHistoryLoading) return;
		if (!confirm('Are you sure you want to delete this bill, its PDF archive, and savings?')) {
			return;
		}

		isDeleting = billId;
		historyLoadingPhase = 'deleting';
		try {
			const res = await fetch(`/api/bills/${billId}`, { method: 'DELETE' });
			if (!res.ok) throw new Error('Failed to delete bill');
			if (expandedBillId === billId) {
				expandedBillId = null;
			}
			successMsg = 'Bill deleted successfully.';
			toasts.success(successMsg, { key: 'bills-action' });
			await invalidateAll();
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Failed to delete bill';
			toasts.error(parseError, { key: 'bills-action' });
		} finally {
			isDeleting = null;
			historyLoadingPhase = null;
		}
	}

	async function recalculateSavings(billId: number) {
		if (isRecalculating !== null || isHistoryLoading) return;
		isRecalculating = billId;
		historyLoadingPhase = 'recalculating';
		parseError = null;
		try {
			const res = await fetch(`/api/bills/${billId}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ site_id: activeSiteId })
			});
			const result = await readJsonSafe<{
				error?: string;
				savings?: { totalNetSavings?: number };
			}>(res);
			if (!res.ok || result?.error) {
				throw new Error(result?.error || `Recalculation failed (${res.status})`);
			}

			successMsg = `Recalculated bill savings: $${(result?.savings?.totalNetSavings ?? 0).toFixed(2)}`;
			toasts.success(successMsg, { key: 'bills-action' });
			await invalidateAll();
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Error recalculating savings';
			toasts.error(parseError, { key: 'bills-action' });
		} finally {
			isRecalculating = null;
			historyLoadingPhase = null;
		}
	}

	async function recalculateAllBills() {
		if (!activeSiteId || bills.length === 0 || isRecalculatingAll || isHistoryLoading) return;
		isRecalculatingAll = true;
		historyLoadingPhase = 'recalculating_all';
		parseError = null;
		successMsg = null;
		try {
			const res = await fetch('/api/bills/recalculate-all', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ site_id: activeSiteId })
			});
			const result = await readJsonSafe<{
				error?: string;
				count?: number;
				totalNetSavings?: number;
			}>(res);
			if (!res.ok || result?.error) {
				throw new Error(result?.error || `Bulk recalculation failed (${res.status})`);
			}

			const count = result?.count ?? bills.length;
			const total = result?.totalNetSavings ?? 0;
			successMsg = `Recalculated all ${count} statement${count === 1 ? '' : 's'} — Cumulative Net Savings: $${total.toFixed(2)}`;
			toasts.success(successMsg, { key: 'bills-action' });
			await invalidateAll();
		} catch (err: unknown) {
			parseError = err instanceof Error ? err.message : 'Error recalculating all bills';
			toasts.error(parseError, { key: 'bills-action' });
		} finally {
			isRecalculatingAll = false;
			historyLoadingPhase = null;
		}
	}
</script>

<svelte:head>
	<title>Utility Bills — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Utility Bills &amp; R2 Archive</h1>
			<p class="gw-subtitle">
				Upload electric bills from any utility (Regex fast-path + Gemini / Workers AI fallback),
				archive PDFs in R2, and cross-check against all 4 meter sources.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/compare" class="gw-btn gw-btn-secondary">4-Way Compare</a>
			<a href="/enphase/compare" class="gw-btn gw-btn-secondary">Enphase vs. Tesla</a>
			<a href="/savings" class="gw-btn gw-btn-primary">Savings &amp; Payback</a>
		</div>
	</header>

	{#if parseError}
		<div class="gw-alert gw-alert-danger">{parseError}</div>
	{/if}
	{#if successMsg}
		<div class="gw-alert gw-alert-ok">{successMsg}</div>
	{/if}

	{#if data.userSites.length > 0}
		<section class="gw-panel">
			<div class="gw-panel-body flex flex-wrap items-center justify-between gap-3 py-3">
				<div class="flex items-center gap-3">
					<label for="site-select" class="text-xs font-semibold text-[var(--color-ink-muted)]">
						Energy Site
					</label>
					<select
						id="site-select"
						value={activeSiteId}
						onchange={(e) => handleSiteChange((e.target as HTMLSelectElement).value)}
						disabled={isHistoryLoading}
						class="gw-select w-auto min-w-[220px] text-sm"
					>
						{#each data.userSites as site (site.site_id)}
							<option value={site.site_id}>{site.site_name || site.site_id}</option>
						{/each}
					</select>
				</div>
				<span class="gw-badge gw-badge-neutral gw-mono">
					{bills.length} archived bill{bills.length === 1 ? '' : 's'}
				</span>
			</div>
		</section>
	{/if}

	<!-- Ingestion Panel -->
	<section class="gw-panel">
		<div class="gw-panel-header">
			<div>
				<h2 class="gw-h2">Upload Utility Bill</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Consumers Energy PDFs parse locally via regex; other utilities fall back to AI extraction.
				</p>
			</div>
			<div class="flex flex-wrap items-center gap-4">
				<label
					class="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--color-ink-muted)]"
				>
					<input type="checkbox" bind:checked={forceAi} class="h-4 w-4" />
					Force AI Extraction
				</label>
				<button
					type="button"
					onclick={() => (pasteTextMode = !pasteTextMode)}
					class="gw-btn gw-btn-secondary gw-btn-sm"
				>
					{pasteTextMode ? 'Switch to PDF Upload' : 'Paste Bill Text'}
				</button>
			</div>
		</div>

		<div class="gw-panel-body">
			{#if !pasteTextMode}
				<div
					role="region"
					aria-label="Bill PDF upload dropzone"
					ondragover={handleDragOver}
					ondragleave={handleDragLeave}
					ondrop={handleDrop}
					class="rounded-[var(--radius-md)] border border-dashed p-8 text-center transition-colors {isDragging
						? 'border-[var(--color-accent-text)] bg-[var(--color-accent-tint)]'
						: 'border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] hover:border-[var(--color-accent-text)]'}"
				>
					<svg
						class="mx-auto h-10 w-10 text-[var(--color-ink-faint)]"
						stroke="currentColor"
						fill="none"
						viewBox="0 0 24 24"
						stroke-width="1.6"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
						<polyline points="14 2 14 8 20 8" />
						<line x1="12" y1="18" x2="12" y2="12" />
						<polyline points="9 15 12 12 15 15" />
					</svg>
					<div class="mt-3 flex justify-center text-sm">
						<label
							for="bill-file"
							class="inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-sm)] px-3 font-semibold text-[var(--color-accent-text)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--color-accent)] hover:underline"
						>
							<span>Upload bill PDF or drag &amp; drop here</span>
							<input
								id="bill-file"
								name="file"
								type="file"
								accept=".pdf,.txt"
								class="sr-only"
								onchange={handleFileUpload}
								disabled={isParsing}
							/>
						</label>
					</div>
					<p class="mt-1 text-xs text-[var(--color-ink-faint)]">
						PDF files are automatically archived to Cloudflare R2 upon saving.
					</p>
					{#if isParsing}
						<div
							role="status"
							aria-live="polite"
							class="mt-4 flex items-center justify-center gap-2 text-xs font-medium text-[var(--color-accent-text)]"
						>
							<span
								class="gw-route-dot animate-pulse bg-[var(--color-accent-text)]"
								aria-hidden="true"
							></span>
							{forceAi
								? 'Running AI extraction & staging PDF...'
								: 'Extracting bill text & verifying confidence...'}
						</div>
					{/if}
				</div>
			{:else}
				<div class="space-y-4">
					<div>
						<label for="raw-bill-text" class="gw-label">Paste Electric Bill Text</label>
						<textarea
							id="raw-bill-text"
							bind:value={rawInputText}
							rows="6"
							placeholder="Paste electric bill text lines here (e.g. 'Summer(Billed 07/31/2026 - 08/30/2026) ... Total Electric $63.71')"
							class="gw-textarea gw-mono text-xs"
						></textarea>
					</div>
					<button
						type="button"
						onclick={handleTextParse}
						disabled={isParsing || !rawInputText.trim()}
						class="gw-btn gw-btn-primary"
					>
						{isParsing ? 'Parsing...' : 'Parse Text'}
					</button>
				</div>
			{/if}
		</div>
	</section>

	<!-- Editable Parsed Preview Card -->
	{#if parsedBill}
		{const badge = $derived(parserBadgeInfo(parserUsed))}
		<section class="gw-panel border-[var(--color-accent-text)]">
			<div class="gw-panel-header">
				<div class="space-y-1.5">
					<div class="flex flex-wrap items-center gap-2">
						<span class={badge.classes}>Parser: {badge.label}</span>
						{#if parseConfidence?.highConfidence}
							<span class="gw-badge gw-badge-ok">High Confidence</span>
						{:else if parseConfidence}
							<span class="gw-badge gw-badge-warn">Review Recommended</span>
						{/if}
						{#if stagedR2Key}
							<span class="gw-badge gw-badge-grid">PDF Staged for R2</span>
						{/if}
						<span class="gw-mono text-xs text-[var(--color-ink-faint)]">
							{uploadedFilename || 'Uploaded bill'}
						</span>
					</div>
					<h2 class="gw-h2">Review &amp; Edit Extracted Bill</h2>
				</div>

				<div class="text-right">
					<div
						class="text-[11px] font-semibold tracking-wider text-[var(--color-ink-faint)] uppercase"
					>
						Total Electric Billed
					</div>
					<div class="gw-mono text-2xl font-bold text-[var(--color-ink)]">
						${Number(parsedBill.total_electric_billed || 0).toFixed(2)}
					</div>
					<div class="gw-mono text-xs text-[var(--color-ink-muted)]">
						Line Items Sum: ${previewChargesSum.toFixed(2)}
					</div>
				</div>
			</div>

			<div class="gw-panel-body space-y-5">
				{#if (parseConfidence && !parseConfidence.highConfidence) || aiFallbackError}
					<div class="gw-alert gw-alert-warn flex-col items-start text-xs">
						<div class="font-semibold">Verify extracted fields before saving:</div>
						<ul class="list-disc space-y-0.5 pl-4 text-[var(--color-ink-muted)]">
							{#if aiFallbackError}
								<li>AI fallback unavailable ({aiFallbackError}). Showing regex output.</li>
							{/if}
							{#if parseConfidence}
								{#each parseConfidence.reasons as reason, idx (idx)}
									<li>{reason}</li>
								{/each}
							{/if}
						</ul>
					</div>
				{/if}

				<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
					<div>
						<label for="edit-start-date" class="gw-label">Start Date</label>
						<input
							id="edit-start-date"
							type="date"
							bind:value={parsedBill.start_date}
							class="gw-input gw-input-sm"
						/>
					</div>
					<div>
						<label for="edit-end-date" class="gw-label">End Date</label>
						<input
							id="edit-end-date"
							type="date"
							bind:value={parsedBill.end_date}
							class="gw-input gw-input-sm"
						/>
					</div>
					<div>
						<label for="edit-season" class="gw-label">Season</label>
						<select id="edit-season" bind:value={parsedBill.season} class="gw-select gw-select-sm">
							<option value="Summer">Summer</option>
							<option value="Non-Summer">Non-Summer</option>
						</select>
					</div>
					<div>
						<label for="edit-meter" class="gw-label">Meter #</label>
						<input
							id="edit-meter"
							type="text"
							bind:value={parsedBill.meter_number}
							placeholder="Optional"
							class="gw-input gw-input-sm gw-mono"
						/>
					</div>
					<div>
						<label for="edit-import-kwh" class="gw-label">Import kWh</label>
						<input
							id="edit-import-kwh"
							type="number"
							step="0.001"
							bind:value={parsedBill.interval_usage_kwh}
							class="gw-input gw-input-sm gw-mono"
						/>
					</div>
					<div>
						<label for="edit-total-billed" class="gw-label">Total Billed ($)</label>
						<input
							id="edit-total-billed"
							type="number"
							step="0.01"
							bind:value={parsedBill.total_electric_billed}
							class="gw-input gw-input-sm gw-mono font-semibold"
						/>
					</div>
				</div>

				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap"
					tabindex="0"
					role="region"
					aria-label="Extracted bill line items"
				>
					<table class="gw-table text-xs">
						<thead>
							<tr>
								<th scope="col">Charge Name</th>
								<th scope="col">Category</th>
								<th scope="col">Rate Period</th>
								<th scope="col">TOU Window</th>
								<th scope="col" class="text-right">Rate ($/kWh)</th>
								<th scope="col" class="text-right">kWh</th>
								<th scope="col" class="text-right">Amount ($)</th>
								<th scope="col" class="text-center">Credit</th>
								<th scope="col" class="text-right">Action</th>
							</tr>
						</thead>
						<tbody>
							{#each parsedBill.charges as charge, idx (idx)}
								<tr>
									<td>
										<input
											type="text"
											aria-label="Charge name"
											bind:value={charge.charge_name}
											class="gw-input min-w-36 px-2 py-1 text-xs"
										/>
									</td>
									<td>
										<select
											aria-label="Charge category"
											bind:value={charge.charge_category}
											class="gw-select gw-select-sm w-auto min-w-[110px] capitalize"
										>
											<option value="energy">energy</option>
											<option value="surcharge">surcharge</option>
											<option value="credit">credit</option>
											<option value="fee">fee</option>
										</select>
									</td>
									<td>
										<div class="flex min-w-36 flex-col gap-1">
											<input
												type="date"
												aria-label={`Start date for ${charge.charge_name}`}
												bind:value={charge.start_date}
												class="gw-input gw-input-sm px-2 py-1 text-xs"
											/>
											<input
												type="date"
												aria-label={`End date for ${charge.charge_name}`}
												bind:value={charge.end_date}
												class="gw-input gw-input-sm px-2 py-1 text-xs"
											/>
										</div>
									</td>
									<td>
										<button
											type="button"
											onclick={() => toggleChargeWindow(charge)}
											aria-label={`Toggle TOU window for ${charge.charge_name}, currently ${charge.is_all_day ? 'All Day' : `${charge.start_time ?? '14:00'}-${charge.end_time ?? '19:00'}`}`}
											class="gw-badge min-h-8 px-2.5 {charge.is_all_day
												? 'gw-badge-neutral'
												: 'gw-badge-solar'}"
										>
											{charge.is_all_day
												? 'All Day'
												: `${charge.start_time ?? '14:00'}-${charge.end_time ?? '19:00'}`}
										</button>
									</td>
									<td class="text-right">
										<input
											type="number"
											step="0.000001"
											aria-label="Rate per kWh"
											bind:value={charge.rate}
											class="gw-input gw-mono w-24 px-2 py-1 text-right text-xs"
										/>
									</td>
									<td class="text-right">
										<input
											type="number"
											step="0.001"
											aria-label="Billed kWh"
											bind:value={charge.billed_kwh}
											class="gw-input gw-mono w-20 px-2 py-1 text-right text-xs"
										/>
									</td>
									<td class="text-right">
										<input
											type="number"
											step="0.01"
											aria-label="Billed amount"
											bind:value={charge.billed_amount}
											class="gw-input gw-mono w-20 px-2 py-1 text-right text-xs font-semibold"
										/>
									</td>
									<td class="text-center">
										<div class="inline-flex min-h-8 min-w-8 items-center justify-center">
											<input
												type="checkbox"
												aria-label={`Mark ${charge.charge_name} as credit`}
												bind:checked={charge.is_credit}
												class="h-5 w-5 cursor-pointer"
											/>
										</div>
									</td>
									<td class="text-right">
										<button
											type="button"
											onclick={() => removeChargeLine(idx)}
											aria-label={`Remove ${charge.charge_name}`}
											class="gw-btn gw-btn-danger gw-btn-sm"
										>
											Remove
										</button>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
					<div
						class="border-t border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-2"
					>
						<button
							type="button"
							onclick={addChargeLine}
							class="inline-flex min-h-9 items-center px-2 text-xs font-semibold text-[var(--color-accent-text)] hover:underline"
						>
							+ Add Charge Line
						</button>
					</div>
				</div>

				<div class="flex items-center justify-end gap-3">
					<button
						type="button"
						onclick={discardPreview}
						disabled={isSaving}
						class="gw-btn gw-btn-secondary"
					>
						Discard
					</button>
					<button
						type="button"
						onclick={saveBill}
						disabled={isSaving}
						class="gw-btn gw-btn-primary"
					>
						{isSaving ? 'Saving & Computing Savings...' : 'Save, Archive PDF & Calculate'}
					</button>
				</div>
			</div>
		</section>
	{/if}

	<!-- Uploaded Bills History Table -->
	<section bind:this={billHistoryEl} class="gw-panel" aria-busy={isHistoryLoading}>
		<div class="gw-panel-header">
			<div>
				<h2 id="bills-history-title" class="gw-h2">
					Bill History &amp; 4-Source Meter Cross-Check
				</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Compare each utility bill against UtilityAPI smart meter, Tesla Powerwall CTs, and Enphase
					microinverters.
				</p>
			</div>
			<div class="flex flex-wrap items-center gap-2">
				{#if isHistoryLoading}
					<span class="gw-badge gw-badge-grid">
						<span
							class="gw-route-dot animate-pulse bg-[var(--color-route-grid)]"
							aria-hidden="true"
						></span>
						Syncing
					</span>
				{/if}
				{#if bills.length > 0}
					<button
						type="button"
						onclick={recalculateAllBills}
						disabled={isHistoryLoading || isRecalculatingAll}
						class="gw-btn gw-btn-secondary gw-btn-sm"
					>
						{isRecalculatingAll ? 'Recalculating All…' : `Recalculate All (${bills.length})`}
					</button>
				{/if}
				<span class="gw-mono text-xs text-[var(--color-ink-faint)]">{bills.length} statements</span>
			</div>
		</div>

		{#if isHistoryLoading}
			<div class="gw-progress-track" aria-hidden="true">
				<div class="gw-progress-bar"></div>
			</div>
		{/if}

		<div class={['relative', isHistoryLoading && 'min-h-[15rem]']}>
			<div
				inert={isHistoryLoading}
				class={[
					'transition-opacity duration-150',
					isHistoryLoading && 'pointer-events-none opacity-35 select-none'
				]}
			>
				{#if bills.length === 0 && isHistoryLoading}
					<div class="gw-panel-body space-y-3" aria-hidden="true">
						{#each [1, 2, 3] as row (row)}
							<div class="flex animate-pulse gap-3">
								<span
									class="h-9 flex-1 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
								></span>
								<span
									class="h-9 w-24 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
								></span>
								<span
									class="h-9 w-28 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
								></span>
							</div>
						{/each}
					</div>
				{:else if bills.length === 0}
					<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
						No utility bills ingested yet. Upload a bill PDF above to get started.
					</div>
				{:else}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<div
						class="gw-table-wrap rounded-none border-0"
						tabindex="0"
						role="region"
						aria-labelledby="bills-history-title"
					>
						<table class="gw-table">
							<thead>
								<tr>
									<th scope="col">Billing Period</th>
									<th scope="col">Season &amp; Parser</th>
									<th scope="col" class="text-right">Actual Bill</th>
									<th scope="col" class="text-right">Avoided Cost</th>
									<th scope="col" class="text-right">Export Credit</th>
									<th scope="col" class="text-right">Net Savings</th>
									<th scope="col">4-Source Check</th>
									<th scope="col" class="text-right">Actions</th>
								</tr>
							</thead>
							<tbody>
								{#each bills as bill (bill.id)}
									{const pBadge = $derived(parserBadgeInfo(bill.parser_used))}
									{const rec = $derived(reconciliationsByBillId[bill.id])}
									{const rBadge = $derived(reconciliationBadge(rec?.status))}
									<tr>
										<th scope="row">
											<div class="gw-mono text-xs font-semibold text-[var(--color-ink)]">
												{bill.start_date} <span class="text-[var(--color-ink-faint)]">to</span>
												{bill.end_date}
											</div>
											{#if bill.pdf_filename}
												<div class="mt-0.5 text-[11px] font-normal text-[var(--color-ink-faint)]">
													{bill.pdf_filename}
												</div>
											{/if}
										</th>
										<td>
											<div class="flex flex-wrap items-center gap-1.5">
												<span
													class="gw-badge {bill.season === 'Summer'
														? 'gw-badge-solar'
														: 'gw-badge-grid'}"
												>
													{bill.season}
												</span>
												<span class={pBadge.classes}>{pBadge.label}</span>
											</div>
										</td>
										<td class="gw-mono text-right font-medium text-[var(--color-ink)]">
											${(bill.total_electric_billed ?? 0).toFixed(2)}
										</td>
										<td class="gw-mono text-right text-[var(--color-status-ok)]">
											+${(bill.calculated_avoided_cost ?? 0).toFixed(2)}
										</td>
										<td class="gw-mono text-right text-[var(--color-status-ok)]">
											+${(bill.calculated_export_credit ?? 0).toFixed(2)}
										</td>
										<td class="gw-mono text-right font-bold text-[var(--color-route-battery)]">
											${(bill.calculated_net_savings ?? 0).toFixed(2)}
										</td>
										<td>
											<button
												type="button"
												aria-expanded={expandedBillId === bill.id}
												aria-controls={`bill-reconcile-${bill.id}`}
												aria-label={`${expandedBillId === bill.id ? 'Hide' : 'Inspect'} 4-source check for ${bill.start_date} to ${bill.end_date}`}
												onclick={() =>
													(expandedBillId = expandedBillId === bill.id ? null : bill.id)
												}
												class="gw-btn gw-btn-secondary gw-btn-sm"
											>
												<span class={rBadge.classes}>{rBadge.label}</span>
												<span>{expandedBillId === bill.id ? 'Hide' : 'Inspect'}</span>
											</button>
										</td>
										<td class="text-right">
											<div class="flex flex-wrap items-center justify-end gap-2">
												{#if bill.hasPdf}
													<a
														href="/api/bills/{bill.id}/pdf"
														target="_blank"
														rel="noopener noreferrer"
														aria-label={`Open PDF for ${bill.start_date} to ${bill.end_date} (opens in new tab)`}
														class="gw-btn gw-btn-secondary gw-btn-sm"
													>
														PDF
													</a>
												{/if}
												<button
													type="button"
													onclick={() => recalculateSavings(bill.id)}
													disabled={isRecalculating === bill.id}
													aria-label={`Recalculate savings for ${bill.start_date} to ${bill.end_date}`}
													class="gw-btn gw-btn-ghost gw-btn-sm"
												>
													{isRecalculating === bill.id ? 'Working...' : 'Recalc'}
												</button>
												<button
													type="button"
													onclick={() => deleteBill(bill.id)}
													disabled={isDeleting === bill.id}
													aria-label={`Delete bill ${bill.start_date} to ${bill.end_date}`}
													class="gw-btn gw-btn-danger gw-btn-sm"
												>
													Delete
												</button>
											</div>
										</td>
									</tr>

									{#if expandedBillId === bill.id && rec}
										<tr id={`bill-reconcile-${bill.id}`} class="bg-[var(--color-surface-subtle)]">
											<td colspan="8" class="p-4">
												<div class="space-y-4">
													<div class="gw-kpi-strip">
														<div class="gw-kpi-cell">
															<div class="gw-kpi-label">1. Utility PDF</div>
															<dl class="mt-1 space-y-1 text-xs">
																<div class="flex justify-between">
																	<dt class="text-[var(--color-ink-muted)]">Billed Import</dt>
																	<dd class="gw-mono font-semibold">
																		{rec.billed.importKwh != null
																			? `${rec.billed.importKwh.toFixed(1)} kWh`
																			: '—'}
																	</dd>
																</div>
																<div class="flex justify-between">
																	<dt class="text-[var(--color-ink-muted)]">Billed Outflow</dt>
																	<dd class="gw-mono font-semibold">
																		{rec.billed.exportKwh != null
																			? `${rec.billed.exportKwh.toFixed(1)} kWh`
																			: '—'}
																	</dd>
																</div>
																<div class="flex justify-between">
																	<dt class="text-[var(--color-ink-muted)]">Total Billed</dt>
																	<dd class="gw-mono font-semibold">
																		${rec.billed.totalBilled.toFixed(2)}
																	</dd>
																</div>
															</dl>
														</div>

														<div class="gw-kpi-cell">
															<div class="gw-kpi-label text-[var(--color-route-grid)]">
																2. UtilityAPI Meter
															</div>
															{#if rec.utilityApi.hasData}
																<dl class="mt-1 space-y-1 text-xs">
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Fwd Import</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.utilityApi.fwdKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Rev Export</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.utilityApi.revKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">
																			Net ({rec.utilityApi.intervalCount} ints)
																		</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.utilityApi.netKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																</dl>
															{:else}
																<p class="mt-1 text-xs text-[var(--color-ink-faint)]">
																	No UtilityAPI intervals for period.
																</p>
															{/if}
														</div>

														<div class="gw-kpi-cell">
															<div class="gw-kpi-label text-[var(--color-route-battery)]">
																3. Tesla Powerwall
															</div>
															{#if rec.tesla.hasData}
																<dl class="mt-1 space-y-1 text-xs">
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Imp / Exp</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.tesla.gridImportKwh.toFixed(1)} /
																			{rec.tesla.gridExportKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Solar CT</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.tesla.solarProductionKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Peak Arb</dt>
																		<dd
																			class="gw-mono font-semibold text-[var(--color-route-battery)]"
																		>
																			{rec.tesla.batteryPeakArbitrageKwh.toFixed(1)} kWh (${rec.tesla.batteryPeakArbitrageSavings.toFixed(
																				2
																			)})
																		</dd>
																	</div>
																</dl>
															{:else}
																<p class="mt-1 text-xs text-[var(--color-ink-faint)]">
																	No Tesla intervals for period.
																</p>
															{/if}
														</div>

														<div class="gw-kpi-cell">
															<div class="gw-kpi-label text-[var(--color-route-solar)]">
																4. Enphase Micros
															</div>
															{#if rec.enphase.hasData}
																<dl class="mt-1 space-y-1 text-xs">
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Solar Output</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.enphase.solarProductionKwh.toFixed(1)} kWh
																		</dd>
																	</div>
																	<div class="flex justify-between">
																		<dt class="text-[var(--color-ink-muted)]">Days Logged</dt>
																		<dd class="gw-mono font-semibold">
																			{rec.enphase.dayCount} days
																		</dd>
																	</div>
																</dl>
															{:else}
																<p class="mt-1 text-xs text-[var(--color-ink-faint)]">
																	No Enphase daily data for period.
																</p>
															{/if}
														</div>
													</div>

													{#if rec.discrepancies.length > 0}
														<div class="space-y-1.5">
															{#each rec.discrepancies as flag (flag.code)}
																<div
																	class="gw-alert text-xs {flag.severity === 'alert'
																		? 'gw-alert-danger'
																		: 'gw-alert-warn'}"
																>
																	<div>
																		<span class="font-semibold">{flag.title}:</span>
																		{flag.message}
																	</div>
																</div>
															{/each}
														</div>
													{:else if rec.status === 'matched'}
														<div class="gw-alert gw-alert-ok text-xs">
															All available meters agree within 5% tolerance for this billing
															period.
														</div>
													{/if}
												</div>
											</td>
										</tr>
									{/if}
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</div>

			{#if isHistoryLoading && historyLoadingCopy}
				<div
					class="absolute inset-0 z-10 flex items-center justify-center bg-[color-mix(in_srgb,var(--color-surface)_82%,transparent)] p-6 backdrop-blur-[2px]"
				>
					<div
						class="w-full max-w-md rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] px-5 py-4"
					>
						<div class="flex items-center gap-3.5">
							<progress
								class="gw-spinner shrink-0"
								aria-label={historyLoadingCopy.title}
							></progress>
							<div class="min-w-0">
								<p class="font-display text-sm font-semibold text-[var(--color-ink)]">
									{historyLoadingCopy.title}
								</p>
								<p class="mt-0.5 text-xs text-[var(--color-ink-muted)]">
									{historyLoadingCopy.subtitle}
								</p>
							</div>
						</div>

						{#if historyLoadingCopy.showSaveSteps}
							<div
								class="gw-mono mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3 text-[11px]"
							>
								<span
									class={[
										'gw-badge',
										historyLoadingCopy.saveStepDone ? 'gw-badge-ok' : 'gw-badge-grid'
									]}
								>
									{#if historyLoadingCopy.saveStepDone}
										<svg
											width="12"
											height="12"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2.5"
											stroke-linecap="round"
											stroke-linejoin="round"
											aria-hidden="true"
										>
											<polyline points="20 6 9 17 4 12" />
										</svg>
									{/if}
									1. Save &amp; Calculate
								</span>
								<span
									class={[
										'gw-badge',
										historyLoadingCopy.saveStepDone ? 'gw-badge-grid' : 'gw-badge-neutral'
									]}
								>
									2. 4-Source Cross-Check
								</span>
							</div>
						{/if}
					</div>
				</div>
			{/if}
		</div>
	</section>
</div>
