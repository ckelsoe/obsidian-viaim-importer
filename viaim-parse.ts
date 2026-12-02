// Maps viaim CLI output (`viaim-oversea-cli ... ` in its default JSON mode) onto
// the shared recording model. Pure functions, no process calls: every field is
// read with a type guard, because the CLI's JSON contract lists fewer fields
// than it returns and any of them may be missing on older records.

import type {
	AdditionalSummary,
	Chapter,
	Recording,
	RecordingId,
	Transcript,
	TranscriptSegment,
} from 'obsidian-recording-importer-core';

export class ViaimParseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ViaimParseError';
	}
}

type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(obj: Json, key: string): string | undefined {
	const v = obj[key];
	return typeof v === 'string' ? v : undefined;
}

/** A number, or a string of digits (the real-time summary sends times as text). */
function num(obj: Json, key: string): number | undefined {
	const v = obj[key];
	if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
	if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) {
		return Number(v);
	}
	return undefined;
}

function records(value: unknown): Json[] {
	return Array.isArray(value) ? value.filter(isRecord) : [];
}

function toRecordingId(value: string): RecordingId {
	return value as RecordingId;
}

/** viaim's `record_type` for an uploaded document (PDF, slides): not a recording. */
const TYPE_UPLOADED_DOCUMENT = -1;

/** One list or detail item as a Recording. Throws on a missing id. */
export function parseRecord(item: unknown): Recording {
	if (!isRecord(item)) throw new ViaimParseError('Record is not an object');
	const id = str(item, 'record_id');
	if (id === undefined || id.length === 0) {
		throw new ViaimParseError('Record has no record_id');
	}
	const startMs = num(item, 'record_time') ?? num(item, 'create_time') ?? 0;
	const durationSeconds = Math.max(0, (num(item, 'duration') ?? 0) / 1000);
	const updatedMs = num(item, 'update_time');
	return {
		id: toRecordingId(id),
		title: str(item, 'title')?.trim() || 'Untitled recording',
		createdAt: new Date(startMs),
		endsAt: new Date(startMs + durationSeconds * 1000),
		durationSeconds,
		// viaim reports no per-recording time zone; the writer falls back to the
		// configured or device zone.
		captureOffsetMinutes: null,
		// The list carries no processing state. The detail read decides: a
		// record with neither transcript nor summary becomes a placeholder.
		transcriptAvailable: true,
		summaryAvailable: true,
		contentAvailabilityUnknown: true,
		isTrashed: false,
		...(updatedMs !== undefined ? { versionMs: updatedMs } : {}),
	};
}

export interface RecordPage {
	readonly recordings: readonly Recording[];
	/** Cursor for the next page, or null at the end. */
	readonly nextTag: string | null;
}

/** `data` of `record list` / `record listen list`. Uploaded documents are left out. */
export function parseRecordPage(data: unknown): RecordPage {
	if (!isRecord(data))
		throw new ViaimParseError('Record list is not an object');
	const items = data['data'];
	if (!Array.isArray(items)) {
		throw new ViaimParseError('Record list has no data array');
	}
	const tag = str(data, 'page_tag') ?? '';
	return {
		recordings: items
			.filter(
				(item: unknown) =>
					!isRecord(item) ||
					num(item, 'record_type') !== TYPE_UPLOADED_DOCUMENT,
			)
			.map(parseRecord),
		nextTag: tag.length > 0 ? tag : null,
	};
}

/** `data.text_section_list` of `record detail`. Null when it has no lines. */
export function parseTranscript(
	id: RecordingId,
	detail: Json,
): Transcript | null {
	const rows = detail['text_section_list'];
	if (rows !== undefined && rows !== null && !Array.isArray(rows)) {
		throw new ViaimParseError('Record transcript is not a list');
	}
	const segments: TranscriptSegment[] = [];
	for (const row of records(rows)) {
		const text = str(row, 'content')?.trim() ?? '';
		if (text.length === 0) continue;
		const startMs = num(row, 'start_time') ?? 0;
		const endMs = num(row, 'end_time') ?? startMs;
		const speaker = str(row, 'role_name')?.trim();
		segments.push({
			startSeconds: startMs / 1000,
			endSeconds: Math.max(startMs, endMs) / 1000,
			text,
			...(speaker ? { speaker } : {}),
		});
	}
	if (segments.length === 0) return null;
	return {
		id,
		segments,
		rawText: segments.map((s) => s.text).join('\n'),
	};
}

/**
 * The main summary: `st` (what the viaim app shows as the summary), else the
 * older `summary` field. Null when both are empty.
 */
export function parseSummaryText(detail: Json): string | null {
	const text =
		(str(detail, 'st') ?? '').trim() ||
		(str(detail, 'summary') ?? '').trim();
	return text.length > 0 ? text : null;
}

/**
 * viaim's mind map is Markdown with one heading per node (`#` root, `##`
 * child, and so on). Inside a note those headings would break its outline, so
 * each becomes a bullet indented by its depth. Other lines become a bullet one
 * level below the last heading. Null when the map is empty.
 */
