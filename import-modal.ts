// The import window: lists viaim recordings with their state in the vault,
// lets the user choose what to import and which recordings, runs the import,
// and shows the results with a reason for every failure.

import {
	App,
	ButtonComponent,
	Modal,
	Notice,
	Setting,
	setIcon,
} from 'obsidian';
import {
	classifyError,
	formatDate,
	formatDuration,
	formatImportNotice,
	isUpdateAvailable,
	type runImport,
	tallyImportResults,
	type DuplicatePromptDecision,
	type ImportedIndex,
	type ImportResult,
	type Recording,
	type RecordingId,
} from 'obsidian-recording-importer-core';
import { VIAIM_ERROR_POLICY, type ViaimClient } from './viaim-client';
import { VIAIM_PROFILE } from './viaim-profile';
import {
	isUnprocessed,
	type ImportChoice,
	type ImportService,
} from './import-service';
import type { ViaimImporterSettings } from './settings';

type RowState = 'new' | 'imported' | 'update' | 'not-ready';

/** Most recordings the window checks for real changes each time it opens. */
const MAX_CHECKS_PER_OPEN = 20;

/** What the shared runner reports for one run. */
type ImportRunOutcome = Awaited<ReturnType<typeof runImport>>;

const STATE_LABEL: Record<RowState, string> = {
	new: 'New',
	imported: 'Imported',
	update: 'Update available',
	'not-ready': 'Not processed yet',
};

type ViewKey =
	| 'hideProcessedRecordings'
	| 'hideUpdatesRecordings'
	| 'hideIgnoredRecordings';

/**
 * How the vault's copy of `recording` compares to what viaim lists. Matched by
 * id only, the same key the writer uses: the index's date-and-duration
 * fallback could pair two different recordings of the same length.
 */
export function rowState(
	recording: Recording,
	index: ImportedIndex,
	movedElsewhere: ReadonlySet<string> = new Set(),
): RowState {
	const found = index.byId.get(
		index.canonicalId(recording.id) as RecordingId,
	);
	if (found === undefined) {
		// A note you moved out of the output folder: imported, left where it is.
		if (movedElsewhere.has(index.canonicalId(recording.id))) {
			return 'imported';
		}
		return isUnprocessed(recording) ? 'not-ready' : 'new';
	}
	return isUpdateAvailable(recording.versionMs, found.versionMs)
		? 'update'
		: 'imported';
}

/** Why a run ended early, in words, or null when it ran to the end. */
export function stopReason(stop: ImportRunOutcome['stop']): string | null {
	switch (stop) {
		case 'auth-failed':
			return 'Stopped: the viaim CLI is signed out. Sign in from the plugin settings, then import again.';
		case 'cancelled':
			return 'Stopped: you chose Stop import.';
		case 'aborted':
			return 'Stopped: the window was closed.';
		default:
			return null;
	}
}

/** Plain-text details of a run, for the Copy details button. */
export function formatRunDetails(
	outcome: ImportRunOutcome,
	total: number,
): string {
	const lines = [
		`${VIAIM_PROFILE.pluginName} import`,
		`Processed ${outcome.processed} of ${total}; ended: ${outcome.stop}`,
	];
	for (const r of outcome.results) {
		if (r.kind === 'failed') {
			lines.push(
				`FAILED ${r.recording.title} (${r.recording.id}) [${r.classification.category}]: ${r.reason}`,
			);
		} else if (r.kind === 'placeholder-written') {
			lines.push(`PLACEHOLDER ${r.recording.title}: ${r.reason}`);
		} else if (r.kind === 'skipped-no-content') {
			lines.push(`NO CONTENT ${r.recording.title}`);
		} else {
			lines.push(
				`${r.writeOutcome.status.toUpperCase()} ${r.recording.title} -> ${r.writeOutcome.path}`,
			);
		}
	}
	return lines.join('\n');
}

