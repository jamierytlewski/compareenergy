<script lang="ts">
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let loadingProvider = $state<'google' | 'github' | null>(null);
	let errorMessage = $state<string | null>(null);

	async function signInWith(provider: 'google' | 'github') {
		loadingProvider = provider;
		errorMessage = null;

		try {
			const res = await fetch('/api/auth/sign-in/social', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					provider,
					callbackURL: data.redirectTo || '/'
				})
			});
			const rawText = await res.text();
			let payload: { url?: string; message?: string; error?: string } = {};
			if (rawText) {
				try {
					payload = JSON.parse(rawText) as typeof payload;
				} catch {
					payload = {};
				}
			}
			if (!res.ok || !payload.url) {
				throw new Error(
					payload.error || payload.message || `Unable to start ${provider} sign-in (${res.status})`
				);
			}
			window.location.href = payload.url;
		} catch (err: unknown) {
			errorMessage = err instanceof Error ? err.message : 'Sign-in failed.';
			loadingProvider = null;
		}
	}
</script>

<svelte:window onpageshow={() => (loadingProvider = null)} />

<svelte:head>
	<title>Sign In — CompareEnergy</title>
</svelte:head>

<div class="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-md items-center px-4 py-12">
	<div class="gw-panel w-full">
		<div class="gw-panel-header">
			<div class="flex items-center gap-2.5">
				<svg
					width="20"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="var(--color-accent-text)"
					stroke-width="2"
					stroke-linecap="square"
					aria-hidden="true"
				>
					<polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
					<polyline points="8 13 11 9 13 15 16 11" />
				</svg>
				<h1 class="gw-h2">Sign In to CompareEnergy</h1>
			</div>
			<span class="gw-badge gw-badge-grid">OAuth 2.0</span>
		</div>

		<div class="gw-panel-body space-y-5">
			<p class="text-sm text-[var(--color-ink-muted)]">
				Authenticate to access your Tesla Powerwall, Enphase Solar, UtilityAPI smart meter, Ecobee
				HVAC, and R2 utility bill archives.
			</p>

			{#if errorMessage || data.error}
				<div role="alert" class="gw-alert gw-alert-danger text-xs">
					{errorMessage || data.error}
				</div>
			{/if}

			<div class="space-y-3">
				<button
					type="button"
					onclick={() => signInWith('google')}
					disabled={!data.providers.google || loadingProvider !== null}
					class="gw-btn gw-btn-secondary w-full justify-center py-2.5"
				>
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
						<path
							fill="currentColor"
							d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
						/>
					</svg>
					<span>
						{loadingProvider === 'google' ? 'Redirecting to Google...' : 'Continue with Google'}
					</span>
				</button>

				<button
					type="button"
					onclick={() => signInWith('github')}
					disabled={!data.providers.github || loadingProvider !== null}
					class="gw-btn gw-btn-secondary w-full justify-center py-2.5"
				>
					<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
						<path
							d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.11.78-.25.78-.55v-2.1c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.15v3.18c0 .31.21.67.79.55C20.21 21.39 23.5 17.08 23.5 12 23.5 5.65 18.35.5 12 .5Z"
						/>
					</svg>
					<span>
						{loadingProvider === 'github' ? 'Redirecting to GitHub...' : 'Continue with GitHub'}
					</span>
				</button>
			</div>

			{#if !data.providers.google && !data.providers.github}
				<div class="gw-alert gw-alert-warn text-xs">
					<div>
						No OAuth providers configured yet. Set
						<code class="gw-mono">GOOGLE_CLIENT_ID</code>/<code class="gw-mono">
							GOOGLE_CLIENT_SECRET
						</code>
						or <code class="gw-mono">GITHUB_CLIENT_ID</code>/<code class="gw-mono">
							GITHUB_CLIENT_SECRET
						</code>
						in your Worker secrets or <code class="gw-mono">.env</code>.
					</div>
				</div>
			{/if}

			<div class="border-t border-[var(--color-border)] pt-3 text-center">
				<a
					href="/"
					class="inline-flex min-h-11 items-center px-3 text-xs font-semibold text-[var(--color-accent-text)] hover:underline"
				>
					<span aria-hidden="true">&larr;</span>&nbsp;Return to overview
				</a>
			</div>
		</div>
	</div>
</div>
