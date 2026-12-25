<script lang="ts">
	import { attachDialogDismissHandlers, closeModalDialog, openModalDialog } from '#lib/topLayer.ts';
	import { parseMarkdown } from '#lib/markdown.ts';
	import { AskEnergyController } from './askEnergyController.svelte.ts';
	import MarkdownContent from './MarkdownContent.svelte';

	interface Props {
		controller?: AskEnergyController;
		open?: boolean;
		onClose?: () => void;
		isAuthenticated?: boolean;
		siteId?: string | null;
	}

	let {
		controller,
		open = false,
		onClose,
		isAuthenticated = false,
		siteId = null
	}: Props = $props();

	let localController = new AskEnergyController();
	let activeController = $derived(controller ?? localController);
	let isOpen = $derived(controller ? controller.open : open);

	const STARTER_PROMPTS = [
		'Compare Enphase vs Tesla solar over the last 30 days',
		'How much of my home load went to AC/heating?',
		'When will my solar panels break even?',
		'Does Consumers Energy match my Powerwall grid meter?'
	] as const;

	let inputValue = $state('');
	let dialogEl = $state<HTMLDialogElement | null>(null);

	let canSend = $derived(
		isAuthenticated && !activeController.isLoading && inputValue.trim().length > 0
	);

	function notifyClosed() {
		if (controller?.open) {
			controller.closeDrawer();
		}
		onClose?.();
	}

	function handleRequestClose() {
		if (dialogEl?.open) {
			void closeModalDialog(dialogEl).then(() => {
				notifyClosed();
			});
		} else {
			notifyClosed();
		}
	}

	$effect(() => {
		const dialog = dialogEl;
		if (!dialog) return;

		const detachDismiss = attachDialogDismissHandlers(dialog, notifyClosed);
		const onNativeClose = () => {
			if (isOpen) {
				notifyClosed();
			}
		};
		dialog.addEventListener('close', onNativeClose);
		return () => {
			detachDismiss();
			dialog.removeEventListener('close', onNativeClose);
		};
	});

	$effect(() => {
		const dialog = dialogEl;
		if (!dialog) return;
		if (isOpen) {
			openModalDialog(dialog);
			if (isAuthenticated) {
				queueMicrotask(() => {
					const inputEl = document.getElementById('ask-energy-input');
					if (inputEl instanceof HTMLInputElement && !inputEl.disabled) {
						inputEl.focus({ preventScroll: true });
					}
				});
			}
		} else if (dialog.open) {
			void closeModalDialog(dialog);
		}
	});

	$effect(() => {
		const ctrl = activeController;
		return () => {
			ctrl.abort();
		};
	});

	function autoScroll(el: HTMLElement) {
		void activeController.messages.length;
		void activeController.isLoading;
		el.scrollTop = el.scrollHeight;
	}

	async function sendQuestion(rawQuestion: string) {
		const question = rawQuestion.trim();
		if (!question || activeController.isLoading || !isAuthenticated) return;
		inputValue = '';
		await activeController.ask(question, { isAuthenticated, siteId });
	}

	function handleFormSubmit(e: SubmitEvent) {
		e.preventDefault();
		void sendQuestion(inputValue);
	}
</script>

<dialog
	bind:this={dialogEl}
	id="ask-energy-drawer"
	closedby="any"
	aria-labelledby="ask-energy-title"
	class="gw-drawer"
