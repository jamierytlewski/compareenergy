<script lang="ts">
	import '../app.css';
	import { setContext } from 'svelte';
	import { goto, invalidateAll, onNavigate } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import AskEnergyDrawer from '#lib/components/AskEnergyDrawer.svelte';
	import ToastViewport from '#lib/components/ToastViewport.svelte';
	import { AskEnergyController } from '#lib/components/askEnergyController.svelte.ts';
	import { theme } from '#lib/theme.svelte.ts';
	import { ToastController, setToastContext } from '#lib/toast.svelte.ts';
	import { attachDialogDismissHandlers, closeModalDialog, openModalDialog } from '#lib/topLayer.ts';

	let { data, children } = $props();

	const askController = new AskEnergyController();
	const toastController = new ToastController();
	setToastContext(toastController);
	const isAuthenticated = $derived(Boolean(data.user));
	const currentPath = $derived(page.url.pathname);
	const isNavigating = $derived(Boolean(navigating.to));
	const navigationTarget = $derived(getNavigationTarget(navigating.to?.url.pathname));

	let mobileNavEl = $state<HTMLDialogElement | null>(null);
	let mobileNavOpen = $state(false);
	let isSigningOut = $state(false);

	const navItems = [
		{ href: '/', label: 'Overview' },
		{ href: '/compare', label: 'Compare' },
		{ href: '/bills', label: 'Bills' },
		{ href: '/savings', label: 'Savings' },
		{ href: '/settings/integrations', label: 'Integrations' }
	] as const;

	function isNavActive(href: string): boolean {
		if (href === '/') return currentPath === '/';
		return currentPath === href || currentPath.startsWith(`${href}/`);
	}

	function getNavigationTarget(pathname = ''): string {
		const destination = navItems.find(
			(item) =>
				item.href !== '/' && (pathname === item.href || pathname.startsWith(`${item.href}/`))
		);
		if (destination) return destination.label;
		if (pathname === '/') return 'Overview';

		const route = pathname.split('/').filter(Boolean).at(-1);
		return route ? route.replaceAll('-', ' ') : 'page';
	}

	function openAskDrawer(prompt?: string) {
		if (prompt && isAuthenticated) {
			void askController.ask(prompt, { isAuthenticated: true, siteId: null });
			return;
		}
		askController.openDrawer();
	}

	setContext('ask-energy', openAskDrawer);

	function openMobileNav() {
		mobileNavOpen = true;
		openModalDialog(mobileNavEl);
	}

	function closeMobileNav() {
		void closeModalDialog(mobileNavEl).then(() => {
			mobileNavOpen = false;
		});
	}

	async function handleSignOut() {
		isSigningOut = true;
		try {
			const res = await fetch('/api/auth/sign-out', { method: 'POST' });
			if (!res.ok) {
				console.warn('Sign-out failed:', res.status);
				return;
			}
			askController.clearConversation();
			await invalidateAll();
			await goto('/login');
		} catch (err) {
			console.warn('Sign-out error:', err);
		} finally {
			isSigningOut = false;
		}
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
			e.preventDefault();
			if (askController.open) {
				askController.closeDrawer();
			} else {
				openAskDrawer();
			}
		}
	}

	let lastUserId: string | null | undefined;

	$effect(() => {
		const currentUserId = data.user?.id ?? null;
		if (lastUserId === undefined) {
			lastUserId = currentUserId;
			if (!currentUserId) {
				askController.clearConversation();
			}
			return;
		}
		if (currentUserId !== lastUserId || !currentUserId) {
			lastUserId = currentUserId;
			askController.clearConversation();
		}
	});

	$effect(() => {
		return theme.init();
	});

	$effect(() => {
		return () => {
			toastController.destroy();
		};
	});

	$effect(() => {
		const dialog = mobileNavEl;
		if (!dialog) return;

		const detach = attachDialogDismissHandlers(dialog, () => {
			mobileNavOpen = false;
		});
		const onNativeClose = () => {
			mobileNavOpen = false;
		};
		dialog.addEventListener('close', onNativeClose);
		return () => {
			detach();
			dialog.removeEventListener('close', onNativeClose);
		};
	});

	onNavigate((navigation) => {
		if (mobileNavEl?.open) {
			void closeModalDialog(mobileNavEl);
			mobileNavOpen = false;
		}

		if (typeof document === 'undefined' || !document.startViewTransition) return;
		const pathChanged = navigation.from?.url.pathname !== navigation.to?.url.pathname;

		return new Promise<void>((resolve) => {
			const transition = document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
			if (pathChanged) {
				void transition.finished
					.then(() => {
						const mainEl = document.getElementById('main-content');
						if (mainEl instanceof HTMLElement) {
							mainEl.focus({ preventScroll: true });
						}
					})
					.catch(() => {});
			}
		});
	});