export interface ImportModalDeps {
	readonly client: ViaimClient;
	readonly imports: ImportService;
	readonly settings: () => ViaimImporterSettings;
	/** Persists the filter toggles and the ignore list. */
	readonly saveSettings: () => Promise<void>;
	/** Called once the window is closed and no import is still running. */
	readonly onClosed: () => void;
}

export class ImportModal extends Modal {
	private recordings: readonly Recording[] = [];
	private readonly checked = new Set<string>();
	private index: ImportedIndex | null = null;
	private moved: ReadonlySet<string> = new Set();
	/** Rows checked by the window itself, not by the user. */
	private readonly autoSelected = new Set<string>();
	/** Recordings checked this session whose content had not changed. */
	private readonly unchanged = new Set<string>();
	/** True while comparing content of recordings viaim reports as changed. */
	private checking = false;
	private running = false;
	private closed = false;
	private listEl: HTMLElement | null = null;
	private countEl: HTMLElement | null = null;
	private importButton: ButtonComponent | null = null;
	/** The open "note already exists" question, if any. */
	private prompt: DuplicateModal | null = null;
	private countdown: number | null = null;
	private choice: ImportChoice;

	constructor(
		app: App,
		private readonly deps: ImportModalDeps,
	) {
		super(app);
		const s = deps.settings();
		this.choice = {
			summary: s.includeSummary,
			transcript: s.includeTranscript,
			audio: s.includeAudio,
		};
	}

	private get settings(): ViaimImporterSettings {
		return this.deps.settings();
	}

	onOpen(): void {
		this.setTitle('Import recordings');
		this.modalEl.addClass('viaim-importer-modal');
		this.contentEl.createEl('p', { text: 'Loading recordings…' });
		void this.load();
	}

	onClose(): void {
		this.closed = true;
		this.stopCountdown();
		if (!this.running) this.deps.imports.discardPrefetched();
		// An open question must not outlive the window and approve a write.
		this.prompt?.decide('cancel');
		this.contentEl.empty();
		// A running import stops at the next recording and reports when done.
		if (!this.running) this.deps.onClosed();
	}

	private async load(): Promise<void> {
		try {
			const all = await this.deps.client.listAll();
			if (this.closed) return;
			this.recordings = all;
			this.rebuildIndex();
			this.selectNewAndUpdated();
			this.render();
			await this.checkUpdates();
		} catch (err) {
			if (this.closed) return;
			console.error('viaim importer: could not list recordings', err);
			this.contentEl.empty();
			const { message } = classifyError(err, VIAIM_ERROR_POLICY);
			this.contentEl.createEl('p', {
				cls: 'viaim-importer-error',
				text: message,
			});
		}
	}

	private rebuildIndex(): void {
		// Null while Obsidian is still reading the vault; rows then show as New.
		this.index = this.deps.imports.index();
		this.moved = this.deps.imports.movedElsewhere();
	}

	private stateOf(recording: Recording): RowState {
		if (this.index === null) return 'new';
		const state = rowState(recording, this.index, this.moved);
		// viaim reported a newer change time, but the content is the same.
		return state === 'update' && this.unchanged.has(recording.id)
			? 'imported'
			: state;
	}

	private isIgnored(recording: Recording): boolean {
		return this.settings.ignoredRecordingIds.includes(recording.id);
	}

	private canCheck(recording: Recording): boolean {
		return (
			this.stateOf(recording) !== 'not-ready' ||
			this.settings.writePlaceholderForUnprocessed
		);
	}

