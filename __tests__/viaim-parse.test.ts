import type { RecordingId } from 'obsidian-recording-importer-core';
import {
	demoteHeadings,
	formatTodos,
	mindMapToOutline,
	parseAudioUrl,
	parseRecord,
	parseRecordPage,
	parseSummaryText,
	parseSummaryVersions,
	parseTranscript,
	parseVersionDetail,
	ViaimParseError,
} from '../viaim-parse';
import { at, defined } from './helpers/checked';
import {
	DETAIL,
	DOCUMENT_ITEM,
	LIST_ITEM,
	NOTE_ID,
	VERSION_DETAILS,
} from './fixtures';

const id = NOTE_ID as RecordingId;

describe('parseRecord', () => {
	it('maps a list item, with milliseconds turned into seconds', () => {
		const r = parseRecord(LIST_ITEM);
		expect(r.id).toBe(NOTE_ID);
		expect(r.title).toBe('Weekly planning');
		expect(r.createdAt.getTime()).toBe(LIST_ITEM.record_time);
		expect(r.durationSeconds).toBe(2196);
		expect(r.endsAt.getTime()).toBe(LIST_ITEM.record_time + 2196000);
		expect(r.versionMs).toBe(LIST_ITEM.update_time);
		expect(r.contentAvailabilityUnknown).toBe(true);
		expect(r.captureOffsetMinutes).toBeNull();
	});

	it('names an untitled record and tolerates missing times', () => {
		const r = parseRecord({ record_id: 'abc', title: '   ' });
		expect(r.title).toBe('Untitled recording');
		expect(r.durationSeconds).toBe(0);
		expect(r.versionMs).toBeUndefined();
	});

	it.each([[null], [{}], [{ record_id: '' }]])('rejects %j', (item) => {
		expect(() => parseRecord(item)).toThrow(ViaimParseError);
	});
});

describe('parseRecordPage', () => {
	it('leaves out uploaded documents and reads the cursor', () => {
		const page = parseRecordPage({
			data: [LIST_ITEM, DOCUMENT_ITEM],
			page_tag: 'next',
		});
		expect(page.recordings.map((r) => r.id)).toEqual([NOTE_ID]);
		expect(page.nextTag).toBe('next');
	});

	it('treats an empty cursor as the end', () => {
		expect(parseRecordPage({ data: [], page_tag: '' }).nextTag).toBeNull();
	});

	it('rejects a list without a data array', () => {
		expect(() => parseRecordPage({ total: 0 })).toThrow(ViaimParseError);
	});
});

describe('parseTranscript', () => {
	it('keeps speakers and times, and skips blank lines', () => {
		const t = defined(parseTranscript(id, DETAIL));
		expect(t.segments).toHaveLength(2);
		expect(at(t.segments, 0)).toEqual({
			startSeconds: 1.66,
			endSeconds: 3.18,
			text: 'Good morning.',
			speaker: 'Speaker 1',
		});
		expect(t.rawText).toBe('Good morning.\nMorning, let us start.');
	});

	it('is null without lines', () => {
		expect(parseTranscript(id, { text_section_list: [] })).toBeNull();
	});

	it('never lets a line end before it starts', () => {
		const t = defined(
			parseTranscript(id, {
				text_section_list: [
					{ content: 'x', start_time: 5000, end_time: 1000 },
				],
			}),
		);
		expect(at(t.segments, 0).endSeconds).toBe(5);
	});
});

describe('parseSummaryText', () => {
	it('prefers st, then summary', () => {
		expect(parseSummaryText({ st: ' A ', summary: 'B' })).toBe('A');
		expect(parseSummaryText({ st: '', summary: 'B' })).toBe('B');
		expect(parseSummaryText({ st: '  ' })).toBeNull();
	});
});

describe('mindMapToOutline', () => {
	it('turns heading levels into nested bullets', () => {
		expect(
			mindMapToOutline('# Root\n## A\n### A1\n## B\n- note under B'),
		).toBe('- Root\n\t- A\n\t\t- A1\n\t- B\n\t\t- note under B');
	});

	it('is null for an empty map', () => {
		expect(mindMapToOutline('\n  \n')).toBeNull();
	});
});