</script>

<svelte:window onkeydown={handleGlobalKeydown} />

<svelte:head>
	<title>CompareEnergy</title>
</svelte:head>

<div class="flex min-h-dvh flex-col">
	<a
		href="#main-content"
		class="gw-btn gw-btn-primary sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
	>
		Skip to main content
	</a>

	<header
		class="sticky top-0 z-30 h-14 border-b border-[var(--color-border)] bg-[var(--color-surface-header)] backdrop-blur-md"
	>
		<div
			class="mx-auto flex h-full max-w-7xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6 lg:px-8"
		>
			<div class="flex min-w-0 items-center gap-4 lg:gap-6">
				<a
					href="/"
					class="flex min-h-11 min-w-0 items-center gap-2 py-2 text-[var(--color-ink)] hover:opacity-90"
				>
					<svg
						width="20"
						height="20"
						viewBox="0 0 24 24"
						fill="none"
						stroke="var(--color-accent-text)"
						stroke-width="2"
						stroke-linecap="square"
						class="shrink-0"
						aria-hidden="true"
					>
						<polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
						<polyline points="8 13 11 9 13 15 16 11" />
					</svg>
					<span
						class="font-display truncate text-sm font-bold tracking-wider uppercase sm:text-base"
					>
						CompareEnergy
					</span>
				</a>

				<nav aria-label="Primary" class="hidden items-center gap-1 md:flex">
					{#each navItems as item (item.href)}
						{const active = $derived(isNavActive(item.href))}
						<a
							href={item.href}
							aria-current={active ? 'page' : undefined}
							class="relative inline-flex h-14 items-center px-3 text-xs font-semibold tracking-wide transition-colors {active
								? 'text-[var(--color-accent-text)]'
								: 'text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]'}"
						>
							<span>{item.label}</span>
							{#if active}
								<span
									class="absolute inset-x-2 bottom-0 h-[2px] bg-[var(--color-accent-text)]"
									aria-hidden="true"
								></span>
							{/if}
						</a>
					{/each}
				</nav>
			</div>

			<div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
				<button
					type="button"
					onclick={() => theme.toggleTheme()}
					aria-label={
						theme.resolved === 'dark'
							? 'Light mode — switch to light theme'
							: 'Dark mode — switch to dark theme'
					}
					title={
						theme.resolved === 'dark' ? 'Light mode (Daylight Blueprint)' : 'Dark mode (The Grid)'
					}
					class="gw-btn gw-btn-secondary gw-btn-sm"
				>
					{#if theme.resolved === 'dark'}
						<svg
							width="15"
							height="15"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="4" />
							<path d="M12 2v2" />
							<path d="M12 20v2" />
							<path d="m4.93 4.93 1.41 1.41" />
							<path d="m17.66 17.66 1.41 1.41" />
							<path d="M2 12h2" />
							<path d="M20 12h2" />
							<path d="m6.34 17.66-1.41 1.41" />
							<path d="m19.07 4.93-1.41 1.41" />
						</svg>
						<span class="hidden sm:inline">Light</span>
					{:else}
						<svg
							width="15"
							height="15"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							aria-hidden="true"
						>
							<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
						</svg>
						<span class="hidden sm:inline">Dark</span>
					{/if}
				</button>

				<button
					type="button"
					onclick={() => openAskDrawer()}
					class="gw-btn gw-btn-primary gw-btn-sm"
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M4 17l6-6-6-6" />
						<path d="M12 19h8" />
					</svg>
					<span>Ask AI</span>
					<kbd
						aria-hidden="true"
						class="hidden rounded-[var(--radius-sm)] border border-current/25 px-1 py-0.5 font-mono text-[11px] leading-none opacity-80 lg:inline-flex"
					>
						⌘K
					</kbd>
				</button>

				{#if data.user}
					<div class="hidden items-center gap-2 border-l border-[var(--color-border)] pl-2 sm:flex">
						<span
							class="max-w-[140px] truncate font-mono text-[11px] text-[var(--color-ink-muted)]"
							title={data.user.email}
						>
							{data.user.email}
						</span>
						<button
							type="button"
							onclick={handleSignOut}
							disabled={isSigningOut}
							class="gw-btn gw-btn-ghost gw-btn-sm"
						>
							{isSigningOut ? '...' : 'Sign Out'}
						</button>
					</div>
				{:else if currentPath !== '/login'}
					<a href="/login" class="gw-btn gw-btn-secondary gw-btn-sm hidden sm:inline-flex">
						Sign In
					</a>
				{/if}

				<button
					type="button"
					onclick={openMobileNav}
					aria-label="Open navigation menu"
					aria-expanded={mobileNavOpen}
					aria-controls="mobile-nav-drawer"
					class="gw-btn gw-btn-secondary gw-btn-sm md:hidden"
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
						<path d="M4 6h16" />
						<path d="M4 12h16" />
						<path d="M4 18h16" />
					</svg>
				</button>
			</div>
		</div>
	</header>

	{#if isNavigating}
		<div class="route-progress-track" aria-hidden="true">
			<div class="route-progress-bar"></div>
		</div>
		<div class="route-loading-screen" role="status" aria-live="polite">
			<div class="route-loading-card">
				<svg
					class="route-loading-cycle"
					width="44"
					height="36"
					viewBox="0 0 44 36"
					fill="none"
					aria-hidden="true"
				>
					<path
						class="route-cycle-grid"
						d="M6 6H38V30H6ZM14 6V30M22 6V30M30 6V30M6 14H38M6 22H38"
					/>
					<path
						id="route-cycle-course"
						class="route-cycle-trail"
						d="M6 30V6H38V30H14V14H30V22H22"
						pathLength="100"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linejoin="round"
					/>
					<g class="route-cycle-bike" stroke="currentColor" stroke-width="1.4">
						<path d="m-4 1 2-3.5h3L4 1Z" fill="currentColor" stroke-linejoin="round" />
						<circle cx="-3.5" cy="1" r="2" />
						<circle cx="3.5" cy="1" r="2" />
					</g>
				</svg>
				<span>Loading {navigationTarget}…</span>
			</div>
		</div>
	{/if}

	<dialog
		bind:this={mobileNavEl}
		id="mobile-nav-drawer"
		closedby="any"
		aria-label="Mobile navigation"
		class="gw-drawer"
	>
		<div
			class="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-5 py-4"
		>
			<span class="font-display text-sm font-bold tracking-wider uppercase">Navigation</span>
			<button
				type="button"
				onclick={closeMobileNav}
				aria-label="Close navigation menu"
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
		</div>

		<nav aria-label="Mobile" class="flex-1 space-y-1 p-4">
			{#each navItems as item (item.href)}
				{const active = $derived(isNavActive(item.href))}
				<a
					href={item.href}
					onclick={closeMobileNav}
					aria-current={active ? 'page' : undefined}
					class="flex items-center justify-between rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-sm font-semibold {active
						? 'border-[var(--color-accent-text)] bg-[var(--color-accent-tint)] text-[var(--color-accent-text)]'
						: 'border-transparent text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink)]'}"
				>
					<span>{item.label}</span>
					{#if active}
						<span class="gw-route-dot bg-[var(--color-accent-text)]" aria-hidden="true"></span>
					{/if}
				</a>
			{/each}

			<div class="my-4 space-y-1 border-t border-[var(--color-border)] pt-4">
				<a
					href="/tesla/energy"
					onclick={closeMobileNav}
					class="flex min-h-11 items-center rounded-[var(--radius-sm)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink)]"
				>
					Tesla Sync Console
				</a>
				<a
					href="/enphase"
					onclick={closeMobileNav}
					class="flex min-h-11 items-center rounded-[var(--radius-sm)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink)]"
				>
					Enphase Solar
				</a>
				<a
					href="/trmnl/settings"
					onclick={closeMobileNav}
					class="flex min-h-11 items-center rounded-[var(--radius-sm)] px-3.5 py-2.5 text-xs font-medium text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink)]"
				>
					TRMNL Display
				</a>
			</div>
		</nav>

		<div class="border-t border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
			{#if data.user}
				<div class="flex items-center justify-between gap-2">
					<span class="truncate font-mono text-xs text-[var(--color-ink-muted)]">
						{data.user.email}
					</span>
					<button
						type="button"
						onclick={handleSignOut}
						disabled={isSigningOut}
						class="gw-btn gw-btn-secondary gw-btn-sm"
					>
						{isSigningOut ? '...' : 'Sign Out'}
					</button>
				</div>
			{:else}
				<a href="/login" onclick={closeMobileNav} class="gw-btn gw-btn-primary w-full">Sign In</a>
			{/if}
		</div>
	</dialog>

	<main id="main-content" tabindex="-1" aria-busy={isNavigating} class="flex-1 outline-none">
		{@render children()}
	</main>

	<AskEnergyDrawer controller={askController} {isAuthenticated} siteId={null} />
	<ToastViewport controller={toastController} />
</div>

<style>
	.route-progress-track {
		position: fixed;
		z-index: 50;
		top: calc(3.5rem - 2px);
		right: 0;
		left: 0;
		height: 2px;
		overflow: hidden;
		background: color-mix(in srgb, var(--color-accent) 18%, transparent);
	}

	.route-progress-bar {
		width: 38%;
		height: 100%;
		background: var(--color-accent);
		box-shadow: 0 0 10px var(--color-accent);
		animation: route-progress 1s ease-in-out infinite;
	}

	.route-loading-screen {
		position: fixed;
		z-index: 20;
		top: 3.5rem;
		right: 0;
		bottom: 0;
		left: 0;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		padding: min(26vh, 12rem) 1.5rem 1.5rem;
		pointer-events: none;
		background: color-mix(in srgb, var(--color-ground) 82%, transparent);
		backdrop-filter: blur(2px);
		animation: route-loading-enter 120ms ease-out;
	}

	.route-loading-card {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-elevated);
		box-shadow: 0 12px 32px color-mix(in srgb, var(--color-ink) 14%, transparent);
		color: var(--color-ink);
		font-family: var(--font-figtree);
		font-size: 0.875rem;
		font-weight: 700;
		letter-spacing: 0.04em;
	}

	.route-loading-cycle {
		flex: none;
		color: var(--color-accent-text);
	}

	.route-cycle-grid {
		stroke: var(--color-border-strong);
		stroke-opacity: 0.65;
	}

	.route-cycle-bike {
		fill: var(--color-surface-elevated);
		transform: translate(22px, 22px) rotate(180deg);
	}

	@supports (offset-path: url('#route-cycle-course')) {
		.route-cycle-bike {
			transform: none;
			offset-path: url('#route-cycle-course');
			offset-anchor: 0 0;
			offset-distance: 100%;
		}

		@media (prefers-reduced-motion: no-preference) {
			.route-cycle-trail,
			.route-cycle-bike {
				animation: route-cycle 1.65s linear infinite;
			}

			.route-cycle-trail {
				stroke-dasharray: 100;
			}
		}
	}

	@keyframes route-cycle {
		0% {
			offset-distance: 0%;
			stroke-dashoffset: 100;
		}

		76%,
		90% {
			offset-distance: 100%;
			stroke-dashoffset: 0;
			opacity: 1;
		}

		100% {
			offset-distance: 100%;
			stroke-dashoffset: 0;
			opacity: 0;
		}
	}

	@keyframes route-progress {
		0% {
			transform: translateX(-110%);
		}
		100% {
			transform: translateX(365%);
		}
	}

	@keyframes route-loading-enter {
		from {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.route-progress-bar,
		.route-loading-screen {
			animation: none;
		}

		.route-progress-bar {
			width: 100%;
		}
	}
</style>
