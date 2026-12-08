export type ColorSchemePreference = 'light dark' | 'light' | 'dark';
export type ResolvedColorScheme = 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';

function readInitialPreference(): ColorSchemePreference {
	if (typeof window === 'undefined') return 'light dark';
	try {
		const stored = window.localStorage.getItem(STORAGE_KEY);
		if (stored === 'light' || stored === 'dark' || stored === 'light dark') {
			return stored;
		}
	} catch {
		// Ignore storage access errors
	}
	const meta = document.querySelector('meta[name="color-scheme"]')?.getAttribute('content');
	if (meta === 'light' || meta === 'dark' || meta === 'light dark') {
		return meta;
	}
	return 'light dark';
}

class ThemeController {
	preference = $state<ColorSchemePreference>('light dark');
	#systemPrefersDark = $state(false);
	#initialized = false;

	readonly systemScheme: ResolvedColorScheme = $derived(this.#systemPrefersDark ? 'dark' : 'light');

	readonly resolved: ResolvedColorScheme = $derived(
		this.preference === 'dark' ? 'dark' : this.preference === 'light' ? 'light' : this.systemScheme
	);

	init(): () => void {
		if (typeof window === 'undefined') return () => {};
		if (!this.#initialized) {
			this.#initialized = true;
			this.preference = readInitialPreference();
			this.#applyMeta(this.preference);
		}
		const mql = window.matchMedia('(prefers-color-scheme: dark)');
		this.#systemPrefersDark = mql.matches;

		// Keep any explicitly stored preference intact when the OS preference changes.
		const onChange = (event: MediaQueryListEvent) => {
			this.#systemPrefersDark = event.matches;
		};
		const onStorage = (event: StorageEvent) => {
			if (event.key !== STORAGE_KEY && event.key !== null) return;
			this.preference = readInitialPreference();
			this.#applyMeta(this.preference);
		};
		mql.addEventListener('change', onChange);
		window.addEventListener('storage', onStorage);
		return () => {
			mql.removeEventListener('change', onChange);
			window.removeEventListener('storage', onStorage);
		};
	}

	setPreference(next: ColorSchemePreference) {
		this.preference = next;
		this.#applyMeta(next);
		if (typeof window === 'undefined') return;
		try {
			if (next === 'light dark') {
				window.localStorage.removeItem(STORAGE_KEY);
			} else {
				window.localStorage.setItem(STORAGE_KEY, next);
			}
		} catch {
			// Ignore storage access errors
		}
	}

	toggleTheme() {
		const target: ResolvedColorScheme = this.resolved === 'dark' ? 'light' : 'dark';
		// Check divergence only at storage time: revert to system when target matches OS preference.
		const next: ColorSchemePreference = target === this.systemScheme ? 'light dark' : target;
		this.setPreference(next);
	}

	#applyMeta(pref: ColorSchemePreference) {
		if (typeof document === 'undefined') return;
		const meta = document.querySelector('meta[name="color-scheme"]');
		if (meta) {
			meta.setAttribute('content', pref);
		}
	}
}

export const theme = new ThemeController();