	/**
	 * viaim's change time moves when a recording is only viewed, so read the
	 * content of each recording marked Update available and keep the badge
	 * only where the content really changed. Skipped when another import or a
	 * sync holds the lock; those rows then keep the badge.
	 */
	private async checkUpdates(): Promise<void> {
		const index = this.index;
		if (index === null) return;
		// Checking reads each recording through the CLI, a second or more
		// apiece. Check the newest few and leave the rest marked, still
		// importable, so opening the window stays quick.
		const suspects = this.recordings
			.filter((r) => this.stateOf(r) === 'update')
			.slice(0, MAX_CHECKS_PER_OPEN);
		if (suspects.length === 0) return;
		if (!this.deps.imports.tryLock()) return;
		this.checking = true;
		// The check reads content for the current choice; keep it fixed meanwhile.
		this.setChoiceEnabled(false);
		this.updateImportButton();
		try {
			const check = await this.deps.imports.checkForChanges(
				suspects,
				this.choice,
				index,
				() => this.closed,
				(done, total) => {
					this.countEl?.setText(
						`Checking ${total} recordings viaim marks as changed (${done} of ${total})…`,
					);
				},
			);
			const failed = new Set(check.failures.map((f) => f.recording.id));
			for (const r of suspects) {
				// A recording that could not be checked keeps its badge.
				if (!check.changed.has(r.id) && !failed.has(r.id)) {
					this.unchanged.add(r.id);
					// Only an automatic selection is undone; a pick by hand stays.
					if (this.autoSelected.has(r.id)) this.checked.delete(r.id);
				}
			}
			if (check.failures.length > 0) {
				new Notice(
					`viaim importer: ${check.failures.length} recordings could not be checked for changes and stay marked as updated. First: ${check.failures[0]?.reason ?? ''}`,
				);
			}
		} catch (err) {
			// Rows keep their badge; the import still verifies nothing is lost.
			console.error('viaim importer: could not check for changes', err);
			new Notice(
				'viaim importer: could not check which recordings really changed, so some marked as updated may be unchanged.',
			);
		} finally {
			this.checking = false;
			this.deps.imports.unlock();
		}
		if (this.closed) return;
		this.setChoiceEnabled(true);
		this.renderList();
	}

	private setChoiceEnabled(enabled: boolean): void {
		this.contentEl
			.querySelectorAll<HTMLInputElement>('.viaim-importer-choice input')
			.forEach((box) => {
				box.disabled = !enabled;
			});
	}

	/** Uncheck rows that can no longer be imported, after the index changed. */
	private dropIneligible(): void {
		for (const r of this.recordings) {
			if (!this.canCheck(r)) this.checked.delete(r.id);
		}
	}

	private selectNewAndUpdated(): void {
		this.checked.clear();
		this.autoSelected.clear();
		for (const r of this.visible()) {
			// An ignored recording is only imported when picked by hand.
			if (this.isIgnored(r)) continue;
			const state = this.stateOf(r);
			if (state === 'new' || state === 'update') {
				this.checked.add(r.id);
				this.autoSelected.add(r.id);
			}
		}
	}

	/** The rows the filters let through. */
	private visible(): Recording[] {
		const s = this.settings;
		return this.recordings.filter((r) => {
			if (s.hideIgnoredRecordings && this.isIgnored(r)) return false;
			const state = this.stateOf(r);
			if (state === 'imported' && s.hideProcessedRecordings) return false;
			if (state === 'update' && s.hideUpdatesRecordings) return false;
			return true;
		});
	}

