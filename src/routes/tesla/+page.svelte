/* eslint-disable svelte/no-navigation-without-resolve */
<script lang="ts">
	import { resolve } from '$app/paths';
    import { page } from '$app/state';

    import type { PageProps } from './$types';

	let { data }: PageProps = $props();
    
    // Using Svelte 5 reactive primitives
    let authUrl = $state('');
    
    // Use $effect instead of onMount
    $effect(() => {
        // Get the UUID from query parameter
        
        const redirectUrl = page.url.origin + '/redirect';

        // Base OAuth URL
        const baseUrl = "https://auth.tesla.com/oauth2/v3/authorize";
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: 'cf395bf9-6191-45b9-9145-a1c21943f2f5',
            scope: 'openid user_data energy_device_data offline_access',
            redirect_uri: redirectUrl,
        });
        
        authUrl = `${baseUrl}?${params.toString()}`;
    });
</script>
<h1 class="text-3xl">Pwrwll Energy App</h1>
<div><a href={authUrl} class="bg-red-700 text-white font-bold py-2 px-4 rounded p-4 inline-block">Login with Tesla</a></div>
