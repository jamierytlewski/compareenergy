export interface AskEnergyMessage {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	provider?: 'gemini' | 'workers_ai';
	toolsUsed?: string[];
}

function createMessageId(): string {
	return typeof crypto !== 'undefined' && crypto.randomUUID
		? crypto.randomUUID()
		: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const REQUEST_TIMEOUT_MS = 45_000;

/**
 * Request-scoped Svelte 5 reactive controller for the Ask Energy slide-over drawer.
 */
export class AskEnergyController {
	open = $state(false);
	messages = $state<AskEnergyMessage[]>([]);
	isLoading = $state(false);
	errorMessage = $state<string | null>(null);
	lastQuestion = $state<string | null>(null);

	#abortController: AbortController | null = null;

	openDrawer() {
		this.open = true;
	}

	closeDrawer() {
		this.open = false;
	}

	abort() {
		if (!this.#abortController) return;
		this.#abortController.abort();
		this.#abortController = null;
		this.isLoading = false;
	}

	clearConversation() {
		this.abort();
		this.messages = [];
		this.errorMessage = null;
		this.lastQuestion = null;
	}

	async retryLast(options: { isAuthenticated: boolean; siteId?: string | null }): Promise<void> {
		if (!this.lastQuestion || this.isLoading || !options.isAuthenticated) return;
		await this.ask(this.lastQuestion, options);
	}

	async ask(
		rawQuestion: string,
		options: { isAuthenticated: boolean; siteId?: string | null }
	): Promise<void> {
		const question = rawQuestion.trim();
		if (!question || this.isLoading || !options.isAuthenticated) return;

		this.open = true;
		this.errorMessage = null;
		this.lastQuestion = question;

		const lastMsg = this.messages[this.messages.length - 1];
		const isRetryOfLastUserPrompt = lastMsg?.role === 'user' && lastMsg.content === question;

		const historyBase = isRetryOfLastUserPrompt ? this.messages.slice(0, -1) : this.messages;
		const historySnapshot = historyBase.slice(-10).map((m) => ({
			role: m.role,
			content: m.content
		}));

		if (!isRetryOfLastUserPrompt) {
			this.messages = [
				...this.messages,
				{
					id: createMessageId(),
					role: 'user',
					content: question
				}
			];
		}

		this.isLoading = true;
		const controller = new AbortController();
		this.#abortController = controller;
		let abortedByTimeout = false;

		const timeoutId = setTimeout(() => {
			abortedByTimeout = true;
			controller.abort();
		}, REQUEST_TIMEOUT_MS);

		try {
			const res = await fetch('/api/ai/ask', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					question,
					history: historySnapshot,
					siteId: options.siteId ?? null
				}),
				signal: controller.signal
			});

			const rawText = await res.text();
			let payload: {
				answer?: string;
				toolsUsed?: string[];
				provider?: 'gemini' | 'workers_ai';
				error?: string;
			} = {};

			if (rawText) {
				try {
					payload = JSON.parse(rawText) as typeof payload;
				} catch {
					payload = {};
				}
			}

			if (!res.ok || !payload.answer) {
				if (res.status === 401) {
					throw new Error('Your session expired. Sign in again to query your energy telemetry.');
				}
				if (res.status === 429) {
					throw new Error('Rate limit reached. Wait a moment and try again.');
				}
				throw new Error(payload.error || `Request failed (${res.status})`);
			}

			if (this.#abortController !== controller || controller.signal.aborted) return;

			this.messages = [
				...this.messages,
				{
					id: createMessageId(),
					role: 'assistant',
					content: payload.answer,
					provider: payload.provider,
					toolsUsed: payload.toolsUsed ?? []
				}
			];
		} catch (err: unknown) {
			if (
				this.#abortController !== controller ||
				(!abortedByTimeout && controller.signal.aborted)
			) {
				return;
			}
			if (abortedByTimeout || (err instanceof DOMException && err.name === 'AbortError')) {
				this.errorMessage = 'Request timed out after 45 seconds. Check your connection and retry.';
			} else {
				this.errorMessage =
					err instanceof Error ? err.message : 'Unable to reach Ask Energy assistant.';
			}
		} finally {
			clearTimeout(timeoutId);
			if (this.#abortController === controller) {
				this.#abortController = null;
				this.isLoading = false;
			}
		}
	}
}
