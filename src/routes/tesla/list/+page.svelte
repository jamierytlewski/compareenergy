<script lang="ts">
	import type { PageServerData } from "./$types";
    let { data } : {data: PageServerData} = $props();
</script>


<main>  
    <h1 class="text-4xl mb-4">Tesla List of Products</h1>
    <p class="text-xl mb-4">Select a Product below to show up on your screen.</p>
    {#if data.item}
    <form method="post">
        <div class="mb-4">
        {#each data.item.response as item(item.id)}
            <label for={item.id}>
                <input type="radio" class="mr-2" id={item.id} name="energy_site_id" value={item.energy_site_id}/>
                {item.site_name}
            </label>
        {/each}
        </div>
        <div>
            <button type="submit" class="bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded">Submit</button>
        </div>
    </form>
    {/if}
</main>