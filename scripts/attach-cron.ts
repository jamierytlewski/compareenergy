import fs from 'node:fs';
import path from 'node:path';

const workerDir = path.resolve('.svelte-kit/cloudflare/worker');
const indexPath = path.join(workerDir, 'index.js');
const entryPath = path.join(workerDir, 'entry.js');
const wranglerPath = path.join(workerDir, 'wrangler.json');

if (!fs.existsSync(indexPath) || !fs.existsSync(wranglerPath)) {
	console.error(
		`[attach-cron] Missing SvelteKit Cloudflare worker build artifacts in ${workerDir}. Run vp build first.`
	);
	process.exit(1);
}

const entrySource = `import kitWorker from './index.js';

export default {
	fetch: kitWorker.fetch,
	async scheduled(controller, env, ctx) {
		const cronUrl = new URL(
			'/api/cron/sync',
			env.BETTER_AUTH_URL || env.ORIGIN || 'http://localhost:5173'
		);
		const req = new Request(cronUrl, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				origin: cronUrl.origin,
				'x-cron-secret': env.CRON_SECRET ?? '',
				'x-cron-scheduled-time': String(controller?.scheduledTime ?? Date.now()),
				'x-cron-expression': String(controller?.cron ?? '')
			}
		});
		ctx.waitUntil(
			(async () => {
				const res = await kitWorker.fetch(req, env, ctx);
				if (!res.ok) {
					const errText = await res.text().catch(() => '');
					console.error(
						JSON.stringify({
							event: 'cron_sync_failed',
							status: res.status,
							cron: controller?.cron ?? '',
							error: errText.slice(0, 500)
						})
					);
					throw new Error(\`Cron /api/cron/sync failed (\${res.status}): \${errText}\`);
				}
			})()
		);
	}
};
`;

fs.writeFileSync(entryPath, entrySource, 'utf8');

const wranglerConfig = JSON.parse(fs.readFileSync(wranglerPath, 'utf8')) as Record<string, unknown>;
wranglerConfig.main = 'entry.js';
fs.writeFileSync(wranglerPath, JSON.stringify(wranglerConfig, null, 2), 'utf8');

console.log('[attach-cron] Wrote entry.js and updated wrangler.json main -> entry.js');
