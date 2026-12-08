export type InlineMarkdown =
	| { type: 'text'; value: string }
	| { type: 'bold'; value: InlineMarkdown[] }
	| { type: 'italic'; value: InlineMarkdown[] }
	| { type: 'code'; value: string }
	| { type: 'link'; value: InlineMarkdown[]; href: string };

export type MarkdownBlock =
	| { type: 'heading'; level: number; content: InlineMarkdown[] }
	| { type: 'paragraph'; content: InlineMarkdown[] }
	| { type: 'blockquote'; content: InlineMarkdown[] }
	| { type: 'list'; ordered: boolean; items: InlineMarkdown[][] }
	| { type: 'code'; language: string | null; value: string }
	| { type: 'table'; headers: InlineMarkdown[][]; rows: InlineMarkdown[][][] };

function safeHref(raw: string): string | null {
	const value = raw.trim();
	if (
		/^https?:\/\//i.test(value) ||
		/^mailto:/i.test(value) ||
		(value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\'))
	) {
		return value;
	}
	return null;
}

export function parseInlineMarkdown(input: string): InlineMarkdown[] {
	const tokens: InlineMarkdown[] = [];
	let cursor = 0;
	const pattern =
		/(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\([^) \n]+(?: +["'][^"']*["'])?\))/g;

	for (const match of input.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (index > cursor) tokens.push({ type: 'text', value: input.slice(cursor, index) });
		const raw = match[0];
		if (raw.startsWith('`')) {
			tokens.push({ type: 'code', value: raw.slice(1, -1) });
		} else if (raw.startsWith('**') || raw.startsWith('__')) {
			tokens.push({ type: 'bold', value: parseInlineMarkdown(raw.slice(2, -2)) });
		} else if (raw.startsWith('*') || raw.startsWith('_')) {
			tokens.push({ type: 'italic', value: parseInlineMarkdown(raw.slice(1, -1)) });
		} else {
			const link = raw.match(/^\[([^\]]+)\]\(([^) \n]+)(?: +["'][^"']*["'])?\)$/);
			const href = link ? safeHref(link[2]) : null;
			if (link && href) {
				tokens.push({ type: 'link', value: parseInlineMarkdown(link[1]), href });
			} else {
				tokens.push({ type: 'text', value: raw });
			}
		}
		cursor = index + raw.length;
	}
	if (cursor < input.length) tokens.push({ type: 'text', value: input.slice(cursor) });
	return tokens;
}

function tableCells(line: string): string[] {
	const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
	return trimmed.split('|').map((cell) => cell.trim());
}

function isTableDivider(line: string): boolean {
	const cells = tableCells(line);
	return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function parseMarkdown(input: string): MarkdownBlock[] {
	const lines = input.replace(/\r\n?/g, '\n').split('\n');
	const blocks: MarkdownBlock[] = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index];
		if (!line.trim()) {
			index++;
			continue;
		}

		const fence = line.trim().match(/^```([\w-]*)\s*$/);
		if (fence) {
			const code: string[] = [];
			index++;
			while (index < lines.length && !lines[index].trim().startsWith('```')) {
				code.push(lines[index++]);
			}
			if (index < lines.length) index++;
			blocks.push({ type: 'code', language: fence[1] || null, value: code.join('\n') });
			continue;
		}

		const heading = line.match(/^(#{1,6})\s+(.+)$/);
		if (heading) {
			blocks.push({
				type: 'heading',
				level: heading[1].length,
				content: parseInlineMarkdown(heading[2])
			});
			index++;
			continue;
		}

		if (index + 1 < lines.length && line.includes('|') && isTableDivider(lines[index + 1])) {
			const headers = tableCells(line).map(parseInlineMarkdown);
			index += 2;
			const rows: InlineMarkdown[][][] = [];
			while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
				rows.push(tableCells(lines[index]).map(parseInlineMarkdown));
				index++;
			}
			blocks.push({ type: 'table', headers, rows });
			continue;
		}

		const quote = line.match(/^>\s?(.*)$/);
		if (quote) {
			const content = [quote[1]];
			index++;
			while (index < lines.length) {
				const next = lines[index].match(/^>\s?(.*)$/);
				if (!next) break;
				content.push(next[1]);
				index++;
			}
			blocks.push({ type: 'blockquote', content: parseInlineMarkdown(content.join('\n')) });
			continue;
		}

		const unordered = line.match(/^\s*[-*+]\s+(.+)$/);
		const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
		if (unordered || ordered) {
			const isOrdered = Boolean(ordered);
			const items: InlineMarkdown[][] = [];
			const itemPattern = isOrdered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*+]\s+(.+)$/;
			while (index < lines.length) {
				const item = lines[index].match(itemPattern);
				if (!item) break;
				items.push(parseInlineMarkdown(item[1]));
				index++;
			}
			blocks.push({ type: 'list', ordered: isOrdered, items });
			continue;
		}

		const paragraph = [line.trim()];
		index++;
		while (
			index < lines.length &&
			lines[index].trim() &&
			!lines[index].match(/^(#{1,6})\s+/) &&
			!lines[index].match(/^\s*(?:[-*+]\s+|\d+[.)]\s+|```|>)/) &&
			!(index + 1 < lines.length && lines[index].includes('|') && isTableDivider(lines[index + 1]))
		) {
			paragraph.push(lines[index].trim());
			index++;
		}
		blocks.push({ type: 'paragraph', content: parseInlineMarkdown(paragraph.join(' ')) });
	}

	return blocks;
}