>
	<header
		class="flex items-center justify-between gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-5 py-4"
	>
		<div class="flex items-center gap-3">
			<span
				class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--color-accent-text)] bg-[var(--color-accent-tint)] text-[var(--color-accent-text)]"
			>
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
					<path d="M4 17l6-6-6-6" />
					<path d="M12 19h8" />
				</svg>
			</span>
			<div>
				<h2 id="ask-energy-title" class="gw-h3">Ask Energy AI</h2>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Scoped to D1 solar, grid, HVAC, and bill telemetry
				</p>
			</div>
		</div>

		<div class="flex items-center gap-2">
			{#if isAuthenticated && activeController.messages.length > 0}
				<button
					type="button"
					onclick={() => activeController.clearConversation()}
					class="gw-btn gw-btn-secondary gw-btn-sm"
				>
					Clear
				</button>
			{/if}
			<button
				type="button"
				onclick={handleRequestClose}
				aria-label="Close Ask Energy drawer"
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
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path d="M18 6 6 18" />
					<path d="m6 6 12 12" />
				</svg>
			</button>
		</div>
	</header>

	<div
		{@attach autoScroll}
		role="log"
		aria-live="polite"
		aria-relevant="additions"
		class="flex-1 space-y-4 overflow-y-auto px-5 py-4"
	>
		{#if !isAuthenticated}
			<div class="gw-alert gw-alert-warn flex-col items-start">
				<div class="font-semibold">Sign in required</div>
				<p class="text-xs text-[var(--color-ink-muted)]">
					Ask Energy queries your household Powerwall, Enphase, UtilityAPI, Ecobee, and utility bill
					records.
				</p>
				<a href="/login" onclick={handleRequestClose} class="gw-btn gw-btn-primary gw-btn-sm mt-1">
					Sign in to continue
				</a>
			</div>
		{:else}
			{#if activeController.messages.length === 0}
				<div class="space-y-3">
					<p
						class="text-[11px] font-semibold tracking-wider text-[var(--color-ink-faint)] uppercase"
					>
						Suggested Telemetry Queries
					</p>
					<div class="grid grid-cols-1 gap-2">
						{#each STARTER_PROMPTS as prompt (prompt)}
							<button
								type="button"
								onclick={() => sendQuestion(prompt)}
								class="rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2.5 text-left text-xs font-medium text-[var(--color-ink)] transition hover:border-[var(--color-accent-text)] hover:bg-[var(--color-accent-tint)]"
							>
								{prompt}
							</button>
						{/each}
					</div>
				</div>
			{/if}

			{#each activeController.messages as msg (msg.id)}
				<div class={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
					<div
						class={
							msg.role === 'user'
								? 'max-w-[85%] min-w-0 rounded-[var(--radius-md)] border border-[var(--color-accent)] bg-[var(--color-accent)] px-4 py-2.5 text-sm font-medium [overflow-wrap:anywhere] break-words text-[var(--color-accent-ink)]'
								: 'max-w-[94%] min-w-0 space-y-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-4 py-3 text-sm [overflow-wrap:anywhere] break-words text-[var(--color-ink)]'
						}
					>
						{#if msg.role === 'user'}
							<p class="whitespace-pre-wrap">{msg.content}</p>
						{:else}
							<MarkdownContent blocks={parseMarkdown(msg.content)} />

							{#if msg.provider || (msg.toolsUsed && msg.toolsUsed.length > 0)}
								<div
									class="flex flex-wrap items-center gap-1.5 border-t border-[var(--color-border)] pt-2"
								>
									{#if msg.provider}
										<span
											class={[
												'gw-badge text-[11px]',
												msg.provider === 'gemini' ? 'gw-badge-grid' : 'gw-badge-solar'
											]}
										>
											{msg.provider === 'gemini' ? 'Gemini 4 Hydrogen' : 'Workers AI Llama 3.3'}
										</span>
									{/if}
									{#each [...new Set(msg.toolsUsed ?? [])] as tool (tool)}
										<span class="gw-badge gw-badge-neutral font-mono text-[11px]">
											{tool}
										</span>
									{/each}
								</div>
							{/if}
						{/if}
					</div>
				</div>
			{/each}
		{/if}

		{#if activeController.isLoading}
			<div class="flex justify-start" role="status">
				<div
					class="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--color-ink-muted)]"
				>
					<span
						class="gw-route-dot animate-pulse bg-[var(--color-accent-text)]"
						aria-hidden="true"
					></span>
					<span>Querying meters &amp; analyzing telemetry...</span>
				</div>
			</div>
		{/if}

		{#if activeController.errorMessage}
			<div
				role="alert"
				class="gw-alert gw-alert-danger flex-wrap items-center justify-between gap-2 text-xs"
			>
				<span class="min-w-0 flex-1 break-words">{activeController.errorMessage}</span>
				{#if activeController.lastQuestion && isAuthenticated}
					<button
						type="button"
						disabled={activeController.isLoading}
						onclick={() => activeController.retryLast({ isAuthenticated, siteId })}
						class="gw-btn gw-btn-secondary gw-btn-sm shrink-0"
					>
						Retry
					</button>
				{/if}
			</div>
		{/if}
	</div>

	<footer class="border-t border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
		{#if isAuthenticated && activeController.messages.length > 0}
			<div class="mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
				{#each STARTER_PROMPTS as prompt (prompt)}
					<button
						type="button"
						disabled={activeController.isLoading}
						onclick={() => sendQuestion(prompt)}
						class="min-h-9 shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-ink-muted)] hover:border-[var(--color-accent-text)] hover:text-[var(--color-ink)] disabled:opacity-50"
					>
						{prompt}
					</button>
				{/each}
			</div>
		{/if}

		<form onsubmit={handleFormSubmit} class="flex items-center gap-2">
			<label for="ask-energy-input" class="sr-only">Ask a question about your energy data</label>
			<input
				id="ask-energy-input"
				type="text"
				aria-label="Ask a question about your energy data"
				bind:value={inputValue}
				disabled={!isAuthenticated || activeController.isLoading}
				placeholder={
					isAuthenticated
						? 'Ask about solar, grid, HVAC, or payback...'
						: 'Sign in to ask about your energy data'
				}
				class="gw-input flex-1 text-sm"
			/>
			<button type="submit" disabled={!canSend} class="gw-btn gw-btn-primary">Send</button>
		</form>
	</footer>
</dialog>
