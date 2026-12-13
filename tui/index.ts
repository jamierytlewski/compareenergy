import {
	ANSI,
	createDemoAskResponse,
	createDemoDashboardData,
	renderFullScreen,
	renderOnceSnapshot,
	sanitizeTerminalText,
	type TuiAskMessage,
	type TuiDashboardPayload,
	type TuiTab
} from './render';

interface NodeRuntimeProcess {
	argv: string[];
	env: Record<string, string | undefined>;
	stdin: {
		isTTY?: boolean;
		setRawMode: (mode: boolean) => void;
		resume: () => void;
		pause: () => void;
		setEncoding: (encoding: string) => void;
		on: (event: 'data', listener: (chunk: string) => void) => void;
	};
	stdout: {
		write: (chunk: string) => boolean;
	};
	on: (event: 'SIGINT' | 'SIGTERM', listener: () => void) => void;
	exit: (code?: number) => never;
}

const runtimeProcess = (globalThis as unknown as { process: NodeRuntimeProcess }).process;

export interface TuiCliOptions {
	demo: boolean;
	once: boolean;
	help: boolean;
	ask: string | null;
	url: string;
	token: string;
	range: string;
}

export function parseCliArgs(argv: string[]): TuiCliOptions {
	let demo = false;
	let once = false;
	let help = false;
	let ask: string | null = null;
	let url = runtimeProcess.env.COMPARE_ENERGY_URL || 'http://localhost:5173';
	let token = runtimeProcess.env.COMPARE_ENERGY_TOKEN || '';
	let range = '30d';

	let tokenFromFlag = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--demo') demo = true;
		else if (arg === '--once') once = true;
		else if (arg === '--help' || arg === '-h') help = true;
		else if (arg === '--ask' && argv[i + 1]) {
			ask = argv[++i];
		} else if (arg.startsWith('--ask=')) {
			ask = arg.slice(6);
		} else if (arg === '--url' && argv[i + 1]) {
			url = argv[++i];
		} else if (arg.startsWith('--url=')) {
			url = arg.slice(6);
		} else if (arg === '--token' && argv[i + 1]) {
			token = argv[++i];
			tokenFromFlag = true;
		} else if (arg.startsWith('--token=')) {
			token = arg.slice(8);
			tokenFromFlag = true;
		} else if (arg === '--range' && argv[i + 1]) {
			range = argv[++i];
		} else if (arg.startsWith('--range=')) {
			range = arg.slice(8);
		}
	}

	if (tokenFromFlag) {
		console.warn(
			'Warning: --token exposes credentials in shell history and process listings; prefer COMPARE_ENERGY_TOKEN.'
		);
	}

	return {
		demo,
		once,
		help,
		ask,
		url: url.replace(/\/+$/, ''),
		token: token.trim(),
		range
	};
}

function printHelp() {
	console.log(`CompareEnergy Terminal UI

Usage:
  bun run tui [options]

Options:
  --demo              Run offline with realistic sample Powerwall/Enphase/UtilityAPI/Ecobee data
  --once              Render Tabs 1-3 snapshot to stdout and exit 0 (CI/non-TTY friendly)
  --ask "<question>"  One-shot NLP query via POST /api/ai/ask (or demo offline)
  --url <base_url>    CompareEnergy server URL (env: COMPARE_ENERGY_URL, default http://localhost:5173)
  --token <ce_...>    API token from /settings/integrations (env: COMPARE_ENERGY_TOKEN)
  --range <preset>    Comparison range: 7d | 30d | 90d | year | all (default 30d)
  -h, --help          Show this help text`);
}

function assertSafeServerUrl(rawUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`Invalid CompareEnergy URL: ${sanitizeTerminalText(rawUrl)}`);
	}
	const host = parsed.hostname.toLowerCase();
	const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
	if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
		throw new Error(
			'Refusing to send API bearer token over unencrypted HTTP to a non-localhost host. Use https://.'
		);
	}
	return parsed.toString().replace(/\/+$/, '');
}

async function fetchDashboard(opts: TuiCliOptions): Promise<TuiDashboardPayload> {
	if (opts.demo) {
		return createDemoDashboardData();
	}
	if (!opts.token) {
		throw new Error(
			'Missing COMPARE_ENERGY_TOKEN (or --token). Generate one at /settings/integrations or pass --demo.'
		);
	}

	const baseUrl = assertSafeServerUrl(opts.url);
	const res = await fetch(`${baseUrl}/api/tui/dashboard?range=${encodeURIComponent(opts.range)}`, {
		headers: {
			Authorization: `Bearer ${opts.token}`,
			Accept: 'application/json'
		}
	});

	if (!res.ok) {
		const text = await res.text();
		throw new Error(
			`Dashboard API failed (${res.status}): ${sanitizeTerminalText(text).slice(0, 300)}`
		);
	}

	return (await res.json()) as TuiDashboardPayload;
}

interface AskEnergyApiResponse {
	answer?: string;
	toolsUsed?: string[];
	provider?: string;
	error?: string;
}

function parseAskPayload(rawText: string): AskEnergyApiResponse | null {
	try {
		return JSON.parse(rawText) as AskEnergyApiResponse;
	} catch {
		return null;
	}
}

