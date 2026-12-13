import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ToastController } from './toast.svelte.ts';

describe('ToastController', () => {
	let controller: ToastController;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
		controller = new ToastController();
	});

	afterEach(() => {
		controller.destroy();
		vi.useRealTimers();
	});

	it('keeps show, success, and error toasts persistent by default', () => {
		const infoId = controller.show({ message: 'Info saved' });
		const okId = controller.success('TRMNL display settings saved');
		const errId = controller.error('Failed to save');

		expect(controller.items.map((item) => item.id)).toEqual([infoId, okId, errId]);
		expect(controller.items.every((item) => item.persistent && item.durationMs === null)).toBe(
			true
		);

		vi.advanceTimersByTime(60_000);
		expect(controller.items).toHaveLength(3);
	});

	it('forces danger toasts to stay persistent even if timed options are passed', () => {
		controller.show({
			tone: 'danger',
			message: 'Critical failure',
			persistent: false,
			durationMs: 1000
		});

		expect(controller.items[0]?.persistent).toBe(true);
		expect(controller.items[0]?.durationMs).toBeNull();

		vi.advanceTimersByTime(10_000);
		expect(controller.items).toHaveLength(1);
	});

	it('deduplicates by key and updates in-place at the end of the stack', () => {
		const firstId = controller.info('Initial', { key: 'save-key' });
		controller.info('Other', { key: 'other-key' });
		const secondId = controller.success('Updated', { key: 'save-key' });

		expect(secondId).toBe(firstId);
		expect(controller.items).toHaveLength(2);
		expect(controller.items[0]?.key).toBe('other-key');
		expect(controller.items[1]).toMatchObject({
			id: firstId,
			key: 'save-key',
			tone: 'ok',
			message: 'Updated'
		});
	});

	it('caps stack at 4 items by evicting oldest non-danger toast and preserving danger toasts', () => {
		const errId = controller.error('Critical error');
		const info1 = controller.info('One');
		const info2 = controller.info('Two');
		const info3 = controller.info('Three');
		const info4 = controller.info('Four');

		expect(controller.items.map((item) => item.id)).toEqual([errId, info2, info3, info4]);
		expect(controller.items.some((item) => item.id === info1)).toBe(false);
	});

	it('pauses timed dismissal on hover and focus until both leave, then resumes remaining time', () => {
		const id = controller.success('Copied token', {
			persistent: false,
			durationMs: 4000
		});

		vi.advanceTimersByTime(1500);
		expect(controller.items).toHaveLength(1);

		controller.pause(id, 'hover');
		controller.pause(id, 'focus');
		vi.advanceTimersByTime(10_000);
		expect(controller.items).toHaveLength(1);

		controller.resume(id, 'hover');
		vi.advanceTimersByTime(10_000);
		expect(controller.items).toHaveLength(1);

		controller.resume(id, 'focus');
		vi.advanceTimersByTime(2499);
		expect(controller.items).toHaveLength(1);

		vi.advanceTimersByTime(1);
		expect(controller.items).toHaveLength(0);
	});

	it('handles beginPending for fast resolve, slow resolve/reject, and cancel', () => {
		const fast = controller.beginPending({
			key: 'fast-save',
			message: 'Saving…',
			delayMs: 250
		});
		vi.advanceTimersByTime(100);
		expect(controller.items).toHaveLength(0);

		fast.resolve('Saved fast');
		expect(controller.items).toHaveLength(1);
		expect(controller.items[0]).toMatchObject({
			key: 'fast-save',
			tone: 'ok',
			message: 'Saved fast',
			persistent: true
		});

		vi.advanceTimersByTime(500);
		expect(controller.items).toHaveLength(1);
		expect(controller.items[0]?.tone).toBe('ok');

		const slowSuccess = controller.beginPending({
			key: 'slow-save',
			message: 'Saving slow…',
			delayMs: 250
		});
		vi.advanceTimersByTime(250);
		expect(controller.items).toHaveLength(2);
		const pendingItem = controller.items.find((item) => item.key === 'slow-save');
		expect(pendingItem?.tone).toBe('pending');

		slowSuccess.resolve('Saved slow');
		expect(controller.items).toHaveLength(2);
		expect(controller.items.find((item) => item.key === 'slow-save')).toMatchObject({
			id: pendingItem?.id,
			tone: 'ok',
			message: 'Saved slow'
		});

		const slowError = controller.beginPending({
			key: 'slow-error',
			message: 'Working…',
			delayMs: 250
		});
		vi.advanceTimersByTime(250);
		slowError.reject('Save failed');
		expect(controller.items.find((item) => item.key === 'slow-error')).toMatchObject({
			tone: 'danger',
			message: 'Save failed',
			persistent: true
		});

		const cancelledBeforeShow = controller.beginPending({
			key: 'cancel-early',
			message: 'Working…',
			delayMs: 250
		});
		cancelledBeforeShow.cancel();
		vi.advanceTimersByTime(500);
		expect(controller.items.some((item) => item.key === 'cancel-early')).toBe(false);

		const cancelledAfterShow = controller.beginPending({
			key: 'cancel-late',
			message: 'Working…',
			delayMs: 250
		});
		vi.advanceTimersByTime(250);
		expect(controller.items.some((item) => item.key === 'cancel-late')).toBe(true);
		cancelledAfterShow.cancel();
		expect(controller.items.some((item) => item.key === 'cancel-late')).toBe(false);
	});

	it('increments announcement seq even for repeated identical messages', () => {
		controller.success('Settings saved');
		const first = controller.announcement;
		controller.success('Settings saved');
		const second = controller.announcement;

		expect(first).toEqual({
			text: 'Settings saved',
			priority: 'polite',
			seq: 1
		});
		expect(second).toEqual({
			text: 'Settings saved',
			priority: 'polite',
			seq: 2
		});

		controller.error('Save failed');
		expect(controller.announcement).toEqual({
			text: 'Save failed',
			priority: 'assertive',
			seq: 3
		});
	});
});
