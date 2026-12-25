<script lang="ts">
	import type { InlineMarkdown, MarkdownBlock } from '#lib/markdown.ts';

	let { blocks }: { blocks: MarkdownBlock[] } = $props();
</script>

{#snippet inline(items: InlineMarkdown[])}
	{#each items as item, index (index)}
		{#if item.type === 'text'}
			{item.value}
		{:else if item.type === 'bold'}
			<strong>{@render inline(item.value)}</strong>
		{:else if item.type === 'italic'}
			<em>{@render inline(item.value)}</em>
		{:else if item.type === 'code'}
			<code>{item.value}</code>
		{:else}
			<a
				href={item.href}
				target={/^https?:\/\//i.test(item.href) ? '_blank' : undefined}
				rel="noopener noreferrer"
			>
				{@render inline(item.value)}
			</a>
		{/if}
	{/each}
{/snippet}

<div class="ai-markdown">
	{#each blocks as block, index (index)}
		{#if block.type === 'heading'}
			{#if block.level <= 2}
				<h3>{@render inline(block.content)}</h3>
			{:else}
				<h4>{@render inline(block.content)}</h4>
			{/if}
		{:else if block.type === 'paragraph'}
			<p>{@render inline(block.content)}</p>
		{:else if block.type === 'blockquote'}
			<blockquote>{@render inline(block.content)}</blockquote>
		{:else if block.type === 'list'}
			{#if block.ordered}
				<ol>
					{#each block.items as item, itemIndex (itemIndex)}<li>{@render inline(item)}</li>{/each}
				</ol>
			{:else}
				<ul>
					{#each block.items as item, itemIndex (itemIndex)}<li>{@render inline(item)}</li>{/each}
				</ul>
			{/if}
		{:else if block.type === 'code'}
			<pre><code>{block.value}</code></pre>
		{:else}
			<div class="ai-markdown-table">
				<table>
					<thead>
						<tr>
							{#each block.headers as cell, cellIndex (cellIndex)}
								<th>{@render inline(cell)}</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each block.rows as row, rowIndex (rowIndex)}
							<tr>
								{#each row as cell, cellIndex (`${rowIndex}-${cellIndex}`)}
									<td>{@render inline(cell)}</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	{/each}
</div>

<style>
	.ai-markdown :global(p),
	.ai-markdown :global(ul),
	.ai-markdown :global(ol),
	.ai-markdown :global(blockquote),
	.ai-markdown :global(pre) {
		margin: 0.25rem 0;
	}
	.ai-markdown :global(h3),
	.ai-markdown :global(h4) {
		margin: 0.65rem 0 0.2rem;
		color: var(--color-accent-text);
		font-weight: 700;
	}
	.ai-markdown :global(h3) {
		font-size: 0.95rem;
	}
	.ai-markdown :global(h4) {
		font-size: 0.875rem;
	}
	.ai-markdown :global(ul),
	.ai-markdown :global(ol) {
		padding-left: 1.25rem;
	}
	.ai-markdown :global(ul) {
		list-style: disc;
	}
	.ai-markdown :global(ol) {
		list-style: decimal;
	}
	.ai-markdown :global(blockquote) {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		padding: 0.15rem 0 0.15rem 0.75rem;
		color: var(--color-ink-muted);
		white-space: pre-line;
	}
	.ai-markdown :global(code) {
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		padding: 0.08rem 0.25rem;
		font-family: var(--font-mono);
	}
	.ai-markdown :global(pre) {
		overflow-x: auto;
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		background: var(--color-surface);
		padding: 0.75rem;
	}
	.ai-markdown :global(pre code) {
		padding: 0;
	}
	.ai-markdown :global(a) {
		color: var(--color-accent-text);
		text-decoration: underline;
		text-underline-offset: 0.15em;
	}
	.ai-markdown-table {
		max-width: 100%;
		overflow-x: auto;
	}
	.ai-markdown :global(table) {
		width: 100%;
		border-collapse: collapse;
		font-variant-numeric: tabular-nums;
	}
	.ai-markdown :global(th),
	.ai-markdown :global(td) {
		border-bottom: 1px solid var(--color-border);
		padding: 0.4rem 0.55rem;
		text-align: left;
		white-space: nowrap;
	}
	.ai-markdown :global(th) {
		color: var(--color-ink);
		font-weight: 600;
	}
</style>
