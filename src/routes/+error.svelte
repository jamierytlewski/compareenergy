<script lang="ts">
	import { getContext } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';

	type BreakerPhase = 'open' | 'closing' | 'faulting';
	type CopyStatus = 'idle' | 'copied' | 'failed';

	const openAskDrawer = getContext<((prompt?: string) => void) | undefined>('ask-energy');

	let status = $derived(page.status || 500);
	let pathname = $derived.by(() => {
		const raw = page.url.pathname || '/';
		try {
			return decodeURIComponent(raw);
		} catch {
			return raw;
		}
	});
	let fullPath = $derived(`${pathname}${page.url.search}`);
	let errorMessage = $derived(page.error?.message?.trim() || '');

	let isNotFound = $derived(status === 404);
	let isRateLimited = $derived(status === 429);
	let isAuthLocked = $derived(status === 401 || status === 403);

	let headingTitle = $derived(
		isNotFound
			? 'Open Circuit — Route Not Energized'
			: isRateLimited
				? 'Current Limiter Active — Too Many Requests'
				: isAuthLocked
					? 'Interlock Engaged — Access Locked Out'
					: 'Main Breaker Tripped — Grid Fault'
	);

	let subtitleCopy = $derived(
		isNotFound
			? 'No meter route or telemetry panel is wired to'
			: isRateLimited
				? 'Request rate limit exceeded on'
				: isAuthLocked
					? 'Safety lockout is active on'
					: 'An unexpected fault interrupted execution on'
	);

	let panelHeading = $derived(
		isNotFound
			? 'Circuit Bus Telemetry'
			: isRateLimited
				? 'Rate Limiter Telemetry'
				: isAuthLocked
					? 'Lockout Status'
					: 'Fault Telemetry'
	);

	let statusBadge = $derived(
		isNotFound
			? { label: `HTTP ${status} · OPEN`, classes: 'gw-badge gw-badge-grid' }
			: isRateLimited
				? { label: `HTTP ${status} · THROTTLED`, classes: 'gw-badge gw-badge-warn' }
				: isAuthLocked
					? { label: `HTTP ${status} · LOTO`, classes: 'gw-badge gw-badge-warn' }
					: { label: `HTTP ${status} · TRIPPED`, classes: 'gw-badge gw-badge-hvac' }
	);

	let busLoadLabel = $derived(
		isNotFound ? '0.00 kW' : isRateLimited ? 'LIMITED' : isAuthLocked ? 'LOCKED' : 'FAULT'
	);

	let truncatedPath = $derived.by(() => {
		const chars = Array.from(pathname);
		if (chars.length <= 22) return pathname;
		return `${chars.slice(0, 19).join('')}...`;
	});

	let loginHref = $derived(`/login?redirect=${encodeURIComponent(fullPath)}`);

	let breakerPhase = $state<BreakerPhase>('open');
	let tripCount = $state(0);
	let copyStatus = $state<CopyStatus>('idle');
	let isPageHidden = $state(false);

	let voltageLabel = $derived(
		breakerPhase === 'closing' ? '240.0 V' : breakerPhase === 'faulting' ? '0.0 V · FAULT' : '0.0 V'
	);
	let voltageScale = $derived(breakerPhase === 'closing' ? 1 : 0);

	let closeTimer: ReturnType<typeof setTimeout> | undefined;
	let resetTimer: ReturnType<typeof setTimeout> | undefined;
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	function clearTimers() {
		if (closeTimer) clearTimeout(closeTimer);
		if (resetTimer) clearTimeout(resetTimer);
		if (copyTimer) clearTimeout(copyTimer);
		closeTimer = undefined;
		resetTimer = undefined;
		copyTimer = undefined;
	}

	$effect(() => {
		if (typeof document !== 'undefined') {
			isPageHidden = document.hidden;
		}
		return () => {
			clearTimers();
		};
	});

	let diagnosticNote = $derived.by(() => {
		if (!isNotFound) return '';
		if (tripCount === 0) {
			return `Branch ${truncatedPath} sits unenergized. Flip the breaker to test continuity.`;
		}
		const messages = [
			`Breaker tripped back open. Enphase reports 0 microinverters wired to ${pathname}.`,
			`Powerwall CT clamp measured 0.00 kW here — definitely an open circuit.`,
			`Consumers Energy still can't find a TOU tier for ${pathname}.`,
			`Ecobee sensor offline: this room is not on the household floorplan.`,
			`That breaker isn't holding — pick one of the four live circuits below.`
		];
		return messages[(tripCount - 1) % messages.length];
	});

	function handleFlipBreaker() {
		if (!isNotFound || breakerPhase !== 'open') return;

		const reducedMotion =
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;

		if (reducedMotion) {
			tripCount += 1;
			return;
		}

		breakerPhase = 'closing';
		closeTimer = setTimeout(() => {
			breakerPhase = 'faulting';
			tripCount += 1;
			resetTimer = setTimeout(() => {
				breakerPhase = 'open';
			}, 190);
		}, 130);
	}

	async function handleCopyDiagnostics() {
		const payload = JSON.stringify(
			{
				status,
				message: errorMessage || headingTitle,
				path: fullPath,
				timestamp: new Date().toISOString()
			},
			null,
			2
		);
		try {
			await navigator.clipboard.writeText(payload);
			copyStatus = 'copied';
		} catch {
			copyStatus = 'failed';
		}
		if (copyTimer) clearTimeout(copyTimer);
		copyTimer = setTimeout(() => {
			copyStatus = 'idle';
		}, 3000);
	}

	function handleGoBack() {
		if (typeof window !== 'undefined' && window.history.length > 1) {
			window.history.back();
			return;
		}
		void goto('/');
	}

	function handleVisibilityChange() {
		if (typeof document !== 'undefined') {
			isPageHidden = document.hidden;
		}
	}

	const liveCircuits = [
		{
			href: '/',
			label: 'Overview',
			route: 'Grid Terminal',
			meta: '4-source status rail & 30d KPIs',
			dotClass: 'bg-[var(--color-route-grid)]'
		},
		{
			href: '/compare',
			label: '4-Way Compare',
			route: 'Solar & Meter Audit',
			meta: 'Enphase, Tesla CT, UtilityAPI & Ecobee',
			dotClass: 'bg-[var(--color-route-solar)]'
		},
		{
			href: '/bills',
			label: 'Utility Bills',
			route: 'R2 & TOU Archive',
			meta: 'PDF parsing & bill reconciliation',
			dotClass: 'bg-[var(--color-route-battery)]'
		},
		{
			href: '/savings',
			label: 'Solar Savings',
			route: 'Payback Ledger',
			meta: 'Avoided cost, export credits & ROI',
			dotClass: 'bg-[var(--color-route-hvac)]'
		}
	] as const;
