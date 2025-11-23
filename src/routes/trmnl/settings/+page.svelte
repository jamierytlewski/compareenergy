<script lang="ts">
	import { resolve } from '$app/paths';
    import { page } from '$app/state';

    import type { PageProps } from './$types';

	let { data }: PageProps = $props();
    
    // Using Svelte 5 reactive primitives
    let uuid = $state(null as string | null);
    let authUrl = $state('');
    
    // Use $effect instead of onMount
    $effect(() => {
        // Get the UUID from query parameter
        uuid = page.url.searchParams.get('uuid');
        
        const redirectUrl = page.url.origin + '/redirect';

        // Base OAuth URL
        const baseUrl = "https://auth.tesla.com/oauth2/v3/authorize";
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: 'cf395bf9-6191-45b9-9145-a1c21943f2f5',
            scope: 'openid user_data energy_device_data offline_access',
            redirect_uri: redirectUrl,
            state: uuid ?? '' // Pass the UUID as state
        });
        
        authUrl = `${baseUrl}?${params.toString()}`;
    });
</script>
<h1 class="text-3xl mb-4">Pwrwll Energy App</h1>
{#if uuid && data.data?.access_token === null} 
    <div><a href={authUrl} class="bg-red-700 text-white font-bold py-2 px-4 rounded p-4 inline-block">Login with Tesla</a></div>
{:else if data.data?.energy_site_id === null}
    <p>No Energy Site ID Found</p>
    <p>
        <a href={resolve("/tesla/list")}>
            Add Energy
        </a>
    </p>
{:else} 
    <p>Data should be flowing in</p> 
{/if}
