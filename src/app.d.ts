/// <reference types="@sveltejs/adapter-cloudflare" />
import type { Session, User } from 'better-auth';

declare global {
	namespace Cloudflare {
		// Worker bindings and secrets are generated into src/worker-configuration.d.ts via `bun run cf-typegen`.
		interface Env {
			ORIGIN?: string;
		}
	}

	namespace App {
		// interface Error {}
		interface Locals {
			user: User | null;
			session: Session | null;
		}
		// interface PageData {}
		// interface PageState {}
		interface Platform {
			env: Cloudflare.Env;
		}
	}
}

export {};