</script>

<svelte:document onvisibilitychange={handleVisibilityChange} />

<svelte:head>
	<title>{status} {headingTitle} — CompareEnergy</title>
</svelte:head>

<div class="gw-page-narrow">
	<header class="gw-page-header">
		<div class="min-w-0">
			<h1 class="gw-h1">{status} — {headingTitle}</h1>
			<p class="gw-subtitle">
				{subtitleCopy}
				<code
					class="gw-mono rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-1.5 py-0.5 text-xs [overflow-wrap:anywhere] break-all text-[var(--color-ink)]"
				>
					{pathname}
				</code>.
			</p>
		</div>

		<div class="flex flex-wrap items-center gap-2">
			{#if isAuthLocked}
				<a href={loginHref} class="gw-btn gw-btn-primary min-h-11">Sign In</a>
			{:else if !isNotFound}
				<button
					type="button"
					onclick={() => window.location.reload()}
					class="gw-btn gw-btn-primary min-h-11"
				>
					Retry Circuit
				</button>
			{/if}
			<a href="/" class="gw-btn min-h-11 {isNotFound ? 'gw-btn-primary' : 'gw-btn-secondary'}">
				Return to Overview
			</a>
			<button type="button" onclick={handleGoBack} class="gw-btn gw-btn-secondary min-h-11">
				Go Back
			</button>
		</div>
	</header>

	<section class="gw-panel" aria-labelledby="circuit-panel-title">
		<div class="gw-panel-header">
			<div class="flex items-center gap-2">
				<span
					class="gw-route-dot {isNotFound
						? 'bg-[var(--color-route-grid)]'
						: isAuthLocked
							? 'bg-[var(--color-status-warn)]'
							: 'bg-[var(--color-status-danger)]'}"
					aria-hidden="true"
				></span>
				<h2 id="circuit-panel-title" class="gw-h2">{panelHeading}</h2>
			</div>
			<span class={statusBadge.classes}>{statusBadge.label}</span>
		</div>

		<div class="gw-panel-body grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
			<!-- Single-Line Electrical Sub-Panel Schematic -->
			<div
				class="flex items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3 sm:p-4 lg:col-span-7"
			>
				<svg viewBox="0 0 560 270" class="h-auto w-full max-w-[560px]" aria-hidden="true">
					<!-- 200A Vertical Supply Busbar -->
					<rect
						x="14"
						y="14"
						width="76"
						height="22"
						rx="2"
						fill="var(--color-surface)"
						stroke="var(--color-border-strong)"
						stroke-width="1"
					/>
					<text
						x="52"
						y="29"
						text-anchor="middle"
						fill="var(--color-ink)"
						class="font-mono text-[11px] font-semibold"
					>
						200A BUS
					</text>

					<line
						x1="52"
						y1="36"
						x2="52"
						y2="226"
						stroke="var(--color-border-strong)"
						stroke-width="3"
					/>

					<!-- Branch 1: UtilityAPI Grid -->
					<circle cx="52" cy="54" r="3.5" fill="var(--color-route-grid)" />
					<line
						x1="52"
						y1="54"
						x2="364"
						y2="54"
						stroke="var(--color-border-strong)"
						stroke-width="1.5"
					/>
					<line
						x1="52"
						y1="54"
						x2="364"
						y2="54"
						stroke="var(--color-route-grid)"
						stroke-width="2"
						stroke-dasharray="10 18"
						class={['ce-bus-trace', isPageHidden && 'is-paused']}
					/>
					<rect
						x="364"
						y="41"
						width="180"
						height="26"
						rx="2"
						fill="var(--color-surface)"
						stroke="var(--color-route-grid)"
						stroke-width="1"
					/>
					<rect x="374" y="50" width="7" height="7" rx="1" fill="var(--color-route-grid)" />
					<text x="389" y="58" fill="var(--color-ink)" class="font-mono text-[11px] font-medium">
						GRID · UtilityAPI
					</text>

					<!-- Branch 2: Enphase Solar -->
					<circle cx="52" cy="94" r="3.5" fill="var(--color-route-solar)" />
					<line
						x1="52"
						y1="94"
						x2="364"
						y2="94"
						stroke="var(--color-border-strong)"
						stroke-width="1.5"
					/>
					<line
						x1="52"
						y1="94"
						x2="364"
						y2="94"
						stroke="var(--color-route-solar)"
						stroke-width="2"
						stroke-dasharray="10 22"
						class={['ce-bus-trace ce-bus-trace-slow', isPageHidden && 'is-paused']}
					/>
					<rect
						x="364"
						y="81"
						width="180"
						height="26"
						rx="2"
						fill="var(--color-surface)"
						stroke="var(--color-route-solar)"
						stroke-width="1"
					/>
					<rect x="374" y="90" width="7" height="7" rx="1" fill="var(--color-route-solar)" />
					<text x="389" y="98" fill="var(--color-ink)" class="font-mono text-[11px] font-medium">
						SOLAR · Enphase
					</text>

					<!-- Branch 3: Tesla Powerwall -->
					<circle cx="52" cy="134" r="3.5" fill="var(--color-route-battery)" />
					<line
						x1="52"
						y1="134"
						x2="364"
						y2="134"
						stroke="var(--color-border-strong)"
						stroke-width="1.5"
					/>
					<line
						x1="52"
						y1="134"
						x2="364"
						y2="134"
						stroke="var(--color-route-battery)"
						stroke-width="2"
						stroke-dasharray="10 20"
						class={['ce-bus-trace', isPageHidden && 'is-paused']}
					/>
					<rect
						x="364"
						y="121"
						width="180"
						height="26"
						rx="2"
						fill="var(--color-surface)"
						stroke="var(--color-route-battery)"
						stroke-width="1"
					/>
					<rect x="374" y="130" width="7" height="7" rx="1" fill="var(--color-route-battery)" />
					<text x="389" y="138" fill="var(--color-ink)" class="font-mono text-[11px] font-medium">
						STORAGE · Powerwall
					</text>

					<!-- Branch 4: Ecobee HVAC -->
					<circle cx="52" cy="174" r="3.5" fill="var(--color-route-hvac)" />
					<line
						x1="52"
						y1="174"
						x2="364"
						y2="174"
						stroke="var(--color-border-strong)"
						stroke-width="1.5"
					/>
					<line
						x1="52"
						y1="174"
						x2="364"
						y2="174"
						stroke="var(--color-route-hvac)"
						stroke-width="2"
						stroke-dasharray="8 24"
						class={['ce-bus-trace ce-bus-trace-slow', isPageHidden && 'is-paused']}
					/>
					<rect
						x="364"
						y="161"
						width="180"
						height="26"
						rx="2"
						fill="var(--color-surface)"
						stroke="var(--color-route-hvac)"
						stroke-width="1"
					/>
					<rect x="374" y="170" width="7" height="7" rx="1" fill="var(--color-route-hvac)" />
					<text x="389" y="178" fill="var(--color-ink)" class="font-mono text-[11px] font-medium">
						HVAC · Ecobee
					</text>

					<!-- Divider rule above faulted branch -->
					<line
						x1="76"
						y1="198"
						x2="544"
						y2="198"
						stroke="var(--color-border)"
						stroke-dasharray="3 3"
					/>

					<!-- Branch 5: Faulted / Open / Locked Route -->
					<circle
						cx="52"
						cy="226"
						r="3.5"
						fill={
							isNotFound
								? 'var(--color-accent-text)'
								: isAuthLocked
									? 'var(--color-status-warn)'
									: 'var(--color-status-danger)'
						}
					/>
					<line
						x1="52"
						y1="226"
						x2="178"
						y2="226"
						stroke={
							isNotFound
								? 'var(--color-accent-text)'
								: isAuthLocked
									? 'var(--color-status-warn)'
									: 'var(--color-status-danger)'
						}
						stroke-width="2"
					/>

					{#if isNotFound}
						<!-- Interactive knife-switch breaker -->
						<circle
							cx="178"
							cy="226"
							r="4"
							fill="var(--color-surface)"
							stroke="var(--color-accent-text)"
							stroke-width="2"
						/>
						<circle
							cx="248"
							cy="226"
							r="4"
							fill="var(--color-surface)"
							stroke={
								breakerPhase === 'faulting'
									? 'var(--color-status-danger)'
									: 'var(--color-border-strong)'
							}
							stroke-width="2"
						/>

						<!-- Switch blade arm -->
						<line
							x1="178"
							y1="226"
							x2="246"
							y2="226"
							stroke={
								breakerPhase === 'faulting'
									? 'var(--color-status-danger)'
									: 'var(--color-accent-text)'
							}
							stroke-width="3"
							stroke-linecap="square"
							class={['ce-knife-arm', breakerPhase !== 'open' && 'is-closed']}
						/>

						{#if breakerPhase === 'faulting'}
							<!-- Sharp fault cross at terminal lug during trip -->
							<line
								x1="242"
								y1="214"
								x2="254"
								y2="238"
								stroke="var(--color-status-danger)"
								stroke-width="2"
							/>
							<line
								x1="254"
								y1="214"
								x2="242"
								y2="238"
								stroke="var(--color-status-danger)"
								stroke-width="2"
							/>
						{/if}

						<text
							x="213"
							y="256"
							text-anchor="middle"
							fill={
								breakerPhase === 'faulting'
									? 'var(--color-status-danger)'
									: 'var(--color-ink-muted)'
							}
							class="font-mono text-[11px] font-semibold"
						>
							{breakerPhase === 'open'
								? 'OPEN AIR GAP'
								: breakerPhase === 'closing'
									? 'CLOSING...'
									: 'NO LOAD · TRIP'}
						</text>
					{:else if isAuthLocked}
						<!-- Geometric LOTO Lockout emblem -->
						<line
							x1="178"
							y1="226"
							x2="248"
							y2="226"
							stroke="var(--color-border-strong)"
							stroke-width="1.5"
							stroke-dasharray="4 4"
						/>
						<rect
							x="199"
							y="214"
							width="28"
							height="24"
							rx="2"
							fill="var(--color-surface)"
							stroke="var(--color-status-warn)"
							stroke-width="1.5"
						/>
						<path
							d="M207 214v-5a6 6 0 0 1 12 0v5"
							fill="none"
							stroke="var(--color-status-warn)"
							stroke-width="1.5"
						/>
						<circle cx="213" cy="226" r="2.5" fill="var(--color-status-warn)" />
						<text
							x="213"
							y="256"
							text-anchor="middle"
							fill="var(--color-status-warn)"
							class="font-mono text-[11px] font-semibold"
						>
							INTERLOCK LOTO
						</text>
					{:else}
						<!-- Tripped 5xx Fault Breaker -->
						<line
							x1="178"
							y1="226"
							x2="248"
							y2="226"
							stroke="var(--color-border-strong)"
							stroke-width="1.5"
							stroke-dasharray="3 4"
						/>
						<rect
							x="197"
							y="214"
							width="32"
							height="24"
							rx="2"
							fill="var(--color-surface)"
							stroke="var(--color-status-danger)"
							stroke-width="1.5"
						/>
						<line
							x1="207"
							y1="220"
							x2="219"
							y2="232"
							stroke="var(--color-status-danger)"
							stroke-width="2"
						/>
						<line
							x1="219"
							y1="220"
							x2="207"
							y2="232"
							stroke="var(--color-status-danger)"
							stroke-width="2"
						/>
						<text
							x="213"
							y="256"
							text-anchor="middle"
							fill="var(--color-status-danger)"
							class="font-mono text-[11px] font-semibold"
						>
							BREAKER TRIPPED
						</text>
					{/if}

					<!-- Dead downstream trace to terminal block -->
					<line
						x1="248"
						y1="226"
						x2="364"
						y2="226"
						stroke={
							breakerPhase === 'faulting'
								? 'var(--color-status-danger)'
								: 'var(--color-border-strong)'
						}
						stroke-width="1.5"
						stroke-dasharray="4 4"
					/>
					<rect
						x="364"
						y="211"
						width="180"
						height="30"
						rx="2"
						fill="var(--color-surface)"
						stroke={
							isNotFound
								? 'var(--color-border-strong)'
								: isAuthLocked
									? 'var(--color-status-warn)'
									: 'var(--color-status-danger)'
						}
						stroke-width="1"
					/>
					<text
						x="374"
						y="230"
						fill="var(--color-ink-muted)"
						class="font-mono text-[11px] font-semibold"
					>
						{truncatedPath}
					</text>
				</svg>
			</div>

			<!-- Right Column: Telemetry Readout & Interactive Breaker Control -->
			<div class="flex flex-col justify-between gap-4 lg:col-span-5">
				<dl
					class="divide-y divide-[var(--color-border)] rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-xs"
				>
					<div class="flex items-center justify-between gap-3 px-3.5 py-2.5">
						<dt class="shrink-0 font-semibold text-[var(--color-ink-muted)]">HTTP Status</dt>
						<dd class="gw-mono font-semibold text-[var(--color-ink)]">{status}</dd>
					</div>
					<div class="flex items-center justify-between gap-3 px-3.5 py-2.5">
						<dt class="shrink-0 font-semibold text-[var(--color-ink-muted)]">Requested Path</dt>
						<dd
							class="gw-mono max-w-[60%] min-w-0 truncate text-[var(--color-ink)]"
							title={fullPath}
						>
							{fullPath}
						</dd>
					</div>
					<div class="flex items-center justify-between gap-3 px-3.5 py-2.5">
						<dt class="shrink-0 font-semibold text-[var(--color-ink-muted)]">Circuit Load</dt>
						<dd
							class="gw-mono font-semibold {isNotFound
								? 'text-[var(--color-accent-text)]'
								: isRateLimited || isAuthLocked
									? 'text-[var(--color-status-warn)]'
									: 'text-[var(--color-status-danger)]'}"
						>
							{busLoadLabel}
						</dd>
					</div>
					{#if errorMessage}
						<div class="flex items-center justify-between gap-3 px-3.5 py-2.5">
							<dt class="shrink-0 font-semibold text-[var(--color-ink-muted)]">Fault Message</dt>
							<dd
								class="gw-mono max-w-[60%] min-w-0 truncate text-[var(--color-ink)]"
								title={errorMessage}
							>
								{errorMessage}
							</dd>
						</div>
					{/if}
				</dl>

				{#if isNotFound}
					<div class="space-y-3">
						<!-- Continuity Voltage Meter -->
						<div
							class="space-y-1.5 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 text-xs"
						>
							<div class="flex items-center justify-between gap-2">
								<span class="font-semibold text-[var(--color-ink-muted)]">Line Potential</span>
								<span
									class="gw-mono font-semibold {breakerPhase === 'closing'
										? 'text-[var(--color-accent-text)]'
										: breakerPhase === 'faulting'
											? 'text-[var(--color-status-danger)]'
											: 'text-[var(--color-ink-faint)]'}"
								>
									{voltageLabel}
								</span>
							</div>
							<div
								class="h-1.5 w-full overflow-hidden rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)]"
								aria-hidden="true"
							>
								<div
									class="ce-meter-bar h-full w-full origin-left bg-[var(--color-accent-text)]"
									style:transform="scaleX({voltageScale})"
								></div>
							</div>
						</div>

						<button
							type="button"
							onclick={handleFlipBreaker}
							disabled={breakerPhase !== 'open'}
							class="gw-btn gw-btn-secondary min-h-11 w-full justify-between px-4"
						>
							<span class="inline-flex items-center gap-2">
								<svg
									width="16"
									height="16"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
									aria-hidden="true"
								>
									<path d="M12 2v6" />
									<path d="M12 16v6" />
									<path d="m12 16 5-7" />
									<circle cx="12" cy="8" r="1.5" />
									<circle cx="12" cy="16" r="1.5" />
								</svg>
								<span>{breakerPhase === 'open' ? 'Flip Breaker Switch' : 'Resetting…'}</span>
							</span>
							{#if tripCount > 0}
								<span class="gw-mono text-[11px] text-[var(--color-ink-faint)]">
									Trips: {tripCount}
								</span>
							{/if}
						</button>

						<div
							role="status"
							aria-live="polite"
							class="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 text-xs leading-relaxed [overflow-wrap:anywhere] text-[var(--color-ink-muted)]"
						>
							{diagnosticNote}
						</div>

						{#if openAskDrawer}
							<button
								type="button"
								onclick={() => openAskDrawer?.()}
								class="gw-btn gw-btn-ghost min-h-11 w-full"
							>
								Ask AI to Locate Route
							</button>
						{/if}
					</div>
				{:else if isAuthLocked}
					<div class="space-y-3">
						<div class="gw-alert gw-alert-warn text-xs">
							Sign in with your CompareEnergy household account to energize this circuit.
						</div>
						<a href={loginHref} class="gw-btn gw-btn-primary min-h-11 w-full">Sign In to Unlock</a>
					</div>
				{:else if isRateLimited}
					<div class="space-y-3">
						<div class="gw-alert gw-alert-warn text-xs">
							Rate limit reached. Wait a brief moment before retrying this circuit.
						</div>
						<button
							type="button"
							onclick={() => window.location.reload()}
							class="gw-btn gw-btn-primary min-h-11 w-full"
						>
							Retry Circuit
						</button>
					</div>
				{:else}
					<div class="space-y-3">
						<div class="flex flex-col gap-2 sm:flex-row lg:flex-col">
							<button
								type="button"
								onclick={() => window.location.reload()}
								class="gw-btn gw-btn-primary min-h-11 w-full"
							>
								Retry Circuit
							</button>
							<button
								type="button"
								onclick={handleCopyDiagnostics}
								class="gw-btn gw-btn-secondary min-h-11 w-full"
							>
								{copyStatus === 'copied'
									? 'Diagnostics Copied'
									: copyStatus === 'failed'
										? 'Clipboard Blocked'
										: 'Copy Diagnostics'}
							</button>
						</div>
						{#if copyStatus !== 'idle'}
							<div role="status" aria-live="polite" class="text-xs text-[var(--color-ink-muted)]">
								{copyStatus === 'copied'
									? 'Diagnostics copied to clipboard.'
									: 'Clipboard blocked — copy details from the readout above.'}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</section>

	<!-- Live Circuits Recovery Matrix -->
	<nav aria-label="Live workspace circuits" class="gw-kpi-strip">
		{#each liveCircuits as circuit (circuit.href)}
			<a
				href={circuit.href}
				class="gw-kpi-cell transition hover:bg-[var(--color-surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-accent)]"
			>
				<div class="gw-kpi-label">
					<span>{circuit.route}</span>
					<span class="gw-route-dot {circuit.dotClass}" aria-hidden="true"></span>
				</div>
				<div
					class="flex items-center justify-between gap-2 text-sm font-semibold text-[var(--color-ink)]"
				>
					<span>{circuit.label}</span>
					<span class="font-mono text-xs text-[var(--color-accent-text)]" aria-hidden="true">
						&rarr;
					</span>
				</div>
				<p class="gw-kpi-meta">{circuit.meta}</p>
			</a>
		{/each}
	</nav>
</div>

<style>
	.ce-bus-trace {
		animation: ce-flow 1.8s linear infinite;
	}

	.ce-bus-trace-slow {
		animation-duration: 2.6s;
	}

	.ce-bus-trace.is-paused {
		animation-play-state: paused;
	}

	.ce-knife-arm {
		transform-box: view-box;
		transform-origin: 178px 226px;
		transform: rotate(-30deg);
		transition:
			transform 130ms cubic-bezier(0.16, 1, 0.3, 1),
			stroke 120ms ease;
	}

	.ce-knife-arm.is-closed {
		transform: rotate(0deg);
	}

	.ce-meter-bar {
		transition: transform 130ms cubic-bezier(0.16, 1, 0.3, 1);
	}

	@keyframes ce-flow {
		from {
			stroke-dashoffset: 56;
		}
		to {
			stroke-dashoffset: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.ce-bus-trace,
		.ce-bus-trace-slow {
			animation: none;
		}

		.ce-knife-arm,
		.ce-meter-bar {
			transition: none;
		}
	}
</style>
