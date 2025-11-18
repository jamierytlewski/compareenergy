<script lang="ts">
	import type { PageServerData } from "./$types";
    let { data } : {data: PageServerData} = $props();
</script>


<main>  
    <h1>Tesla List</h1>
    {#if data.item}
    <form method="post">
        {#each data.item.response as item(item.id)}
            <label for={item.id}>
                <input type="radio" id={item.id} name="energy_site_id" value={item.energy_site_id}/>
                {item.id} - {item.energy_site_id}
            </label>
        {/each}
        <div>
            <button type="submit" class="bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded">Submit</button>
        </div>
    </form>
    {/if}
</main>