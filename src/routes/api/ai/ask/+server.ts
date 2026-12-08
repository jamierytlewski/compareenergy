import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { askEnergyAgent, type EnergyAgentHistoryMessage } from '#lib/server/ai/energyAgent.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user?.id || !locals.user?.email) {
		return json({ error: 'Unauthorized: sign in or provide a valid API token' }, { status: 401 });
	}

	let body: {
		question?: unknown;
		history?: unknown;
		siteId?: unknown;
	};

	try {
		body = (await request.json()) as typeof body;
	} catch {
		return json({ error: 'Invalid JSON request body' }, { status: 400 });
	}

	const question = typeof body.question === 'string' ? body.question.trim() : '';
	if (!question) {
		return json({ error: 'Question is required' }, { status: 400 });
	}
	if (question.length > 2000) {
		return json({ error: 'Question must be 2,000 characters or fewer' }, { status: 400 });
	}

	const history: EnergyAgentHistoryMessage[] = Array.isArray(body.history)
		? body.history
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

	const siteId = typeof body.siteId === 'string' ? body.siteId.trim() : null;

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
		const message = err instanceof Error ? err.message : 'Failed to answer energy question';
		return json({ error: message }, { status: 500 });
	}
};