describe('formatTodos', () => {
	it('writes open and done tasks on one line each', () => {
		expect(
			formatTodos([
				{ content: 'Send the\nagenda', status: 0 },
				{ text: 'Done one', finished: true },
				'Plain string',
				{ other: 'no text' },
			]),
		).toBe('- [ ] Send the agenda\n- [x] Done one\n- [ ] Plain string');
	});

	it('is null without items', () => {
		expect(formatTodos([])).toBeNull();
		expect(formatTodos(undefined)).toBeNull();
	});
});

describe('summary versions', () => {
	it('lists versions with ids only', () => {
		const refs = parseSummaryVersions({
			muti_summary_list: [...DETAIL.muti_summary_list, { name: 'No id' }],
		});
		expect(refs.map((r) => r.summaryId)).toEqual([
			'h1',
			`${NOTE_ID}_realtime`,
		]);
	});

	it('keeps a Markdown version as its own section', () => {
		const ref = at(parseSummaryVersions(DETAIL), 0);
		const v = parseVersionDetail(ref, VERSION_DETAILS['h1']);
		expect(v.section).toEqual({
			heading: 'Highlights',
			text: '### The plan holds\n\nNothing moved.',
		});
		expect(v.chapters).toEqual([]);
	});

	it('turns real-time topics into chapters and sub-sections', () => {
		const ref = at(parseSummaryVersions(DETAIL), 1);
		const v = parseVersionDetail(
			ref,
			VERSION_DETAILS[`${NOTE_ID}_realtime`],
		);
		expect(v.chapters).toEqual([
			{ title: 'Opening', startSeconds: 1.66, endSeconds: 107.61 },
			{ title: 'Planning', startSeconds: 107.61, endSeconds: 2196 },
		]);
		expect(defined(v.section).text).toBe(
			'### Opening\n\n- Hello\n\n### Planning\n\n- Plan',
		);
	});

	it('keeps a real-time version that is not JSON as text', () => {
		const v = parseVersionDetail(
			{ summaryId: 'r', name: 'Real-time Summary', type: 'realtime' },
			{ summary: 'plain words' },
		);
		expect(v.section?.text).toBe('plain words');
	});

	it('rejects a version whose data is not readable', () => {
		const ref = at(parseSummaryVersions(DETAIL), 0);
		expect(() => parseVersionDetail(ref, 'nope')).toThrow(ViaimParseError);
		expect(() => parseVersionDetail(ref, { summary: 5 })).toThrow(
			ViaimParseError,
		);
	});

	it('rejects a version list or transcript of the wrong shape', () => {
		expect(() => parseSummaryVersions({ muti_summary_list: {} })).toThrow(
			ViaimParseError,
		);
		expect(() => parseTranscript(id, { text_section_list: 'x' })).toThrow(
			ViaimParseError,
		);
	});

	it('adds nothing for an empty version', () => {
		const v = parseVersionDetail(at(parseSummaryVersions(DETAIL), 0), {
			summary: '',
		});
		expect(v).toEqual({ section: null, chapters: [] });
	});
});

describe('parseAudioUrl', () => {
	it('accepts https links only', () => {
		expect(parseAudioUrl(DETAIL)).toBe(DETAIL.url);
		expect(parseAudioUrl({ url: 'http://x/a.mp3' })).toBeNull();
		expect(parseAudioUrl({})).toBeNull();
	});
});

describe('demoteHeadings', () => {
	it('moves the highest heading to the given level and keeps the steps', () => {
		expect(demoteHeadings('## A\ntext\n#### B\n## C', 3)).toBe(
			'### A\ntext\n##### B\n### C',
		);
	});

	it('leaves text that is already deep enough, or has no headings', () => {
		expect(demoteHeadings('### A\n#### B', 3)).toBe('### A\n#### B');
		expect(demoteHeadings('no headings', 3)).toBe('no headings');
	});

	it('ignores fenced code and caps at six', () => {
		expect(demoteHeadings('# A\n```\n# comment\n```\n###### F', 3)).toBe(
			'### A\n```\n# comment\n```\n###### F',
		);
	});
});
