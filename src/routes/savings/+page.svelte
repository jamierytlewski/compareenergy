<script lang="ts">
	import type { PageServerData } from './$types';
	import { goto, invalidateAll } from '$app/navigation';
	import { attachDialogDismissHandlers, closeModalDialog, openModalDialog } from '#lib/topLayer.ts';

	let { data }: { data: PageServerData } = $props();

	// Svelte 5 derived state from data
	const activeSiteId = $derived(data.activeSiteId);
	const paybackSummary = $derived(data.paybackSummary);
	const bills = $derived(data.bills);

	// Chronological order (oldest -> newest) for the Monthly Stacked Bar Chart
	const chronologicalBills = $derived([...bills].reverse());
	const maxChartBillValue = $derived(
		Math.max(
			100,
			...chronologicalBills.map((b) =>
				Math.max(
					b.counterfactual_bill ?? 0,
					(b.total_electric_billed ?? 0) + (b.calculated_net_savings ?? 0)
				)
			)
		)
	);

	// Local UI state
	let isSavingSettings = $state(false);
	let showSettingsModal = $state(false);
	let settingsDialogEl = $state<HTMLDialogElement | null>(null);
	let settingsError = $state<string | null>(null);
	let settingsSuccess = $state<string | null>(null);
	let hoveredMonthId = $state<number | null>(null);

	// Editable financial settings
	let netSystemCost = $state(25000);
	let installDate = $state('');
	let incentiveNotes = $state('');

	function openSettingsModal() {
		netSystemCost = paybackSummary?.netSystemCost ?? 25000;
		installDate = paybackSummary?.installDate ?? '';
		incentiveNotes = paybackSummary?.notes ?? '';
		settingsError = null;
		settingsSuccess = null;
		showSettingsModal = true;
	}

	function closeSettingsModal() {
		if (settingsDialogEl?.open) {
			void closeModalDialog(settingsDialogEl).then(() => {
				showSettingsModal = false;
			});
		} else {
			showSettingsModal = false;
		}
	}

	$effect(() => {
		const dialog = settingsDialogEl;
		if (!dialog) return;

		const detach = attachDialogDismissHandlers(dialog, () => {
			showSettingsModal = false;
		});
		const onNativeClose = () => {
			showSettingsModal = false;
		};
		dialog.addEventListener('close', onNativeClose);
		return () => {
			detach();
			dialog.removeEventListener('close', onNativeClose);
		};
	});

	$effect(() => {
		const dialog = settingsDialogEl;
		if (!dialog) return;
		if (showSettingsModal) {
			openModalDialog(dialog);
		} else if (dialog.open) {
			void closeModalDialog(dialog);
		}
	});

	// Cumulative calculations derived cleanly
	const totalActualPaid = $derived(
		bills.reduce((sum, b) => sum + (b.total_electric_billed ?? 0), 0)
	);
	const totalCounterfactual = $derived(
		bills.reduce((sum, b) => sum + (b.counterfactual_bill ?? 0), 0)
	);
	const totalAvoided = $derived(
		paybackSummary?.cumulativeAvoidedCost ??
			bills.reduce((sum, b) => sum + (b.calculated_avoided_cost ?? 0), 0)
	);
	const totalExports = $derived(
		paybackSummary?.cumulativeExportCredits ??
			bills.reduce((sum, b) => sum + (b.calculated_export_credit ?? 0), 0)
	);
	const totalSaved = $derived(paybackSummary?.totalSavingsToDate ?? 0);
	const percentPaidOff = $derived(paybackSummary?.percentPaidOff ?? 0);
	const remainingBalance = $derived(paybackSummary?.remainingBalance ?? 0);
	const currentSystemCost = $derived(paybackSummary?.netSystemCost ?? 25000);

	const summerAvg = $derived(paybackSummary?.averageSummerMonthlySavings ?? 0);
	const nonSummerAvg = $derived(paybackSummary?.averageNonSummerMonthlySavings ?? 0);
	const seasonalUpliftPct = $derived(
		nonSummerAvg > 0 ? Math.round(((summerAvg - nonSummerAvg) / nonSummerAvg) * 100) : 0
	);

	let closeSettingsTimer: ReturnType<typeof setTimeout> | undefined;

	$effect(() => {
		return () => {
			if (closeSettingsTimer) clearTimeout(closeSettingsTimer);
		};
	});

	async function saveFinancialSettings(e: Event) {
		e.preventDefault();
		if (!activeSiteId || isSavingSettings) return;

		isSavingSettings = true;
		settingsError = null;
		settingsSuccess = null;

		try {
			const res = await fetch('/api/settings/financial', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					site_id: activeSiteId,
					net_system_cost: Number(netSystemCost),
					install_date: installDate || null,
					notes: incentiveNotes.trim() || null
				})
			});

			const rawText = await res.text();
			let result: { error?: string } = {};
			if (rawText) {
				try {
					result = JSON.parse(rawText) as { error?: string };
				} catch {
					result = {};
				}
			}
			if (!res.ok || result.error) {
				throw new Error(result.error || `Failed to save settings (${res.status})`);
			}

			settingsSuccess = 'Settings saved!';
			await invalidateAll();
			if (closeSettingsTimer) clearTimeout(closeSettingsTimer);
			closeSettingsTimer = setTimeout(() => {
				showSettingsModal = false;
				settingsSuccess = null;
			}, 500);
		} catch (err: unknown) {
			settingsError = err instanceof Error ? err.message : 'Error updating financial settings';
		} finally {
			isSavingSettings = false;
		}
	}

	function handleSiteChange(siteId: string) {
		goto(`/savings?site_id=${siteId}`);
	}
