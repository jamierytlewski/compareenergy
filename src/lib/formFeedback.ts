import type { ActionResult, SubmitFunction } from '$app/forms';
import type { ToastController } from '#lib/toast.svelte.ts';

type SubmitInput = Parameters<SubmitFunction>[0];

export interface FormFeedbackOptions {
	toasts: ToastController;
	key?: string | ((input: SubmitInput) => string);
	pendingMessage?: string | ((input: SubmitInput) => string);
	pendingDelayMs?: number;
	successMessage?:
		| string
		| ((data: Record<string, unknown>, input: SubmitInput) => string | null | undefined);
	redirectMessage?: string | ((location: string, input: SubmitInput) => string | null | undefined);
	errorMessage?: string;
	reset?: boolean;
	refreshAll?: boolean;
	onStart?: (input: SubmitInput) => void;
	onResult?: (result: ActionResult, input: SubmitInput) => void;
	onFinally?: (input: SubmitInput) => void;
}

function resolveText(
	value: string | ((input: SubmitInput) => string) | undefined,
	input: SubmitInput,
	fallback: string
): string {
	if (typeof value === 'function') return value(input);
	return value ?? fallback;
}

/**
 * SvelteKit `{@attach enhance(...)}` wrapper that provides immediate pending feedback
 * and replaces the pending toast in-place with a persistent result toast.
 */
export function enhanceWithToast(options: FormFeedbackOptions): SubmitFunction {
	return (input) => {
		options.onStart?.(input);

		const key = typeof options.key === 'function' ? options.key(input) : options.key;
		const pendingMessage = resolveText(options.pendingMessage, input, 'Saving changes…');

		const pending = options.toasts.beginPending({
			key,
			message: pendingMessage,
			delayMs: options.pendingDelayMs ?? 250
		});

		return async ({ result, update }) => {
			try {
				await update({
					reset: options.reset ?? false,
					refreshAll: options.refreshAll ?? true
				});
				options.onResult?.(result, input);

				if (result.type === 'success') {
					const data = (result.data ?? {}) as Record<string, unknown>;
					if (typeof data.error === 'string' && data.error.trim()) {
						pending.reject(data.error.trim());
						return;
					}
					const msg =
						typeof options.successMessage === 'function'
							? options.successMessage(data, input)
							: (options.successMessage ??
								(typeof data.message === 'string' ? data.message.trim() : null));
					if (msg && msg.trim()) {
						pending.resolve(msg.trim());
					} else {
						pending.cancel();
					}
					return;
				}

				if (result.type === 'failure') {
					const data = (result.data ?? {}) as Record<string, unknown>;
					const msg =
						(typeof data.error === 'string' && data.error.trim()) ||
						(typeof data.message === 'string' && data.message.trim()) ||
						options.errorMessage ||
						'Unable to save changes. Please try again.';
					pending.reject(msg);
					return;
				}

				if (result.type === 'error') {
					const msg =
						result.error instanceof Error
							? result.error.message
							: options.errorMessage || 'An unexpected error occurred. Please try again.';
					pending.reject(msg);
					return;
				}

				if (result.type === 'redirect') {
					const msg =
						typeof options.redirectMessage === 'function'
							? options.redirectMessage(result.location, input)
							: options.redirectMessage;
					if (msg && msg.trim()) {
						pending.resolve(msg.trim());
					} else {
						pending.cancel();
					}
				}
			} catch (err) {
				pending.reject(
					err instanceof Error
						? err.message
						: options.errorMessage || 'Request failed. Please try again.'
				);
			} finally {
				options.onFinally?.(input);
			}
		};
	};
}
