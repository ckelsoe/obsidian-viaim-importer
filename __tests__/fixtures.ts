// Synthetic viaim CLI payloads in the shapes `viaim-oversea-cli` 1.1.19
// returned on 2026-12-02 (default JSON mode). Names and text are invented; no
// real recording is used.

import type { CliResult, CliRunner } from '../viaim-client';
import { asyncResult } from './helpers/async-result';

export const NOTE_ID = '4d4b0c1e00004000800000000000000a';

export const LIST_ITEM = {
	address: '',
	duration: 2196000,
	file_type: 0,
	modify_time: 1793744425000,
	record_id: NOTE_ID,
	record_time: 1793741841000,
	record_type: 3,
	state: 0,
	title: 'Weekly planning',
	update_time: 1793744425000,
};

export const DOCUMENT_ITEM = {
	...LIST_ITEM,
	record_id: '4d4b0c1e00004000800000000000000b',
	record_type: -1,
	title: 'Uploaded slides.pdf',
};

export const DETAIL = {
	...LIST_ITEM,
	st: '### Overview of the call\n\nA short planning call.\n\n#### Decisions\n- Agreed the plan',
	summary: '',
	mind: '# Weekly planning\n\n## Opening\n### Agenda shared\n## Planning\nPlan for the week',
	todo_list: [
		{ content: 'Send the\nagenda', status: 0 },
		{ content: 'Book the room', status: 1 },
	],
	muti_summary_list: [
		{ name: 'Highlights', summary_id: 'h1', type: 'highlights' },
		{
			name: 'Real-time Summary',
			summary_id: `${NOTE_ID}_realtime`,
			type: 'realtime',
		},
	],
	text_section_list: [
		{
			content: 'Good morning.',
			start_time: 1660,
			end_time: 3180,
			role_name: 'Speaker 1',
			paragraph_id: '1',
		},
		{
			content: '  ',
			start_time: 3200,
			end_time: 3300,
			role_name: 'Speaker 1',
		},
		{
			content: 'Morning, let us start.',
			start_time: 3400,
			end_time: 6000,
			role_name: 'Speaker 2',
			paragraph_id: '2',
		},
	],
	url: 'https://example-bucket.oss-ap-southeast-1.aliyuncs.com/a/b.mp3?Expires=1&Signature=x',
	images: [],
};

export const VERSION_DETAILS: Record<string, unknown> = {
	h1: {
		name: 'Highlights',
		summary: '## The plan holds\n\nNothing moved.',
		summary_id: 'h1',
		type: '',
	},
	[`${NOTE_ID}_realtime`]: {
		name: 'Real-time Summary',
		summary: JSON.stringify([
			{
				title: 'Opening',
				content: '- Hello',
				start_time: '1660',
				end_time: '107610',
			},
			{
				title: 'Planning',
				content: '- Plan',
				start_time: '107610',
				end_time: '2196000',
			},
		]),
		summary_id: `${NOTE_ID}_realtime`,
		type: '',
	},
};

/** A successful CLI run printing `data` in viaim's envelope. */
export const okResult = (data: unknown): CliResult => ({
	stdout: JSON.stringify({ ok: true, data, meta: { source: 'remote' } }),
	stderr: '',
	exitCode: 0,
});

/** A failed CLI run: the error JSON goes to stderr, as the CLI does. */
export const errorResult = (
	exitCode: number,
	error: Record<string, unknown>,
): CliResult => ({
	stdout: '',
	stderr: JSON.stringify({ ok: false, error }),
	exitCode,
});

/** Value of `--name` in an argument list. */
export function flag(
	args: readonly string[],
	name: string,
): string | undefined {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
}

/** A runner that answers every read command from the fixtures above. */
export function fixtureRunner(calls: string[][] = []): CliRunner {
	return (args) =>
		asyncResult(() => {
			calls.push([...args]);
			const cmd = args.filter((a) => !a.startsWith('-')).join(' ');
			if (cmd.includes('record detail')) return okResult(DETAIL);
			if (cmd.includes('version-detail')) {
				return okResult(
					VERSION_DETAILS[flag(args, '--summary-id') ?? ''],
				);
			}
			if (cmd.includes('record listen list')) {
				return okResult({ data: [], page_tag: '', total: 0 });
			}
			if (cmd.includes('record list')) {
				return okResult({
					data: [LIST_ITEM, DOCUMENT_ITEM],
					page_tag: '',
					total: 2,
				});
			}
			if (cmd.includes('auth status'))
				return okResult({ logged_in: true });
			if (cmd.includes('version')) {
				return okResult({
					environment: 'prod',
					name: 'viaim-oversea-cli',
					version: '1.1.19',
				});
			}
			throw new Error(`unexpected command: ${args.join(' ')}`);
		});
}
