import { env } from 'cloudflare:workers';
import { json, type RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { utilityBillChargesTable, utilityBillsTable } from '../../../../db/schema';
import { calculateBillSavings } from '#lib/savingsEngine.ts';
import { resolveBillSiteCalculationContext, verifyBillOwnership } from '#lib/server/billSites.ts';
import { getDb } from '#lib/server/db.ts';
import { logError, logWarn } from '#lib/server/log.ts';

export const DELETE: RequestHandler = async ({ params, locals }) => {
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

		if (verification.bill.r2_object_key && env?.BILLS_BUCKET) {
			try {
				await env.BILLS_BUCKET.delete(verification.bill.r2_object_key);
			} catch (r2Err) {
				logWarn(
					'bill_pdf_r2_delete_failed',
					{ billId, key: verification.bill.r2_object_key },
					r2Err
				);
			}
		}

		await db.delete(utilityBillChargesTable).where(eq(utilityBillChargesTable.bill_id, billId));
		await db.delete(utilityBillsTable).where(eq(utilityBillsTable.id, billId));

		return json({ success: true });
	} catch (err: unknown) {
		logError('bill_delete_failed', { billId: params.id ?? null }, err);
		const message = err instanceof Error ? err.message : 'Failed to delete bill';
		return json({ error: message }, { status: 500 });
	}
};

export const POST: RequestHandler = async ({ params, locals }) => {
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

		const ctx = await resolveBillSiteCalculationContext(
			db,
			verification.bill.site_id,
			locals.user?.id
		);
		const savings = await calculateBillSavings(
			db,
			billId,
			verification.bill.site_id,
			ctx.timezone,
			{ teslaSiteId: ctx.teslaSiteId }
		);
		return json({ success: true, savings });
	} catch (err: unknown) {
		logError('bill_recalculate_failed', { billId: params.id ?? null }, err);
		const message = err instanceof Error ? err.message : 'Failed to recalculate bill';
		return json({ error: message }, { status: 500 });
	}
};
