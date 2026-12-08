import { describe, expect, it } from 'vite-plus/test';
import { parseInlineMarkdown, parseMarkdown } from './markdown';

describe('Markdown parser', () => {
	it('parses blockquotes, lists, headings, and emphasis into displayable blocks', () => {
		expect(
			parseMarkdown(
				'## Summary\n\n> A short comparison\n\n- **Enphase:** 12 kWh\n- Tesla: *11 kWh*'
			)
		).toEqual([
			{ type: 'heading', level: 2, content: [{ type: 'text', value: 'Summary' }] },
			{ type: 'blockquote', content: [{ type: 'text', value: 'A short comparison' }] },
			{
				type: 'list',
				ordered: false,
				items: [
					[
						{ type: 'bold', value: [{ type: 'text', value: 'Enphase:' }] },
						{ type: 'text', value: ' 12 kWh' }
					],
					[
						{ type: 'text', value: 'Tesla: ' },
						{ type: 'italic', value: [{ type: 'text', value: '11 kWh' }] }
					]
				]
			}
		]);
	});

	it('parses Markdown tables and keeps varying row lengths renderable', () => {
		const blocks = parseMarkdown(
			'| Source | kWh |\n| --- | ---: |\n| Enphase | 12.4 |\n| Tesla | 11.9 |'
		);
		expect(blocks[0]).toMatchObject({
			type: 'table',
			headers: [[{ type: 'text', value: 'Source' }], [{ type: 'text', value: 'kWh' }]],
			rows: [
				[[{ type: 'text', value: 'Enphase' }], [{ type: 'text', value: '12.4' }]],
				[[{ type: 'text', value: 'Tesla' }], [{ type: 'text', value: '11.9' }]]
			]
		});
	});

	it('does not allow unsafe link schemes or protocol-relative paths to become links', () => {
		expect(
			parseInlineMarkdown('[unsafe](javascript:alert(1))').some((item) => item.type === 'link')
		).toBe(false);
		expect(
			parseInlineMarkdown('[phish](//evil.example)').some((item) => item.type === 'link')
		).toBe(false);
		expect(
			parseInlineMarkdown('[phish](/\\evil.example)').some((item) => item.type === 'link')
		).toBe(false);
		expect(parseInlineMarkdown('[phish](//evil.example)')).toEqual([
			{ type: 'text', value: '[phish](//evil.example)' }
		]);
		expect(parseInlineMarkdown('[phish](/\\evil.example)')).toEqual([
			{ type: 'text', value: '[phish](/\\evil.example)' }
		]);
		expect(parseInlineMarkdown('[details](/savings)')).toEqual([
			{ type: 'link', href: '/savings', value: [{ type: 'text', value: 'details' }] }
		]);
	});
});
