/// <reference types="@sveltejs/adapter-cloudflare" />
import type { Session, User } from 'better-auth';

declare global {
	namespace Cloudflare {
		// Worker bindings from cloudflare.config.ts are generated into .cloudflare/types/index.d.ts;
		// runtime secrets configured outside cloudflare.config.ts are declared here.
		interface Env {
			BETTER_AUTH_SECRET?: string;
			BETTER_AUTH_URL?: string;
			GOOGLE_CLIENT_ID?: string;
			GOOGLE_CLIENT_SECRET?: string;
			GITHUB_CLIENT_ID?: string;
			GITHUB_CLIENT_SECRET?: string;
			ALLOWED_EMAILS?: string;
			TRUSTED_ORIGINS?: string;
			CRON_SECRET?: string;
			GEMINI_API_KEY?: string;
			TESLA_CLIENT_ID?: string;
			CLIENT_ID?: string;
			CLIENT_SECRET?: string;
			ENPHASE_API_KEY?: string;
			ENPHASE_CLIENT_ID?: string;
			ENPHASE_CLIENT_SECRET?: string;
			UTILITY_API_KEY?: string;
			UTILITY_API_WEBHOOK_SECRET?: string;
			ECOBEE_API_KEY?: string;
			TRMNL_CLIENT_ID?: string;
			TRMNL_CLIENT_SECRET?: string;
			ORIGIN?: string;
			TOKEN_ENCRYPTION_KEY?: string;
			ALLOW_OPEN_REGISTRATION?: string;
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
