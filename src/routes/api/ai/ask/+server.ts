import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { askEnergyAgent, type EnergyAgentHistoryMessage } from '#lib/server/ai/energyAgent.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';
import { checkRateLimit } from '#lib/server/rateLimit.ts';
import { isPlainObject, readBoundedText } from '#lib/server/validation.ts';

const MAX_ASK_BYTES = 64 * 1024;

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user?.id || !locals.user?.email) {
		return json({ error: 'Unauthorized: sign in or provide a valid API token' }, { status: 401 });
	}

	const rl = checkRateLimit(`ai_ask:${locals.user.id}`, {
		limit: 20,
		windowMs: 5 * 60_000
	});
	if (!rl.allowed) {
		return json(
			{ error: 'Rate limit exceeded. Please wait before asking another question.' },
			{ status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } }
		);
	}

	const rawBody = await readBoundedText(request, MAX_ASK_BYTES);
	if (rawBody === null) {
		return json({ error: 'Request payload exceeds 64 KB limit' }, { status: 413 });
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawBody);
	} catch {
		return json({ error: 'Invalid JSON request body' }, { status: 400 });
	}
	if (!isPlainObject(parsed)) {
		return json({ error: 'Invalid JSON request body' }, { status: 400 });
	}

	const question = typeof parsed.question === 'string' ? parsed.question.trim() : '';
	if (!question) {
		return json({ error: 'Question is required' }, { status: 400 });
	}
	if (question.length > 2000) {
		return json({ error: 'Question must be 2,000 characters or fewer' }, { status: 400 });
	}

	const history: EnergyAgentHistoryMessage[] = Array.isArray(parsed.history)
		? parsed.history
				.filter(
					(m): m is EnergyAgentHistoryMessage =>
						Boolean(m) &&
						typeof m === 'object' &&
						((m as EnergyAgentHistoryMessage).role === 'user' ||
							(m as EnergyAgentHistoryMessage).role === 'assistant') &&
						typeof (m as EnergyAgentHistoryMessage).content === 'string' &&
						(m as EnergyAgentHistoryMessage).content.trim().length > 0
				)
				.slice(-10)
				.map((m) => ({ role: m.role, content: m.content.trim().slice(0, 2000) }))
		: [];

	const siteId = typeof parsed.siteId === 'string' ? parsed.siteId.trim() : null;

	try {
		const db = getDb();
		const result = await askEnergyAgent(
			db,
			{
				userId: locals.user.id,
				email: locals.user.email,
				name: locals.user.name,
				siteId
			},
			question,
			history,
			{
				geminiApiKey: env?.GEMINI_API_KEY,
				aiBinding: env?.AI
			}
		);

		return json(result);
	} catch (err: unknown) {
		logError('ask_energy_ai_failed', { siteId }, err);
		return json({ error: 'Failed to answer energy question' }, { status: 500 });
	}
};