</script>

<svelte:head>
	<title>Solar Payback &amp; Savings — CompareEnergy</title>
</svelte:head>

<div class="gw-page">
	<header class="gw-page-header">
		<div>
			<h1 class="gw-h1">Solar Payback &amp; Savings</h1>
			<p class="gw-subtitle">
				Track cumulative avoided grid costs, export credits, Summer vs. Non-Summer TOU efficiency,
				and 4-source meter reconciliation.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href="/compare" class="gw-btn gw-btn-secondary">4-Way Compare</a>
			<a href="/enphase/compare" class="gw-btn gw-btn-secondary">Enphase vs. Tesla</a>
			<a href="/bills" class="gw-btn gw-btn-primary">Upload Bills</a>
		</div>
	</header>

	<!-- Site Selection and Config Action -->
	<section class="gw-panel">
		<div
			class="gw-panel-body flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
		>
			<div class="flex items-center gap-3">
				<label
					for="savings-site-select"
					class="text-xs font-semibold text-[var(--color-ink-muted)]"
				>
					Energy Site
				</label>
				<select
					id="savings-site-select"
					value={activeSiteId}
					onchange={(e) => handleSiteChange((e.target as HTMLSelectElement).value)}
					class="gw-select w-auto min-w-[220px] text-sm"
				>
					{#each data.userSites as site (site.site_id)}
						<option value={site.site_id}>{site.site_name || site.site_id}</option>
					{/each}
				</select>
			</div>

			<button type="button" onclick={openSettingsModal} class="gw-btn gw-btn-secondary">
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
					<circle cx="12" cy="12" r="3" />
					<path
						d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"
					/>
				</svg>
				<span>Configure Investment (${currentSystemCost.toLocaleString()})</span>
			</button>
		</div>
	</section>

	<!-- Payback Progress Hero -->
	<section class="gw-panel">
		<div class="gw-panel-body space-y-5">
			<div class="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
				<div>
					<h2 class="gw-h1 text-[var(--color-route-battery)]">
						{percentPaidOff.toFixed(1)}% Paid Off
					</h2>
					<p class="mt-1 text-sm text-[var(--color-ink-muted)]">
						<span class="gw-mono font-semibold text-[var(--color-ink)]">
							${totalSaved.toLocaleString('en-US', { minimumFractionDigits: 2 })}
						</span>
						saved of
						<span class="gw-mono font-semibold text-[var(--color-ink)]">
							${currentSystemCost.toLocaleString()}
						</span>
						net investment
						{#if paybackSummary?.installDate}
							<span class="text-[var(--color-ink-faint)]">
								· Installed {paybackSummary.installDate}
							</span>
						{/if}
					</p>
					{#if paybackSummary?.notes}
						<span class="gw-badge gw-badge-grid mt-2">Incentives: {paybackSummary.notes}</span>
					{/if}
				</div>

				<div class="gw-kpi-strip w-full lg:w-auto">
					<div class="gw-kpi-cell">
						<div class="gw-kpi-label">Remaining Balance</div>
						<div class="gw-kpi-value text-lg">
							${remainingBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}
						</div>
					</div>
					<div class="gw-kpi-cell">
						<div class="gw-kpi-label">Avg Monthly</div>
						<div class="gw-kpi-value text-lg text-[var(--color-route-battery)]">
							${(paybackSummary?.averageMonthlySavings ?? 0).toFixed(2)}/mo
						</div>
					</div>
					<div class="gw-kpi-cell">
						<div class="gw-kpi-label">Projected Annual</div>
						<div class="gw-kpi-value text-lg text-[var(--color-status-ok)]">
							${(paybackSummary?.projectedAnnualSavings ?? 0).toLocaleString('en-US', {
								minimumFractionDigits: 0
							})}/yr
						</div>
					</div>
					<div class="gw-kpi-cell">
						<div class="gw-kpi-label">Est. Break-Even</div>
						<div class="gw-kpi-value text-lg text-[var(--color-route-grid)]">
							{paybackSummary?.estimatedBreakEvenDate ?? 'Calculating...'}
						</div>
						{#if paybackSummary?.projectedYearsToBreakEven != null}
							<p class="gw-kpi-meta gw-mono">
								~{paybackSummary.projectedYearsToBreakEven} yrs left
							</p>
						{/if}
					</div>
				</div>
			</div>

			<div>
				<div
					role="progressbar"
					aria-label="Solar investment payback progress"
					aria-valuenow={Math.round(Math.min(100, percentPaidOff))}
					aria-valuemin={0}
					aria-valuemax={100}
					class="h-3 w-full overflow-hidden rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)]"
				>
					<div
						class="h-full bg-[var(--color-route-battery)] transition-all duration-500"
						style:width="{Math.min(100, percentPaidOff)}%"
					></div>
				</div>
				<div class="gw-mono mt-1.5 flex justify-between text-[11px] text-[var(--color-ink-faint)]">
					<span>$0 Saved</span>
					<span>Break-Even: ${currentSystemCost.toLocaleString()}</span>
				</div>
			</div>
		</div>
	</section>

	<!-- Counterfactual & Seasonal TOU Efficiency Row -->
	<section class="gw-kpi-strip gw-kpi-strip-3">
		<div class="gw-kpi-cell justify-between gap-4">
			<div>
				<div class="gw-kpi-label">
					<span>Actual Electric Bills</span>
					<span class="gw-badge gw-badge-grid">With Solar &amp; PW</span>
				</div>
				<div class="gw-kpi-value mt-2">
					${totalActualPaid.toLocaleString('en-US', { minimumFractionDigits: 2 })}
				</div>
				<p class="gw-kpi-meta mt-1">
					Across {bills.length} recorded statement{bills.length === 1 ? '' : 's'}
				</p>
			</div>
			<div class="space-y-1.5 border-t border-[var(--color-border)] pt-3 text-xs">
				<div class="flex justify-between text-[var(--color-ink-muted)]">
					<span>Cumulative Avoided Cost</span>
					<span class="gw-mono font-semibold text-[var(--color-status-ok)]">
						+${totalAvoided.toFixed(2)}
					</span>
				</div>
				<div class="flex justify-between text-[var(--color-ink-muted)]">
					<span>Cumulative Export Credits</span>
					<span class="gw-mono font-semibold text-[var(--color-status-ok)]">
						+${totalExports.toFixed(2)}
					</span>
				</div>
			</div>
		</div>

		<div class="gw-kpi-cell justify-between gap-4">
			<div>
				<div class="gw-kpi-label">
					<span>Counterfactual Bill</span>
					<span class="gw-badge gw-badge-solar">Without Solar/PW</span>
				</div>
				<div class="gw-kpi-value mt-2 text-[var(--color-route-solar)]">
					${totalCounterfactual.toLocaleString('en-US', { minimumFractionDigits: 2 })}
				</div>
				<p class="gw-kpi-meta mt-1">
					Estimated utility cost without solar self-consumption &amp; battery peak shifting
				</p>
			</div>
			<div class="space-y-1.5 border-t border-[var(--color-border)] pt-3 text-xs">
				<div class="flex justify-between text-[var(--color-ink-muted)]">
					<span>Net Direct Savings</span>
					<span class="gw-mono font-bold text-[var(--color-route-battery)]">
						${totalSaved.toLocaleString('en-US', { minimumFractionDigits: 2 })}
					</span>
				</div>
				<div class="flex justify-between text-[var(--color-ink-muted)]">
					<span>Electric Bill Reduction</span>
					<span class="gw-mono font-semibold text-[var(--color-ink)]">
						{totalCounterfactual > 0 ? ((totalSaved / totalCounterfactual) * 100).toFixed(1) : 0}%
						less
					</span>
				</div>
			</div>
		</div>

		<div class="gw-kpi-cell justify-between gap-4">
			<div>
				<div class="gw-kpi-label">
					<span>Seasonal TOU Efficiency</span>
					<span class="gw-badge gw-badge-battery">Summer vs Winter</span>
				</div>
				<div class="mt-3 grid grid-cols-2 gap-2.5">
					<div
						class="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2.5"
					>
						<div
							class="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-route-solar)] uppercase"
						>
							<span class="gw-route-dot bg-[var(--color-route-solar)]" aria-hidden="true"></span>
							Summer Avg
						</div>
						<div class="gw-mono mt-1 text-lg font-bold text-[var(--color-ink)]">
							${summerAvg.toFixed(2)}
						</div>
						<div class="text-[11px] text-[var(--color-ink-faint)]">
							{paybackSummary?.summerBillCount ?? 0} bill{(paybackSummary?.summerBillCount ?? 0) ===
							1
								? ''
								: 's'}
						</div>
					</div>

					<div
						class="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-2.5"
					>
						<div
							class="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-route-grid)] uppercase"
						>
							<span class="gw-route-dot bg-[var(--color-route-grid)]" aria-hidden="true"></span>
							Non-Summer
						</div>
						<div class="gw-mono mt-1 text-lg font-bold text-[var(--color-ink)]">
							${nonSummerAvg.toFixed(2)}
						</div>
						<div class="text-[11px] text-[var(--color-ink-faint)]">
							{paybackSummary?.nonSummerBillCount ?? 0} bill{(paybackSummary?.nonSummerBillCount ??
								0) === 1
								? ''
								: 's'}
						</div>
					</div>
				</div>
			</div>
			<p class="text-xs text-[var(--color-ink-muted)]">
				{#if seasonalUpliftPct > 0}
					Summer TOU peak-shaving yields
					<strong class="text-[var(--color-status-ok)]">+{seasonalUpliftPct}%</strong>
					higher monthly savings than Non-Summer months.
				{:else}
					Upload both Summer (Jun–Sep) and Non-Summer bills to benchmark seasonal TOU uplift.
				{/if}
			</p>
		</div>
	</section>

	<!-- Monthly Stacked Bar Chart -->
	{#if chronologicalBills.length > 0}
		<section class="gw-panel">
			<div class="gw-panel-header">
				<div>
					<h2 class="gw-h2">Monthly Bill vs. Savings Stacked Comparison</h2>
					<p class="text-xs text-[var(--color-ink-muted)]">
						Actual Bill Paid + Net Solar/Battery Savings compared side-by-side with Counterfactual
						Bill
					</p>
				</div>
				<div class="flex flex-wrap items-center gap-4 text-xs text-[var(--color-ink-muted)]">
					<span class="flex items-center gap-1.5">
						<span class="gw-route-dot bg-[var(--color-ink-faint)]" aria-hidden="true"></span>
						Actual Paid
					</span>
					<span class="flex items-center gap-1.5">
						<span class="gw-route-dot bg-[var(--color-route-battery)]" aria-hidden="true"></span>
						Net Solar/PW Savings
					</span>
					<span class="flex items-center gap-1.5">
						<span class="gw-route-dot bg-[var(--color-route-solar)]" aria-hidden="true"></span>
						Counterfactual Bill
					</span>
				</div>
			</div>

			<div class="gw-panel-body overflow-x-auto">
				<div class="flex min-w-[520px] items-end gap-4 pt-4 pb-2" style:height="240px">
					{#each chronologicalBills as bill (bill.id)}
						{@const actual = Math.max(0, bill.total_electric_billed ?? 0)}
						{@const saved = Math.max(0, bill.calculated_net_savings ?? 0)}
						{@const counter = Math.max(0, bill.counterfactual_bill ?? 0)}
						{@const actualPct = (actual / maxChartBillValue) * 100}
						{@const savedPct = (saved / maxChartBillValue) * 100}
						{@const counterPct = (counter / maxChartBillValue) * 100}
						<button
							type="button"
							aria-pressed={hoveredMonthId === bill.id}
							aria-label={`${bill.start_date.slice(0, 7)}: actual paid $${actual.toFixed(0)}, net saved $${saved.toFixed(0)}, counterfactual $${counter.toFixed(0)}`}
							onmouseenter={() => (hoveredMonthId = bill.id)}
							onmouseleave={() => (hoveredMonthId = null)}
							onfocus={() => (hoveredMonthId = bill.id)}
							onblur={() => (hoveredMonthId = null)}
							onclick={() => (hoveredMonthId = hoveredMonthId === bill.id ? null : bill.id)}
							class="flex h-full flex-1 cursor-pointer flex-col items-center justify-end gap-1.5 rounded-[var(--radius-sm)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
						>
							<span class="flex h-44 w-full items-end justify-center gap-1.5">
								<span
									class="flex h-full w-7 flex-col justify-end overflow-hidden rounded-t-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)]"
								>
									<span
										class="block w-full bg-[var(--color-route-battery)] transition-all"
										style:height="{Math.min(100, savedPct)}%"
										title="Net Savings: ${saved.toFixed(2)}"
									></span>
									<span
										class="block w-full bg-[var(--color-ink-faint)] transition-all"
										style:height="{Math.min(100, actualPct)}%"
										title="Actual Bill: ${actual.toFixed(2)}"
									></span>
								</span>
								<span
									class="flex h-full w-4 flex-col justify-end overflow-hidden rounded-t-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)]"
								>
									<span
										class="block w-full bg-[var(--color-route-solar)] transition-all"
										style:height="{Math.min(100, counterPct)}%"
										title="Without Solar/PW: ${counter.toFixed(2)}"
									></span>
								</span>
							</span>
							<span
								class="gw-mono text-center text-[11px] font-medium text-[var(--color-ink-muted)]"
							>
								{bill.start_date.slice(0, 7)}
							</span>
							{#if hoveredMonthId === bill.id}
								<span class="gw-mono text-[11px] font-semibold text-[var(--color-route-battery)]">
									Saved ${saved.toFixed(0)}
								</span>
							{:else}
								<span class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
									${actual.toFixed(0)} / ${counter.toFixed(0)}
								</span>
							{/if}
						</button>
					{/each}
				</div>
			</div>
		</section>
	{/if}

	<!-- Billing-Period Meter Reconciliation Summary Table -->
	{#await data.reconciliations}
		<section class="gw-panel" aria-busy="true">
			<div class="gw-panel-header">
				<div>
					<h2 class="gw-h2">Billing-Period 4-Source Meter Reconciliation</h2>
					<p class="text-xs text-[var(--color-ink-muted)]">
						Checking utility, battery, and solar meter data…
					</p>
				</div>
			</div>
			<div class="gw-panel-body space-y-3" role="status" aria-live="polite">
				<span class="sr-only">Loading meter reconciliation data</span>
				{#each [1, 2, 3] as row (row)}
					<div class="flex animate-pulse gap-3" aria-hidden="true">
						<span class="h-8 flex-1 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
						></span>
						<span class="h-8 w-24 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
						></span>
						<span class="h-8 w-32 rounded-[var(--radius-sm)] bg-[var(--color-surface-subtle)]"
						></span>
					</div>
				{/each}
			</div>
		</section>
	{:then reconciliations}
		{#if reconciliations.length > 0}
			<section class="gw-panel">
				<div class="gw-panel-header">
					<div>
						<h2 id="savings-reconcile-title" class="gw-h2">
							Billing-Period 4-Source Meter Reconciliation
						</h2>
						<p class="text-xs text-[var(--color-ink-muted)]">
							Cross-checks billed utility kWh against UtilityAPI smart meter, Tesla Powerwall CTs,
							and Enphase microinverters.
						</p>
					</div>
					<span class="gw-mono text-xs text-[var(--color-ink-faint)]">
						{reconciliations.length} periods
					</span>
				</div>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div
					class="gw-table-wrap rounded-none border-0"
					tabindex="0"
					role="region"
					aria-labelledby="savings-reconcile-title"
				>
					<table class="gw-table gw-table-stack text-xs">
						<thead>
							<tr>
								<th scope="col">Period</th>
								<th scope="col" class="text-right">PDF Import / Export</th>
								<th scope="col" class="text-right">UtilityAPI Fwd / Rev</th>
								<th scope="col" class="text-right">Tesla Grid Imp / Exp</th>
								<th scope="col" class="text-right">Battery Peak Arb.</th>
								<th scope="col" class="text-right">Solar (Enphase / Tesla)</th>
								<th scope="col" class="text-right">Status</th>
							</tr>
						</thead>
						<tbody>
							{#each reconciliations as rec (rec.billId)}
								<tr>
									<th scope="row" class="gw-mono">{rec.startDate} &rarr; {rec.endDate}</th>
									<td data-label="PDF Imp / Exp" class="gw-mono text-right">
										{rec.billed.importKwh != null ? rec.billed.importKwh.toFixed(1) : '—'} /
										{rec.billed.exportKwh != null ? rec.billed.exportKwh.toFixed(1) : '—'} kWh
									</td>
									<td data-label="UtilityAPI" class="gw-mono text-right">
										{#if rec.utilityApi.hasData}
											{rec.utilityApi.fwdKwh.toFixed(1)} / {rec.utilityApi.revKwh.toFixed(1)} kWh
										{:else}
											<span class="text-[var(--color-ink-faint)]">No data</span>
										{/if}
									</td>
									<td data-label="Tesla Grid" class="gw-mono text-right">
										{#if rec.tesla.hasData}
											{rec.tesla.gridImportKwh.toFixed(1)} / {rec.tesla.gridExportKwh.toFixed(1)} kWh
										{:else}
											<span class="text-[var(--color-ink-faint)]">No data</span>
										{/if}
									</td>
									<td
										data-label="Peak Arbitrage"
										class="gw-mono text-right text-[var(--color-route-battery)]"
									>
										{#if rec.tesla.hasData}
											{rec.tesla.batteryPeakArbitrageKwh.toFixed(1)} kWh (${rec.tesla.batteryPeakArbitrageSavings.toFixed(
												2
											)})
										{:else}
											—
										{/if}
									</td>
									<td data-label="Solar (Enp/Tes)" class="gw-mono text-right">
										{rec.enphase.hasData ? `${rec.enphase.solarProductionKwh.toFixed(1)}` : '—'} /
										{rec.tesla.hasData ? `${rec.tesla.solarProductionKwh.toFixed(1)}` : '—'} kWh
									</td>
									<td data-label="Status" class="text-right">
										<span
											class="gw-badge {rec.status === 'alert'
												? 'gw-badge-hvac'
												: rec.status === 'warning'
													? 'gw-badge-warn'
													: rec.status === 'matched'
														? 'gw-badge-ok'
														: 'gw-badge-neutral'}"
										>
											{rec.status === 'matched'
												? 'Matched'
												: rec.status === 'warning'
													? `${rec.discrepancies.length} Drift`
													: rec.status === 'alert'
														? `${rec.discrepancies.length} Alert`
														: 'Partial'}
										</span>
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>
		{/if}
	{:catch}
		<section class="gw-panel">
			<div class="gw-panel-body">
				<div role="alert" class="gw-alert gw-alert-warn text-sm">
					Meter reconciliation is temporarily unavailable. Your savings summary and bill history are
					still ready.
				</div>
			</div>
		</section>
	{/await}

	<!-- Statement-by-Statement Breakdown -->
	<section class="gw-panel">
		<div class="gw-panel-header">
			<h2 id="savings-statements-title" class="gw-h2">Monthly Statement Savings Breakdown</h2>
			<span class="gw-mono text-xs text-[var(--color-ink-faint)]">{bills.length} statements</span>
		</div>

		{#if bills.length === 0}
			<div class="gw-panel-body py-10 text-center text-sm text-[var(--color-ink-muted)]">
				No utility bills uploaded for this site yet.
				<a href="/bills" class="ml-1 font-semibold text-[var(--color-accent-text)] hover:underline">
					Upload a bill here
				</a> to start tracking savings.
			</div>
		{:else}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="gw-table-wrap rounded-none border-0"
				tabindex="0"
				role="region"
				aria-labelledby="savings-statements-title"
			>
				<table class="gw-table gw-table-stack">
					<thead>
						<tr>
							<th scope="col">Billing Period</th>
							<th scope="col">Season</th>
							<th scope="col" class="text-right">Actual Paid</th>
							<th scope="col" class="text-right">Avoided Cost</th>
							<th scope="col" class="text-right">Export Credit</th>
							<th scope="col" class="text-right">Total Saved</th>
							<th scope="col" class="text-right">Counterfactual Bill</th>
						</tr>
					</thead>
					<tbody>
						{#each bills as bill (bill.id)}
							<tr>
								<th scope="row" class="gw-mono">
									{bill.start_date} <span class="text-[var(--color-ink-faint)]">to</span>
									{bill.end_date}
								</th>
								<td data-label="Season">
									<span
										class="gw-badge {bill.season === 'Summer' ? 'gw-badge-solar' : 'gw-badge-grid'}"
									>
										{bill.season}
									</span>
								</td>
								<td data-label="Actual Paid" class="gw-mono text-right text-[var(--color-ink)]">
									${(bill.total_electric_billed ?? 0).toFixed(2)}
								</td>
								<td
									data-label="Avoided Cost"
									class="gw-mono text-right text-[var(--color-status-ok)]"
								>
									+${(bill.calculated_avoided_cost ?? 0).toFixed(2)}
								</td>
								<td
									data-label="Export Credit"
									class="gw-mono text-right text-[var(--color-status-ok)]"
								>
									+${(bill.calculated_export_credit ?? 0).toFixed(2)}
								</td>
								<td
									data-label="Total Saved"
									class="gw-mono text-right font-bold text-[var(--color-route-battery)]"
								>
									${(bill.calculated_net_savings ?? 0).toFixed(2)}
								</td>
								<td
									data-label="Counterfactual"
									class="gw-mono text-right text-[var(--color-ink-muted)]"
								>
									${(bill.counterfactual_bill ?? 0).toFixed(2)}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>

	<!-- Native Top-Layer Financial Settings Dialog (dialog + light-dismiss + animate-to-from-top-layer) -->
	<dialog
		bind:this={settingsDialogEl}
		id="financial-settings-dialog"
		closedby="any"
		aria-labelledby="financial-settings-title"
		class="gw-dialog"
	>
		<header
			class="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-5 py-4"
		>
			<h2 id="financial-settings-title" class="gw-h2">System Investment Settings</h2>
			<button
				type="button"
				onclick={closeSettingsModal}
				aria-label="Close system investment settings"
				class="gw-btn gw-btn-ghost gw-btn-sm"
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					aria-hidden="true"
				>
					<path d="M18 6 6 18" />
					<path d="m6 6 12 12" />
				</svg>
			</button>
		</header>

		<div class="p-5">
			{#if settingsError}
				<div role="alert" class="gw-alert gw-alert-danger mb-4 text-xs">{settingsError}</div>
			{/if}
			{#if settingsSuccess}
				<div role="status" aria-live="polite" class="gw-alert gw-alert-ok mb-4 text-xs">
					{settingsSuccess}
				</div>
			{/if}

			<form onsubmit={saveFinancialSettings} class="space-y-4">
				<div>
					<label for="cost-input" class="gw-label">Net System Cost ($)</label>
					<p id="cost-input-help" class="mb-1.5 text-xs text-[var(--color-ink-faint)]">
						Total installation cost after federal tax credit &amp; rebates
					</p>
					<input
						id="cost-input"
						type="number"
						step="100"
						bind:value={netSystemCost}
						aria-describedby="cost-input-help"
						required
						class="gw-input gw-mono text-sm"
					/>
				</div>

				<div>
					<label for="install-date-input" class="gw-label">Installation Date (Optional)</label>
					<input
						id="install-date-input"
						type="date"
						bind:value={installDate}
						class="gw-input text-sm"
					/>
				</div>

				<div>
					<label for="incentive-notes-input" class="gw-label">
						Federal / Utility Incentive Notes (Optional)
					</label>
					<textarea
						id="incentive-notes-input"
						rows="2"
						bind:value={incentiveNotes}
						placeholder="e.g. 30% Federal ITC ($10,500) + $500 utility battery rebate"
						class="gw-textarea text-sm"></textarea>
				</div>

				<div class="flex justify-end gap-2 border-t border-[var(--color-border)] pt-4">
					<button type="button" onclick={closeSettingsModal} class="gw-btn gw-btn-secondary">
						Cancel
					</button>
					<button type="submit" disabled={isSavingSettings} class="gw-btn gw-btn-primary">
						{isSavingSettings ? 'Saving...' : 'Save Settings'}
					</button>
				</div>
			</form>
		</div>
	</dialog>
</div>
