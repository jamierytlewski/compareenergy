<script lang="ts">
	import type { PageServerData } from "./$types";
    let { data } : {data: PageServerData} = $props();
</script>


<main>  
    <h1 class="text-4xl mb-4">Select Tesla Energy Sites</h1>
    <p class="text-xl mb-4">Select the properties you want to track below.</p>
    {#if data.item}
    <form method="post">
        <div class="mb-4 space-y-2">
        {#each data.item.response as item(item.id)}
            <label for={item.id} class="block border p-4 rounded-md shadow-sm hover:bg-gray-50 flex items-center">
                <input type="checkbox" class="mr-3 w-5 h-5 text-blue-600 rounded focus:ring-blue-500" id={item.id} name="energy_site_ids" value={item.energy_site_id}/>
                <input type="hidden" name={`site_name_${item.energy_site_id}`} value={item.site_name} />
                <span class="text-lg">{item.site_name}</span>
            </label>
        {/each}
        </div>
        <div>
            <button type="submit" class="bg-blue-600 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded transition">Save Sites</button>
        </div>
    </form>
    {/if}
</main>
