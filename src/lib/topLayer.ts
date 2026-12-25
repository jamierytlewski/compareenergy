let cachedDisplayTransitionSupport: boolean | undefined;

/**
 * Detect genuine discrete `display` transition support across top-layer elements.
 * Avoids Firefox bug 1882408 where CSS.supports('transition-behavior', 'allow-discrete')
 * reports true even though `display` snaps to `none` immediately.
 */
export function canTransitionDisplay(): boolean {
	if (cachedDisplayTransitionSupport !== undefined) return cachedDisplayTransitionSupport;
	if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
		return false;
	}
	if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete')) {
		cachedDisplayTransitionSupport = false;
		return false;
	}
	const probe = document.createElement('div');
	probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
	document.body.appendChild(probe);
	const beforeHide = getComputedStyle(probe).display;
	probe.style.display = 'none';
	cachedDisplayTransitionSupport =
		beforeHide === 'block' && getComputedStyle(probe).display === 'block';
	probe.remove();
	return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
	return (
		typeof window !== 'undefined' &&
		Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
		canTransitionDisplay()
	);
}

const modalStateListeners = new Set<(open: boolean) => void>();

export function hasOpenModalDialog(): boolean {
	return typeof document !== 'undefined' && Boolean(document.querySelector('dialog:modal'));
}

function notifyModalDialogState(): void {
	const open = hasOpenModalDialog();
	for (const listener of modalStateListeners) {
		listener(open);
	}
}

export function subscribeModalDialogState(listener: (open: boolean) => void): () => void {
	modalStateListeners.add(listener);
	return () => {
		modalStateListeners.delete(listener);
	};
}

function isPopoverElementOpen(el: HTMLElement): boolean {
	try {
		return el.matches(':popover-open');
	} catch {
		return false;
	}
}

export function isManualPopoverOpen(el: HTMLElement | null | undefined): boolean {
	if (!el) return false;
	return isPopoverElementOpen(el) || el.hasAttribute('data-popover-open');
}

export function openManualPopover(el: HTMLElement | null | undefined): void {
	if (!el) return;
	el.removeAttribute('data-closing');
	el.setAttribute('data-popover-open', '');
	if (typeof el.showPopover === 'function' && !isPopoverElementOpen(el)) {
		try {
			el.showPopover();
		} catch {
			// Ignore environments where manual popover API throws
		}
	}
}

export async function closeManualPopover(el: HTMLElement | null | undefined): Promise<void> {
	if (!el || !isManualPopoverOpen(el)) return;

	const reducedMotion =
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	if (!reducedMotion && !supportsTopLayerExit()) {
		el.setAttribute('data-closing', '');
		const animations = el.getAnimations({ subtree: true });
		if (animations.length > 0) {
			await Promise.race([
				Promise.allSettled(animations.map((anim) => anim.finished)),
				new Promise<void>((resolve) => setTimeout(resolve, 220))
			]);
		}
		if (!el.hasAttribute('data-closing')) return;
		el.removeAttribute('data-closing');
	}

	el.removeAttribute('data-popover-open');
	if (typeof el.hidePopover === 'function' && isPopoverElementOpen(el)) {
		try {
			el.hidePopover();
		} catch {
			// Ignore environments where manual popover API throws
		}
	}
}

export function openModalDialog(dialog: HTMLDialogElement | null | undefined): void {
	if (!dialog) return;
	dialog.removeAttribute('data-closing');
	if (!dialog.open) {
		dialog.showModal();
		dialog.addEventListener('close', notifyModalDialogState, { once: true });
		notifyModalDialogState();
	}
}

export async function closeModalDialog(
	dialog: HTMLDialogElement | null | undefined
): Promise<void> {
	if (!dialog || !dialog.open) return;

	const reducedMotion =
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	if (!reducedMotion && !supportsTopLayerExit()) {
		dialog.setAttribute('data-closing', '');
		const animations = dialog.getAnimations({ subtree: true });
		if (animations.length > 0) {
			await Promise.race([
				Promise.allSettled(animations.map((anim) => anim.finished)),
				new Promise<void>((resolve) => setTimeout(resolve, 280))
			]);
		}
		if (!dialog.hasAttribute('data-closing')) return;
		dialog.removeAttribute('data-closing');
	}

	if (dialog.open) {
		dialog.close();
		notifyModalDialogState();
	}
}

/**
 * Adds light-dismiss backdrop click handling for browsers without native `closedby="any"`
 * (e.g., Safari) and intercepts `cancel` so exit animations run cleanly on `Esc` too.
 */
export function attachDialogDismissHandlers(
	dialog: HTMLDialogElement,
	onDismiss: () => void
): () => void {
	const onCancel = (event: Event) => {
		event.preventDefault();
		void closeModalDialog(dialog).then(() => {
			onDismiss();
		});
	};
	dialog.addEventListener('cancel', onCancel);

	let cleanupBackdrop = () => {};
	if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
		const isOutsideDialogBox = (e: PointerEvent) => {
			const rect = dialog.getBoundingClientRect();
			return (
				e.clientX < rect.left ||
				e.clientX > rect.right ||
				e.clientY < rect.top ||
				e.clientY > rect.bottom
			);
		};
		let pressedOutside = false;
		const onPointerDown = (e: PointerEvent) => {
			pressedOutside = dialog.open && isOutsideDialogBox(e);
		};
		const onPointerUp = (e: PointerEvent) => {
			if (pressedOutside && dialog.open && isOutsideDialogBox(e)) {
				pressedOutside = false;
				void closeModalDialog(dialog).then(() => {
					onDismiss();
				});
			} else {
				pressedOutside = false;
			}
		};
		dialog.addEventListener('pointerdown', onPointerDown);
		dialog.addEventListener('pointerup', onPointerUp);
		cleanupBackdrop = () => {
			dialog.removeEventListener('pointerdown', onPointerDown);
			dialog.removeEventListener('pointerup', onPointerUp);
		};
	}

	return () => {
		dialog.removeEventListener('cancel', onCancel);
		cleanupBackdrop();
	};
}
