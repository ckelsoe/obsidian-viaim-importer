// The note a viaim recording becomes, end to end through the shared writer.
// The snapshot is the stored format: frontmatter keys and markers must not
// change once users have notes.
import { NoteWriter, type RecordingId } from 'obsidian-recording-importer-core';
import { ViaimClient } from '../viaim-client';
import { VIAIM_PROFILE } from '../viaim-profile';
import { parseRecord } from '../viaim-parse';
import { insertAudioSection } from '../audio-pipeline';
import { makeFakeVault } from './helpers/fake-vault';
import { defined } from './helpers/checked';
import { DETAIL, LIST_ITEM, NOTE_ID, fixtureRunner } from './fixtures';

async function renderNote(existing?: string): Promise<string> {
	const client = new ViaimClient(fixtureRunner(), () => 'viaim-oversea-cli');
	const recording = parseRecord(LIST_ITEM);
	const a = await client.getArtifacts(NOTE_ID as RecordingId);
	const vault = makeFakeVault();
	if (existing !== undefined) {
		vault.files.set('viaim/2026-11-03 Weekly planning.md', existing);
	}
	const writer = new NoteWriter(vault, {
		profile: VIAIM_PROFILE,
		outputFolder: 'viaim',
		onDuplicate: 'overwrite',
		fallbackTimezone: 'UTC',
	});
	const outcome = await writer.writeNote(
		recording,
		a.transcript,
		a.summary,
		a.chapters,
		{
			includeTranscript: true,
			includeSummary: true,
			additionalSummaries: a.additionalSummaries,
		},
	);
	if (existing !== undefined) {
		expect(vault.files.get('viaim/2026-11-03 Weekly planning.md')).toBe(
			existing,
		);
		expect(outcome.path).toBe('viaim/2026-11-03 Weekly planning 2.md');
	}
	return defined(vault.files.get(outcome.path));
}

describe('viaim note output', () => {
	it('matches the stored format', async () => {
		expect(await renderNote()).toMatchSnapshot();
	});

	it('never overwrites a note of the same name that it did not write', async () => {
		const note = await renderNote('# My own planning notes\n');
		expect(note).toContain('viaim-id:');
	});

	it('carries the viaim id, change marker and link', async () => {
		const note = await renderNote();
		expect(note).toContain(`viaim-id: "${NOTE_ID}"`);
		expect(note).toContain('https://web.viaim.ai/cloud/workspace');
		expect(note).toContain('## Summary\n\n### Overview of the call');
		expect(note).toContain(
			'## Mind map\n\n- Weekly planning\n\t- Opening\n\t\t- Agenda shared',
		);
		expect(note).toContain('- [ ] Send the agenda\n- [x] Book the room');
		expect(note).toContain('## Highlights\n\n### The plan holds');
		expect(note).toContain('### Opening\n\n- Hello');
		expect(note).toContain('Speaker 2');
		expect(DETAIL.url).toMatch(/^https:/);
		expect(note).not.toMatch(/plaud/i);
	});

	it('puts the audio section above the transcript divider', () => {
		const body = insertAudioSection(
			'## Summary\n\ntext\n\n---\n\n#### Transcript',
			'a/x.m4a',
		);
		expect(body).toBe(
			'## Summary\n\ntext\n\n<!-- viaim:audio:start -->\n## Audio\n\n![[a/x.m4a]]\n<!-- viaim:audio:end -->\n\n---\n\n#### Transcript',
		);
		// Re-import replaces the section instead of adding a second one.
		const again = insertAudioSection(body, 'a/y.m4a');
		expect(again.match(/## Audio/g)).toHaveLength(1);
		expect(again).toContain('![[a/y.m4a]]');
	});

	it('leaves a section the user or viaim called Audio alone', () => {
		const body = '## Audio\n\nmy notes\n\n---\n\nT';
		const out = insertAudioSection(body, 'a/x.m4a');
		expect(out).toContain('## Audio\n\nmy notes');
		expect(out.match(/## Audio/g)).toHaveLength(2);
	});
});
