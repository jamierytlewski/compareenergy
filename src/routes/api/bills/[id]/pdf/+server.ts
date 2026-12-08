import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { verifyBillOwnership } from '#lib/server/billSites.ts';
import { getDb } from '#lib/server/db.ts';
import { logError } from '#lib/server/log.ts';

export const GET: RequestHandler = async ({ params, locals }) => {
	try {
		const email = locals.user?.email;
		if (!email) {
			return json({ error: 'Unauthorized: login required' }, { status: 401 });
		}

		const billId = parseInt(params.id ?? '', 10);
		if (isNaN(billId)) {
			return json({ error: 'Invalid bill ID' }, { status: 400 });
		}

		const db = getDb();
		const verification = await verifyBillOwnership(db, billId, email, locals.user?.id);
		if (verification.error || !verification.bill) {
			return json({ error: verification.error }, { status: verification.status });
		}

		const bill = verification.bill;
		if (!bill.r2_object_key) {
			return json({ error: 'No archived PDF found for this bill' }, { status: 404 });
		}

		if (!env?.BILLS_BUCKET) {
			return json({ error: 'R2 bill archive bucket is unavailable' }, { status: 503 });
		}

		const object = await env.BILLS_BUCKET.get(bill.r2_object_key);
		if (!object) {
			return json({ error: 'Archived PDF object missing from R2' }, { status: 404 });
		}

		const rawName = bill.pdf_filename || `bill-${bill.start_date}-${bill.end_date}.pdf`;
		const safeFilename = rawName.replace(/[^A-Za-z0-9._-]/g, '_');

		return new Response(object.body, {
			headers: {
				'Content-Type': 'application/pdf',
				'Content-Disposition': `inline; filename="${safeFilename}"`,
				'Cache-Control': 'private, max-age=3600',
				'X-Content-Type-Options': 'nosniff',
				'Content-Security-Policy': "default-src 'none'; sandbox"
			}
		});
	} catch (err: unknown) {
		logError('bill_pdf_stream_failed', { billId: params.id ?? null }, err);
		const message = err instanceof Error ? err.message : 'Failed to fetch bill PDF';
		return json({ error: message }, { status: 500 });
	}
};
