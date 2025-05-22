<script lang="ts">
	import type { PageServerData } from "./$types";
    let { data } : {data: PageServerData} = $props();
</script>


<main>
    <h1>Tesla List</h1>
    {#if data}
        <pre>{JSON.stringify(data, null, 2)}</pre>
    {/if}
</main>