	private saveView(): void {
		this.deps.saveSettings().catch((err: unknown) => {
			console.error('viaim importer: could not save the filters', err);
			new Notice(
				'viaim importer: could not save the filters or ignore list; they reset when Obsidian restarts.',
			);
		});
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		if (this.recordings.length === 0) {
			contentEl.createEl('p', { text: 'No recordings found.' });
			return;
		}
		this.renderChoice(contentEl);
		this.renderFilters(contentEl);
		new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText('Select new and updated').onClick(() => {
					this.selectNewAndUpdated();
					this.renderList();
				}),
			)
			.addButton((b) =>
				b.setButtonText('Select all').onClick(() => {
					for (const r of this.visible()) {
						if (this.canCheck(r)) this.checked.add(r.id);
					}
					// Picked on purpose now: the change check leaves them checked.
					this.autoSelected.clear();
					this.renderList();
				}),
			)
			.addButton((b) =>
				b.setButtonText('Select none').onClick(() => {
					this.checked.clear();
					this.renderList();
				}),
			);
		this.countEl = contentEl.createDiv({ cls: 'viaim-importer-count' });
		this.listEl = contentEl.createDiv({ cls: 'viaim-importer-list' });
		this.renderList();
		new Setting(contentEl).addButton((b) => {
			this.importButton = b;
			b.setCta().onClick(() => {
				void this.importChecked();
			});
			this.updateImportButton();
		});
	}

	private renderChoice(parent: HTMLElement): void {
		const row = parent.createDiv({ cls: 'viaim-importer-choice' });
		row.createSpan({ text: 'Import:' });
		const toggle = (label: string, key: keyof ImportChoice): void => {
			const item = row.createEl('label');
			const box = item.createEl('input', { type: 'checkbox' });
			box.checked = this.choice[key];
			box.addEventListener('change', () => {
				this.choice = { ...this.choice, [key]: box.checked };
				this.updateImportButton();
			});
			item.createSpan({ text: label });
		};
		toggle('Summary, mind map, to-dos', 'summary');
		toggle('Transcript', 'transcript');
		toggle('Audio', 'audio');
	}

	private renderFilters(parent: HTMLElement): void {
		const row = parent.createDiv({ cls: 'viaim-importer-filters' });
		row.createSpan({ text: 'Hide:' });
		const filter = (label: string, key: ViewKey): void => {
			const item = row.createEl('label');
			const box = item.createEl('input', { type: 'checkbox' });
			box.checked = this.settings[key];
			box.addEventListener('change', () => {
				this.settings[key] = box.checked;
				this.saveView();
				this.renderList();
			});
			item.createSpan({ text: label });
		};
		filter('Imported', 'hideProcessedRecordings');
		filter('Updates', 'hideUpdatesRecordings');
		filter('Ignored', 'hideIgnoredRecordings');
	}

	private renderList(): void {
		const list = this.listEl;
		if (list === null) return;
		list.empty();
		const visible = this.visible();
		const hidden = this.recordings.length - visible.length;
		this.countEl?.setText(
			hidden > 0
				? `${visible.length} shown, ${hidden} hidden by the filters above.`
				: `${visible.length} recordings.`,
		);
		if (visible.length === 0) {
			list.createEl('p', {
				cls: 'viaim-importer-empty',
				text: 'Nothing to show. Everything is imported, or the filters above hide it.',
			});
		}
		for (const recording of visible) {
			this.renderRow(list, recording);
		}
		this.updateImportButton();
	}

	private renderRow(list: HTMLElement, recording: Recording): void {
		const state = this.stateOf(recording);
		const ignored = this.isIgnored(recording);
		const row = list.createDiv({ cls: 'viaim-importer-row' });
		if (ignored) row.addClass('is-ignored');
		const label = row.createEl('label', { cls: 'viaim-importer-row-main' });
		const box = label.createEl('input', { type: 'checkbox' });
		box.checked = this.checked.has(recording.id);
		box.disabled = this.running || !this.canCheck(recording);
		box.addEventListener('change', () => {
			if (box.checked) this.checked.add(recording.id);
			else this.checked.delete(recording.id);
			this.autoSelected.delete(recording.id);
			this.updateImportButton();
		});
		const text = label.createDiv({ cls: 'viaim-importer-row-text' });
		text.createDiv({
			cls: 'viaim-importer-row-title',
			text: recording.title,
		});
		text.createDiv({
			cls: 'viaim-importer-row-meta',
			text: `${formatDate(recording.createdAt)} · ${formatDuration(recording.durationSeconds)}`,
		});
		row.createSpan({
			cls: `viaim-importer-badge viaim-importer-badge-${state}`,
			text: ignored ? 'Ignored' : STATE_LABEL[state],
		});
		const ignore = row.createEl('button', {
			cls: 'clickable-icon viaim-importer-ignore',
			attr: {
				type: 'button',
				'aria-label': ignored
					? 'Stop ignoring this recording'
					: 'Ignore this recording (automatic sync skips it too)',
			},
		});
		setIcon(ignore, ignored ? 'eye' : 'eye-off');
		ignore.disabled = this.running;
		ignore.addEventListener('click', () => {
			const ids = this.settings.ignoredRecordingIds;
			this.settings.ignoredRecordingIds = ignored
				? ids.filter((id) => id !== recording.id)
				: [...ids, recording.id];
			if (!ignored) this.checked.delete(recording.id);
			this.saveView();
			this.renderList();
		});
	}

	private updateImportButton(): void {
		const button = this.importButton;
		if (button === null || this.running) return;
		if (this.checking) {
			button.setButtonText('Checking for changes…');
			button.setDisabled(true);
			return;
		}
		const visible = new Set<string>(this.visible().map((r) => r.id));
		const n = [...this.checked].filter((id) => visible.has(id)).length;
		const nothing =
			!this.choice.summary &&
			!this.choice.transcript &&
			!this.choice.audio;
		button.setButtonText(
			n === 1 ? 'Import 1 recording' : `Import ${n} recordings`,
		);
		button.setDisabled(n === 0 || nothing);
	}

	private askDuplicate(title: string): Promise<DuplicatePromptDecision> {
		return new Promise((resolve) => {
			const prompt = new DuplicateModal(this.app, title, (d) => {
				if (this.prompt === prompt) this.prompt = null;
				resolve(d);
			});
			this.prompt = prompt;
			prompt.open();
		});
	}

	private async importChecked(): Promise<void> {
		if (this.running || this.checking) return;
		const selected = this.visible().filter((r) => this.checked.has(r.id));
		if (selected.length === 0) return;
		if (this.index === null) {
			new Notice(
				'viaim importer: Obsidian is still loading the vault. Try again in a moment.',
			);
			this.rebuildIndex();
			this.dropIneligible();
			this.renderList();
			return;
		}
		if (!this.deps.imports.tryLock()) {
			new Notice(
				'viaim importer: a sync is running. Try again when it finishes.',
			);
			return;
		}
		this.running = true;
		this.importButton?.setDisabled(true);
		this.renderList();
		let outcome: ImportRunOutcome | null = null;
		let failure: unknown = null;
		try {
			const policy = this.settings.duplicatePolicy;
			outcome = await this.deps.imports.run({
				recordings: selected,
				choice: this.choice,
				onDuplicate: policy,
				prompt:
					policy === 'prompt'
						? (ctx) =>
								this.closed
									? Promise.resolve<DuplicatePromptDecision>(
											'cancel',
										)
									: this.askDuplicate(ctx.recordingTitle)
						: undefined,
				index: () => this.index,
				observer: {
					onRecordingStart: (i, total) => {
						this.importButton?.setButtonText(
							`Importing ${i} of ${total}…`,
						);
					},
					onRecordingWritten: () => {
						this.rebuildIndex();
					},
					shouldAbort: () => this.closed,
				},
				cancelled: () => this.closed,
			});
		} catch (err) {
			failure = err;
			console.error('viaim importer: import failed', err);
		} finally {
			this.running = false;
			this.deps.imports.unlock();
		}
		if (this.closed) {
			if (outcome !== null) {
				new Notice(
					formatImportNotice(
						VIAIM_PROFILE,
						tallyImportResults(outcome.results),
					),
				);
			}
			this.deps.onClosed();
			return;
		}
		this.rebuildIndex();
		this.checked.clear();
		if (outcome === null) {
			const { message } = classifyError(failure, VIAIM_ERROR_POLICY);
			new Notice(`viaim importer: ${message}`);
			this.render();
			return;
		}
		this.renderResults(outcome, selected.length);
	}

	private renderResults(outcome: ImportRunOutcome, total: number): void {
		const tally = tallyImportResults(outcome.results);
		new Notice(formatImportNotice(VIAIM_PROFILE, tally));
		const { contentEl } = this;
		contentEl.empty();
		const parts = [
			`${tally.created} new`,
			`${tally.overwritten} updated`,
			`${tally.skipped} skipped`,
		];
		if (tally.placeholdersWritten > 0) {
			parts.push(`${tally.placeholdersWritten} placeholders`);
		}
		if (tally.failed > 0) parts.push(`${tally.failed} failed`);
		contentEl.createEl('p', {
			cls: 'viaim-importer-results-summary',
			text: `${parts.join(', ')}.`,
		});
		const stop = stopReason(outcome.stop);
		if (stop !== null) {
			contentEl.createEl('p', {
				cls: 'viaim-importer-error',
				text: `${stop} ${outcome.processed} of ${total} were processed.`,
			});
		}
		const failures = outcome.results.filter(
			(r): r is Extract<ImportResult, { kind: 'failed' }> =>
				r.kind === 'failed',
		);
		if (failures.length > 0) {
			contentEl.createEl('h4', { text: 'Failed' });
			const list = contentEl.createEl('ul', {
				cls: 'viaim-importer-failures',
			});
			for (const f of failures) {
				const li = list.createEl('li');
				li.createEl('strong', { text: f.recording.title });
				li.createSpan({ text: `: ${f.reason}` });
			}
		}
		const placeholders = outcome.results.filter(
			(r) => r.kind === 'placeholder-written',
		);
		if (placeholders.length > 0) {
			contentEl.createEl('h4', { text: 'Placeholders written' });
			const list = contentEl.createEl('ul');
			for (const p of placeholders) {
				list.createEl('li', {
					text: `${p.recording.title}: not processed by viaim yet`,
				});
			}
		}
		const buttons = new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText('Copy details').onClick(() => {
					navigator.clipboard
						.writeText(formatRunDetails(outcome, total))
						.then(
							() => new Notice('viaim importer: details copied.'),
						)
						.catch((err: unknown) => {
							console.error(
								'viaim importer: could not copy',
								err,
							);
							new Notice(
								'viaim importer: could not copy the details.',
							);
						});
				}),
			)
			.addButton((b) =>
				b.setButtonText('Back to the list').onClick(() => {
					this.stopCountdown();
					this.selectNewAndUpdated();
					this.render();
				}),
			)
			.addButton((b) =>
				b
					.setButtonText('Close')
					.setCta()
					.onClick(() => {
						this.close();
					}),
			);
		if (
			failures.length === 0 &&
			stop === null &&
			this.settings.autoCloseSummary
		) {
			this.startCountdown(buttons, this.settings.autoCloseSummarySeconds);
		}
	}

	private startCountdown(row: Setting, seconds: number): void {
		let left = seconds;
		const tick = (): void => {
			row.setDesc(`Closing in ${left} s.`);
			if (left <= 0) {
				this.stopCountdown();
				this.close();
				return;
			}
			left--;
		};
		tick();
		this.countdown = window.setInterval(tick, 1000);
	}

	private stopCountdown(): void {
		if (this.countdown !== null) window.clearInterval(this.countdown);
		this.countdown = null;
	}
}

class DuplicateModal extends Modal {
	private decided = false;

	constructor(
		app: App,
		private readonly title: string,
		private readonly resolve: (d: DuplicatePromptDecision) => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle('Note already exists');
		this.contentEl.createEl('p', {
			text: `A note for "${this.title}" already exists. Update it?`,
		});
		new Setting(this.contentEl)
			.addButton((b) =>
				b
					.setButtonText('Update')
					.setCta()
					.onClick(() => this.decide('overwrite')),
			)
			.addButton((b) =>
				b.setButtonText('Skip').onClick(() => this.decide('skip')),
			)
			.addButton((b) =>
				b
					.setButtonText('Stop import')
					.onClick(() => this.decide('cancel')),
			);
	}

	onClose(): void {
		this.contentEl.empty();
		// Closing with Escape skips this note rather than stopping the batch.
		if (!this.decided) this.resolve('skip');
	}

	decide(d: DuplicatePromptDecision): void {
		if (this.decided) return;
		this.decided = true;
		this.resolve(d);
		this.close();
	}
}
