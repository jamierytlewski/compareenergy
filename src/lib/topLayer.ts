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
	getComputedStyle(probe).display;
	probe.style.display = 'none';
	cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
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

export function openModalDialog(dialog: HTMLDialogElement | null | undefined): void {
	if (!dialog) return;
	dialog.removeAttribute('data-closing');
	if (!dialog.open) {
		dialog.showModal();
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
