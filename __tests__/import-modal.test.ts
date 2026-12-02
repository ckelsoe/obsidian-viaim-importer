import type {
	ImportedIndex,
	ImportedRecord,
	RecordingId,
} from 'obsidian-recording-importer-core';
import { formatRunDetails, rowState, stopReason } from '../import-modal';
import { parseRecord } from '../viaim-parse';
import { LIST_ITEM, NOTE_ID } from './fixtures';

function indexWith(record?: ImportedRecord): ImportedIndex {
	const byId = new Map<RecordingId, ImportedRecord>();
	if (record) byId.set(NOTE_ID as RecordingId, record);
	return {
		byId,
		byInstant: new Map(),
		byDay: new Map(),
		canonicalId: (id) => id,
	};
}

describe('rowState', () => {
	const recording = parseRecord(LIST_ITEM);
	const listed = LIST_ITEM.update_time;

	it('is new when no note exists', () => {
		expect(rowState(recording, indexWith())).toBe('new');
	});

	it('is imported when the note has the listed version', () => {
		expect(
			rowState(recording, indexWith({ path: 'a.md', versionMs: listed })),
		).toBe('imported');
	});

	it('offers an update when viaim changed the recording since import', () => {
		expect(
			rowState(
				recording,
				indexWith({ path: 'a.md', versionMs: listed - 1000 }),
			),
		).toBe('update');
	});

	it('ignores the date-and-duration fallback, which can pair different recordings', () => {
		// Fallback maps that answer every key: any lookup there would match.
		class AnyKey extends Map<string, ImportedRecord | null> {
			override get(): ImportedRecord {
				return { path: 'other.md', versionMs: listed };
			}
		}
		const index: ImportedIndex = {
			...indexWith(),
			byInstant: new AnyKey(),
			byDay: new AnyKey(),
		};
		expect(rowState(recording, index)).toBe('new');
	});

	it('counts a note moved out of the output folder as imported', () => {
		expect(rowState(recording, indexWith(), new Set([NOTE_ID]))).toBe(
			'imported',
		);
	});

	it('offers a listed recording as new: the list has no processing state', () => {
		// The import reads the detail and writes a placeholder if viaim has
		// nothing yet; the list alone cannot tell.
		const listed = parseRecord({ ...LIST_ITEM, state: 1 });
		expect(rowState(listed, indexWith())).toBe('new');
	});
});

describe('results view helpers', () => {
	const recording = parseRecord(LIST_ITEM);

	it('explains every early stop and stays quiet on a full run', () => {
		expect(stopReason('auth-failed')).toMatch(/signed out/);
		expect(stopReason('cancelled')).toMatch(/Stop import/);
		expect(stopReason('aborted')).toMatch(/closed/);
		expect(stopReason('completed')).toBeNull();
	});

	it('lists each recording with its outcome in the copied details', () => {
		const text = formatRunDetails(
			{
				stop: 'completed',
				processed: 2,
				results: [
					{
						kind: 'written',
						recording,
						writeOutcome: { status: 'created', path: 'viaim/a.md' },
					},
					{
						kind: 'failed',
						recording,
						reason: 'viaim returned HTTP 500',
						classification: {
							category: 'server-error',
							message: 'viaim returned HTTP 500',
							canRetry: true,
						},
						cause: new Error('x'),
					},
				],
			},
			2,
		);
		expect(text).toContain('Processed 2 of 2; ended: completed');
		expect(text).toContain('CREATED Weekly planning -> viaim/a.md');
		expect(text).toContain('FAILED Weekly planning');
		expect(text).toContain('[server-error]: viaim returned HTTP 500');
	});
});
