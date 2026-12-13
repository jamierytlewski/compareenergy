import { createContext } from 'svelte';

export type ToastTone = 'ok' | 'danger' | 'warn' | 'info' | 'pending';

export interface ToastItem {
	readonly id: string;
	readonly key?: string;
	tone: ToastTone;
	title?: string;
	message: string;
	persistent: boolean;
	durationMs: number | null;
	createdAt: number;
	updatedAt: number;
}

export interface ShowToastOptions {
	key?: string;
	tone?: ToastTone;
	title?: string;
	message: string;
	persistent?: boolean;
	durationMs?: number | null;
	announce?: boolean;
}

export interface PendingToastOptions {
	key?: string;
	title?: string;
	message: string;
	delayMs?: number;
}

export interface PendingToastHandle {
	readonly id: string;
	resolve(
		message: string,
		options?: {
			title?: string;
			tone?: Exclude<ToastTone, 'pending'>;
			persistent?: boolean;
			durationMs?: number | null;
		}
	): string;
	reject(
		message: string,
		options?: {
			title?: string;
			persistent?: boolean;
			durationMs?: number | null;
		}
	): string;
	cancel(): void;
}

export interface ToastAnnouncement {
	text: string;
	priority: 'polite' | 'assertive';
	seq: number;
}

interface TimerState {
	timeoutId: ReturnType<typeof setTimeout> | null;
	remainingMs: number;
	startedAt: number | null;
	pausedByHover: boolean;
	pausedByFocus: boolean;
}

/**
 * Reactive controller for persistent and timed toast notifications.
 * Toasts default to persistent until dismissed; optional timed dismissals pause
 * whenever focus or pointer hover is inside the toast.
 */
export class ToastController {
	items = $state<ToastItem[]>([]);
	announcement = $state<ToastAnnouncement | null>(null);

	#nextId = 0;
	#announceSeq = 0;
	#maxItems = 4;
	#timers = new Map<string, TimerState>();
	#pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

	show(options: ShowToastOptions): string {
		const tone: ToastTone = options.tone ?? 'info';
		const isAlwaysPersistent = tone === 'danger' || tone === 'pending';
		const durationMs =
			!isAlwaysPersistent &&
			options.persistent === false &&
			typeof options.durationMs === 'number' &&
			options.durationMs > 0
				? options.durationMs
				: null;
		const persistent = durationMs === null;
		const now = Date.now();

		const existing = options.key ? this.items.find((item) => item.key === options.key) : undefined;
		let targetId: string;

		if (existing) {
			targetId = existing.id;
			this.#clearTimer(targetId);
			const updated: ToastItem = {
				...existing,
				tone,
				title: options.title,
				message: options.message,
				persistent,
				durationMs,
				updatedAt: now
			};
			this.items = [...this.items.filter((item) => item.id !== targetId), updated];
		} else {
			targetId = `toast-${++this.#nextId}`;
			const created: ToastItem = {
				id: targetId,
				key: options.key,
				tone,
				title: options.title,
				message: options.message,
				persistent,
				durationMs,
				createdAt: now,
				updatedAt: now
			};

			const nextItems = [...this.items, created];
			while (nextItems.length > this.#maxItems) {
				const evictIndex = nextItems.findIndex((item) => item.tone !== 'danger');
				const [evicted] = nextItems.splice(evictIndex >= 0 ? evictIndex : 0, 1);
				if (evicted) {
					this.#clearTimer(evicted.id);
				}
			}
			this.items = nextItems;
		}

		if (durationMs !== null) {
			this.#startTimer(targetId, durationMs);
		}

		if (options.announce !== false) {
			const text = options.title ? `${options.title}: ${options.message}` : options.message;
			this.#announce(text, tone === 'danger' ? 'assertive' : 'polite');
		}

		return targetId;
	}

	success(message: string, opts: Omit<ShowToastOptions, 'message' | 'tone'> = {}): string {
		return this.show({ ...opts, message, tone: 'ok' });
	}

	error(message: string, opts: Omit<ShowToastOptions, 'message' | 'tone'> = {}): string {
		return this.show({ ...opts, message, tone: 'danger', persistent: true, durationMs: null });
	}

	warn(message: string, opts: Omit<ShowToastOptions, 'message' | 'tone'> = {}): string {
		return this.show({ ...opts, message, tone: 'warn' });
	}

	info(message: string, opts: Omit<ShowToastOptions, 'message' | 'tone'> = {}): string {
		return this.show({ ...opts, message, tone: 'info' });
	}