async function askEnergyApi(
	opts: TuiCliOptions,
	question: string,
	history: TuiAskMessage[],
	demoData?: TuiDashboardPayload
): Promise<{ answer: string; toolsUsed: string[]; provider: string }> {
	if (opts.demo) {
		return createDemoAskResponse(question, demoData ?? createDemoDashboardData());
	}
	if (!opts.token) {
		throw new Error(
			'Missing COMPARE_ENERGY_TOKEN (or --token). Generate one at /settings/integrations or pass --demo.'
		);
	}

	const baseUrl = assertSafeServerUrl(opts.url);
	const res = await fetch(`${baseUrl}/api/ai/ask`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${opts.token}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			question,
			history: history.map((m) => ({ role: m.role, content: m.content }))
		})
	});

	const rawText = await res.text();
	const payload = parseAskPayload(rawText);

	if (!res.ok || !payload?.answer) {
		throw new Error(
			sanitizeTerminalText(payload?.error) || `Ask Energy API failed (${res.status})`
		);
	}

	return {
		answer: sanitizeTerminalText(payload.answer, true),
		toolsUsed: (payload.toolsUsed ?? []).map((t) => sanitizeTerminalText(t)),
		provider: sanitizeTerminalText(payload.provider) || 'ai'
	};
}

async function runInteractive(opts: TuiCliOptions, initialData: TuiDashboardPayload) {
	let activeTab: TuiTab = 1;
	let data = initialData;
	let messages: TuiAskMessage[] = [];
	let inputBuffer = '';
	let isAsking = false;
	let statusLine: string | null = null;
	let cleanedUp = false;

	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		if (runtimeProcess.stdin.isTTY) {
			try {
				runtimeProcess.stdin.setRawMode(false);
			} catch {
				// ignore
			}
			runtimeProcess.stdin.pause();
		}
		runtimeProcess.stdout.write(`${ANSI.showCursor}${ANSI.altScreenOff}\n`);
	};

	const render = () => {
		runtimeProcess.stdout.write(
			renderFullScreen({
				activeTab,
				data,
				demoMode: opts.demo,
				messages,
				inputBuffer,
				isAsking,
				statusLine
			})
		);
	};

	const exitClean = (code = 0) => {
		cleanup();
		runtimeProcess.exit(code);
	};

	runtimeProcess.on('SIGINT', () => exitClean(0));
	runtimeProcess.on('SIGTERM', () => exitClean(0));

	if (runtimeProcess.stdin.isTTY) {
		runtimeProcess.stdout.write(`${ANSI.altScreenOn}${ANSI.hideCursor}`);
		runtimeProcess.stdin.setRawMode(true);
		runtimeProcess.stdin.resume();
		runtimeProcess.stdin.setEncoding('utf8');
	}

	render();

	const submitQuestion = async () => {
		const question = inputBuffer.trim();
		if (!question || isAsking) return;
		inputBuffer = '';
		statusLine = null;
		const historySnap = [...messages];
		messages = [...messages, { role: 'user', content: question }];
		isAsking = true;
		render();

		try {
			const res = await askEnergyApi(opts, question, historySnap, data);
			messages = [
				...messages,
				{
					role: 'assistant',
					content: res.answer,
					provider: res.provider,
					toolsUsed: res.toolsUsed
				}
			];
		} catch (err: unknown) {
			statusLine = err instanceof Error ? err.message : 'Request failed';
		} finally {
			isAsking = false;
			render();
		}
	};

	const refreshData = async () => {
		statusLine = 'Refreshing...';
		render();
		try {
			data = await fetchDashboard(opts);
			statusLine = `Updated at ${new Date().toLocaleTimeString()}`;
		} catch (err: unknown) {
			statusLine = err instanceof Error ? err.message : 'Refresh failed';
		}
		render();
	};

	runtimeProcess.stdin.on('data', (chunk: string) => {
		if (chunk === '\x03') {
			exitClean(0);
			return;
		}

		if (chunk === '\t') {
			activeTab = ((activeTab % 4) + 1) as TuiTab;
			render();
			return;
		}

		if (activeTab === 4) {
			if (chunk === '\x1b') {
				activeTab = 1;
				render();
				return;
			}
			if (chunk === '\r' || chunk === '\n') {
				void submitQuestion();
				return;
			}
			if (chunk === '\x7f' || chunk === '\b') {
				inputBuffer = inputBuffer.slice(0, -1);
				render();
				return;
			}
			// Ignore escape sequences (arrow keys, etc.)
			if (!chunk.startsWith('\x1b')) {
				inputBuffer += chunk;
				render();
			}
			return;
		}

		if (chunk === 'q' || chunk === 'Q') {
			exitClean(0);
			return;
		}
		if (chunk === '1') {
			activeTab = 1;
			render();
			return;
		}
		if (chunk === '2') {
			activeTab = 2;
			render();
			return;
		}
		if (chunk === '3') {
			activeTab = 3;
			render();
			return;
		}
		if (chunk === '4') {
			activeTab = 4;
			render();
			return;
		}
		if (chunk === 'r' || chunk === 'R') {
			void refreshData();
		}
	});
}

async function main() {
	const opts = parseCliArgs(runtimeProcess.argv.slice(2));
	if (opts.help) {
		printHelp();
		return;
	}

	if (opts.ask) {
		const res = await askEnergyApi(opts, opts.ask, []);
		console.log(sanitizeTerminalText(res.answer, true));
		console.log(
			`\n[provider: ${sanitizeTerminalText(res.provider)} | tools: ${res.toolsUsed.map((t) => sanitizeTerminalText(t)).join(', ') || 'none'}]`
		);
		return;
	}

	const data = await fetchDashboard(opts);

	if (opts.once || !runtimeProcess.stdin.isTTY) {
		console.log(renderOnceSnapshot(data, opts.demo));
		return;
	}

	await runInteractive(opts, data);
}

const invokedPath = runtimeProcess.argv[1]?.replaceAll('\\', '/') ?? '';
if (invokedPath.endsWith('tui/index.ts')) {
	main().catch((err: unknown) => {
		runtimeProcess.stdout.write(`${ANSI.showCursor}${ANSI.altScreenOff}`);
		console.error(err instanceof Error ? err.message : String(err));
		runtimeProcess.exit(1);
	});
}
