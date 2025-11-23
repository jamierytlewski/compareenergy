<script lang="ts">
	import type { PageServerData } from "./$types";
    let { data } : {data: PageServerData} = $props();
</script>


<main>
    <h1>Tesla List</h1>
    <code>{JSON.stringify(data)}</code>
</main>