	beginPending(options: PendingToastOptions): PendingToastHandle {
		const effectiveKey = options.key ?? `pending-${++this.#nextId}`;
		const delayMs = options.delayMs ?? 250;
		let settled = false;
		let shownId: string | null = null;

		const existingPending = this.#pendingTimers.get(effectiveKey);
		if (existingPending) {
			clearTimeout(existingPending);
			this.#pendingTimers.delete(effectiveKey);
		}

		const showPendingToast = () => {
			if (settled) return;
			shownId = this.show({
				key: effectiveKey,
				tone: 'pending',
				title: options.title,
				message: options.message,
				persistent: true,
				announce: true
			});
		};

		if (delayMs <= 0) {
			showPendingToast();
		} else {
			const timer = setTimeout(() => {
				this.#pendingTimers.delete(effectiveKey);
				showPendingToast();
			}, delayMs);
			this.#pendingTimers.set(effectiveKey, timer);
		}

		const clearPendingTimer = () => {
			const timer = this.#pendingTimers.get(effectiveKey);
			if (timer) {
				clearTimeout(timer);
				this.#pendingTimers.delete(effectiveKey);
			}
		};

		return {
			id: effectiveKey,
			resolve: (message, opts = {}) => {
				settled = true;
				clearPendingTimer();
				return this.show({
					key: effectiveKey,
					tone: opts.tone ?? 'ok',
					title: opts.title,
					message,
					persistent: opts.persistent ?? true,
					durationMs: opts.durationMs ?? null
				});
			},
			reject: (message, opts = {}) => {
				settled = true;
				clearPendingTimer();
				return this.show({
					key: effectiveKey,
					tone: 'danger',
					title: opts.title,
					message,
					persistent: true,
					durationMs: null
				});
			},
			cancel: () => {
				settled = true;
				clearPendingTimer();
				if (shownId) {
					this.dismiss(shownId);
				} else {
					this.dismissByKey(effectiveKey);
				}
			}
		};
	}

	pause(id: string, reason: 'hover' | 'focus'): void {
		const state = this.#timers.get(id);
		if (!state) return;

		if (reason === 'hover') state.pausedByHover = true;
		if (reason === 'focus') state.pausedByFocus = true;

		if (state.timeoutId !== null) {
			clearTimeout(state.timeoutId);
			state.timeoutId = null;
			if (state.startedAt !== null) {
				state.remainingMs = Math.max(0, state.remainingMs - (Date.now() - state.startedAt));
				state.startedAt = null;
			}
		}
	}

	resume(id: string, reason: 'hover' | 'focus'): void {
		const state = this.#timers.get(id);
		if (!state) return;

		if (reason === 'hover') state.pausedByHover = false;
		if (reason === 'focus') state.pausedByFocus = false;

		if (!state.pausedByHover && !state.pausedByFocus && state.timeoutId === null) {
			if (state.remainingMs <= 0) {
				this.dismiss(id);
				return;
			}
			state.startedAt = Date.now();
			state.timeoutId = setTimeout(() => {
				this.dismiss(id);
			}, state.remainingMs);
		}
	}

	dismiss(id: string): void {
		this.#clearTimer(id);
		if (!this.items.some((item) => item.id === id)) return;
		this.items = this.items.filter((item) => item.id !== id);
	}

	dismissByKey(key: string): void {
		const match = this.items.find((item) => item.key === key);
		if (match) {
			this.dismiss(match.id);
		}
	}

	clear(): void {
		for (const id of this.#timers.keys()) {
			this.#clearTimer(id);
		}
		this.items = [];
	}

	destroy(): void {
		this.clear();
		for (const timer of this.#pendingTimers.values()) {
			clearTimeout(timer);
		}
		this.#pendingTimers.clear();
	}

	#startTimer(id: string, durationMs: number): void {
		const timeoutId = setTimeout(() => {
			this.dismiss(id);
		}, durationMs);
		this.#timers.set(id, {
			timeoutId,
			remainingMs: durationMs,
			startedAt: Date.now(),
			pausedByHover: false,
			pausedByFocus: false
		});
	}

	#clearTimer(id: string): void {
		const state = this.#timers.get(id);
		if (!state) return;
		if (state.timeoutId !== null) {
			clearTimeout(state.timeoutId);
		}
		this.#timers.delete(id);
	}

	#announce(text: string, priority: 'polite' | 'assertive'): void {
		this.announcement = {
			text,
			priority,
			seq: ++this.#announceSeq
		};
	}
}

const [getToastContext, setToastContext, hasToastContext] = createContext<ToastController>();

export { setToastContext };

export function useToasts(): ToastController {
	return hasToastContext() ? getToastContext() : new ToastController();
}
