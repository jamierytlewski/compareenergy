<script lang="ts">
	import type { ToastController } from '#lib/toast.svelte.ts';
	import {
		closeManualPopover,
		hasOpenModalDialog,
		openManualPopover,
		subscribeModalDialogState
	} from '#lib/topLayer.ts';

	interface Props {
		controller: ToastController;
	}

	let { controller }: Props = $props();

	let viewportEl = $state<HTMLDivElement | null>(null);
	let modalOpen = $state(false);
	let politeText = $state('');
	let assertiveText = $state('');

	type AriaNotifyDocument = Document & {
		ariaNotify?: (message: string, options?: { priority?: 'normal' | 'high' }) => void;
	};

	$effect(() => {
		modalOpen = hasOpenModalDialog();
		return subscribeModalDialogState((open) => {
			modalOpen = open;
		});
	});

	$effect(() => {
		const el = viewportEl;
		const shouldOpen = controller.items.length > 0 && !modalOpen;
		if (!el) return;

		if (shouldOpen) {
			openManualPopover(el);
		} else {
			void closeManualPopover(el);
		}
	});

	$effect(() => {
		const ann = controller.announcement;
		if (!ann) return;

		if (typeof document !== 'undefined') {
			const doc = document as AriaNotifyDocument;
			if (typeof doc.ariaNotify === 'function') {
				doc.ariaNotify(ann.text, {
					priority: ann.priority === 'assertive' ? 'high' : 'normal'
				});
				return;
			}
		}

		if (ann.priority === 'assertive') {
			assertiveText = '';
		} else {
			politeText = '';
		}

		const frame = requestAnimationFrame(() => {
			if (ann.priority === 'assertive') {
				assertiveText = ann.text;
			} else {
				politeText = ann.text;
			}
		});

		return () => {
			cancelAnimationFrame(frame);
		};
	});
</script>

<!-- Isolated live regions outside interactive toast items per Chrome persistent-toast-notifications guidance -->
<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">{politeText}</div>
<div class="sr-only" role="alert" aria-live="assertive" aria-atomic="true">{assertiveText}</div>

<div
	bind:this={viewportEl}
	id="gw-toast-viewport"
	popover="manual"
	role="region"
	aria-label="Notifications"
	class="gw-toast-viewport"
>
	{#each controller.items as item (item.id)}
		<div
			role="group"
			aria-label={item.title || 'Notification'}
			class={[
				'gw-toast',
				item.tone === 'ok' && 'gw-toast-ok',
				item.tone === 'danger' && 'gw-toast-danger',
				item.tone === 'warn' && 'gw-toast-warn',
				item.tone === 'info' && 'gw-toast-info',
				item.tone === 'pending' && 'gw-toast-pending'
			]}
			data-toast-tone={item.tone}
			onpointerenter={() => controller.pause(item.id, 'hover')}
			onpointerleave={() => controller.resume(item.id, 'hover')}
			onfocusin={() => controller.pause(item.id, 'focus')}
			onfocusout={(e) => {
				const next = e.relatedTarget as Node | null;
				if (!next || !e.currentTarget.contains(next)) {
					controller.resume(item.id, 'focus');
				}
			}}
		>
			<div class="gw-toast-icon" aria-hidden="true">
				{#if item.tone === 'pending'}
					<progress class="gw-spinner gw-spinner-sm"></progress>
				{:else if item.tone === 'ok'}
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<circle cx="12" cy="12" r="10" />
						<path d="m9 12 2 2 4-4" />
					</svg>
				{:else if item.tone === 'danger' || item.tone === 'warn'}
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				{:else}
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<circle cx="12" cy="12" r="10" />
						<path d="M12 16v-4" />
						<path d="M12 8h.01" />
					</svg>
				{/if}
			</div>

			<div class="gw-toast-body">
				{#if item.title}
					<div class="gw-toast-title">{item.title}</div>
				{/if}
				<p class="gw-toast-message">{item.message}</p>
			</div>

			{#if item.tone !== 'pending'}
				<button
					type="button"
					onclick={() => controller.dismiss(item.id)}
					aria-label="Dismiss notification"
					class="gw-toast-dismiss"
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.2"
						stroke-linecap="round"
						aria-hidden="true"
					>
						<path d="M18 6 6 18" />
						<path d="m6 6 12 12" />
					</svg>
				</button>
			{/if}
		</div>
	{/each}
</div>
