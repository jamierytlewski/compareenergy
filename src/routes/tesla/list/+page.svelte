<script lang="ts">
	import type { PageServerData } from './$types';
	let { data }: { data: PageServerData } = $props();
</script>

<main>
	<h1 class="mb-4 text-4xl">Tesla List of Products</h1>
	<p class="mb-4 text-xl">Select a Product below to show up on your screen.</p>
	{#if data.item}
		<form method="post">
			<div class="mb-4">
				{#each data.item.response as item (item.id)}
					<label for={item.id}>
						<input
							type="radio"
							class="mr-2"
							id={item.id}
							name="energy_site_id"
							value={item.energy_site_id}
						/>
						{item.site_name}
					</label>
				{/each}
			</div>
			<div>
				<button
					type="submit"
					class="rounded bg-blue-500 px-4 py-2 font-bold text-white hover:bg-blue-700"
					>Submit</button
				>
			</div>
		</form>
	{/if}
</main>