export function mindMapToOutline(markdown: string): string | null {
	const out: string[] = [];
	let depth = 0;
	for (const raw of markdown.split('\n')) {
		const line = raw.trim();
		if (line.length === 0) continue;
		const heading = /^(#{1,6})\s(.*)$/.exec(line);
		if (heading) {
			depth = (heading[1] ?? '#').length - 1;
			out.push(`${'\t'.repeat(depth)}- ${(heading[2] ?? '').trim()}`);
		} else {
			const text = line.replace(/^[-*+]\s+/, '');
			out.push(`${'\t'.repeat(out.length > 0 ? depth + 1 : 0)}- ${text}`);
		}
	}
	return out.length > 0 ? out.join('\n') : null;
}

/**
 * `data.todo_list` of `record detail` as a Markdown task list. No account seen
 * so far had any, so the item shape is read loosely: a plain string, or an
 * object whose text is in `content`, `text`, `todo` or `title`, done when a
 * `status`, `state` or `finished` field is 1 or true. Null when empty.
 */
export function formatTodos(value: unknown): string | null {
	const lines: string[] = [];
	for (const item of Array.isArray(value) ? (value as unknown[]) : []) {
		let text: string | undefined;
		let done = false;
		if (typeof item === 'string') {
			text = item;
		} else if (isRecord(item)) {
			text =
				str(item, 'content') ??
				str(item, 'text') ??
				str(item, 'todo') ??
				str(item, 'title');
			done = ['status', 'state', 'finished'].some(
				(k) => item[k] === 1 || item[k] === true,
			);
		}
		const clean = text?.replace(/\s+/g, ' ').trim();
		if (clean) lines.push(`- [${done ? 'x' : ' '}] ${clean}`);
	}
	return lines.length > 0 ? lines.join('\n') : null;
}

/** One entry of `muti_summary_list` (viaim's spelling). */
export interface SummaryVersionRef {
	readonly summaryId: string;
	readonly name: string;
	/** `highlights`, `realtime`, or empty for a template summary. */
	readonly type: string;
}

export function parseSummaryVersions(detail: Json): SummaryVersionRef[] {
	const list = detail['muti_summary_list'];
	if (list !== undefined && list !== null && !Array.isArray(list)) {
		throw new ViaimParseError('Summary version list is not a list');
	}
	const out: SummaryVersionRef[] = [];
	for (const row of records(list)) {
		const summaryId = str(row, 'summary_id');
		if (!summaryId) continue;
		out.push({
			summaryId,
			name: str(row, 'name')?.trim() || 'Summary',
			type: str(row, 'type') ?? '',
		});
	}
	return out;
}

/**
 * Push Markdown headings down so the highest one sits at `level`. A summary
 * version sits under the note's own `## <name>` heading, and viaim writes
 * some versions with `##` headings that would otherwise read as siblings of
 * the note's sections. Fenced code is left alone; nothing goes below `######`.
 */
export function demoteHeadings(markdown: string, level: number): string {
	const lines = markdown.split('\n');
	let fenced = false;
	const headingAt: boolean[] = lines.map((line) => {
		if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
		return !fenced && /^#{1,6}\s/.test(line);
	});
	const top = Math.min(
		...lines
			.filter((_, i) => headingAt[i])
			.map((line) => /^#+/.exec(line)?.[0].length ?? level),
	);
	const shift = level - top;
	if (!Number.isFinite(shift) || shift <= 0) return markdown;
	return lines
		.map((line, i) => {
			if (!headingAt[i]) return line;
			const hashes = /^#+/.exec(line)?.[0].length ?? 0;
			return '#'.repeat(Math.min(6, hashes + shift)) + line.slice(hashes);
		})
		.join('\n');
}

/** What one summary version adds to a note. */
export interface VersionContent {
	readonly section: AdditionalSummary | null;
	readonly chapters: readonly Chapter[];
}

/**
 * `data` of `record summary version-detail`. A real-time summary's text is a
 * JSON array of topics (`title`, `content`, `start_time`, `end_time` in ms as
 * text): each topic becomes a chapter and a sub-section. Any other version is
 * Markdown, kept as it is.
 */
export function parseVersionDetail(
	ref: SummaryVersionRef,
	data: unknown,
): VersionContent {
	// A version that fails to read must fail the import: writing the note
	// without it would drop the section an earlier import saved.
	if (
		!isRecord(data) ||
		(data['summary'] !== undefined && typeof data['summary'] !== 'string')
	) {
		throw new ViaimParseError(
			`Summary version "${ref.name}" is not readable`,
		);
	}
	const text = (str(data, 'summary') ?? '').trim();
	if (text.length === 0) return { section: null, chapters: [] };
	if (ref.type !== 'realtime') {
		return {
			section: { heading: ref.name, text: demoteHeadings(text, 3) },
			chapters: [],
		};
	}
	let topics: Json[];
	try {
		topics = records(JSON.parse(text));
	} catch {
		// Not the JSON array this type normally holds: keep the text as it is.
		return { section: { heading: ref.name, text }, chapters: [] };
	}
	const chapters: Chapter[] = [];
	const parts: string[] = [];
	for (const topic of topics) {
		const title = str(topic, 'title')?.trim();
		const content = str(topic, 'content')?.trim();
		const start = num(topic, 'start_time');
		const end = num(topic, 'end_time');
		if (title && start !== undefined) {
			chapters.push({
				title,
				startSeconds: start / 1000,
				...(end !== undefined && end >= start
					? { endSeconds: end / 1000 }
					: {}),
			});
		}
		if (title || content) {
			parts.push(
				[title ? `### ${title}` : '', content ?? '']
					.filter(Boolean)
					.join('\n\n'),
			);
		}
	}
	return {
		section:
			parts.length > 0
				? { heading: ref.name, text: parts.join('\n\n') }
				: null,
		chapters,
	};
}

/** The record's signed audio link (`data.url`), https only, or null. */
export function parseAudioUrl(detail: Json): string | null {
	const url = str(detail, 'url');
	return url !== undefined && /^https:\/\//i.test(url) ? url : null;
}
