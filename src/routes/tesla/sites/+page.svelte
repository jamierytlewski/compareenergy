<script lang="ts">
	import type { PageServerData } from './$types';
	let { data }: { data: PageServerData } = $props();
</script>

<main>
	<h1 class="mb-4 text-4xl">Select Tesla Energy Sites</h1>
	<p class="mb-4 text-xl">Select the properties you want to track below.</p>
	{#if data.item}
		<form method="post">
			<div class="mb-4 space-y-2">
				{#each data.item.response as item (item.id)}
					<label
						for={item.id}
						class="block flex items-center rounded-md border p-4 shadow-sm hover:bg-gray-50"
					>
						<input
							type="checkbox"
							class="mr-3 h-5 w-5 rounded text-blue-600 focus:ring-blue-500"
							id={item.id}
							name="energy_site_ids"
							value={item.energy_site_id}
						/>
						<input type="hidden" name={`site_name_${item.energy_site_id}`} value={item.site_name} />
						<span class="text-lg">{item.site_name}</span>
					</label>
				{/each}
			</div>
			<div>
				<button
					type="submit"
					class="rounded bg-blue-600 px-4 py-2 font-bold text-white transition hover:bg-blue-700"
					>Save Sites</button
				>
			</div>
		</form>
	{/if}
</main>
