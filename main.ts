import { Notice, Plugin } from 'obsidian';
import {
	classifyError,
	INITIAL_AUTO_SYNC_STATE,
	nextAutoSyncState,
	runAutoSyncTick,
	tickOutcomeForCategory,
	type AutoSyncState,
	type RecordingId,
	type Recording,
} from 'obsidian-recording-importer-core';
import { defaultCliPath, nodeCliRunner } from './cli-runner';
import {
	ViaimAuthError,
	ViaimClient,
	VIAIM_ERROR_POLICY,
} from './viaim-client';
import { ImportModal } from './import-modal';
import { ImportService, isEmptyChoice, isUnprocessed } from './import-service';
import { RecordingRenamer } from './rename';
import { ViaimSettingTab } from './settings-tab';
import {
	normalizeSettings,
	resolveRibbonIcon,
	type ViaimImporterSettings,
} from './settings';

/** Most recordings one automatic sync imports (one or more CLI runs each). */
const SYNC_MAX_IMPORTS = 25;
/**
 * A recording a read found still processing is left out of automatic sync
 * for this long, so it cannot hold a sync's places while older ones are ready.
 */
const NOT_READY_WAIT_MS = 2 * 60 * 60_000;

export default class ViaimImporterPlugin extends Plugin {
	settings: ViaimImporterSettings = normalizeSettings(undefined);
	client!: ViaimClient;
	imports!: ImportService;
	renamer!: RecordingRenamer;
	/** The open import window; at most one at a time. */
	private importModal: ImportModal | null = null;
	/** The installer's CLI location on this device, worked out once. */
	private defaultPath: string | null = null;
	private pendingSignIn: Promise<boolean> | null = null;
	private ribbonEl: HTMLElement | null = null;
	private ribbonIconId: string | null = null;
	private syncTimer: number | null = null;
	private syncState: AutoSyncState = INITIAL_AUTO_SYNC_STATE;
	private unloaded = false;

	async onload(): Promise<void> {
		this.settings = normalizeSettings(await this.loadData());
		this.defaultPath = await defaultCliPath();
		this.client = new ViaimClient(
			nodeCliRunner(() => Promise.resolve(this.cliPath())),
			() => this.cliPath(),
		);
		this.renamer = new RecordingRenamer(this.app);
		this.imports = new ImportService(
			this.app,
			this.client,
			() => this.settings,
			() => this.saveSettings(),
			this.renamer,
		);
		this.addSettingTab(new ViaimSettingTab(this.app, this));
		this.updateRibbonIcon();
		this.addCommand({
			id: 'import-recordings',
			name: 'Import recordings',
			callback: () => {
				this.openImport();
			},
		});
		this.addCommand({
			id: 'sync-now',
			name: 'Sync new and changed recordings now',
			callback: () => {
				void this.syncNow(true);
			},
		});
		this.addCommand({
			id: 'rename-recording',
			name: 'Rename recording',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (this.renamer.busy || !this.renamer.isViaimNote(file)) {
					return false;
				}
				if (!checking) {
					this.renamer.prompt(
						file,
						this.settings.forbiddenCharReplacement,
					);
				}
				return true;
			},
		});
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (this.renamer.busy || !this.renamer.isViaimNote(file))
					return;
				menu.addItem((item) =>
					item
						.setTitle('Rename imported recording')
						.setIcon('pencil')
						.onClick(() =>
							this.renamer.prompt(
								file,
								this.settings.forbiddenCharReplacement,
							),
						),
				);
			}),
		);
		// A note renamed in Obsidian takes its -assets folder along.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				if (this.renamer.busy || !this.renamer.isViaimNote(file))
					return;
				void this.renamer.followUserRename(oldPath, file.path);
			}),
		);
		this.app.workspace.onLayoutReady(() => {
			this.reconcileAutoSync();
		});
	}

	onunload(): void {
		this.unloaded = true;
		// Closing stops a running import at the next recording.
		this.importModal?.close();
		this.stopAutoSync();
		this.renamer.dispose();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** Add, replace or remove the ribbon button to match the settings. */
	updateRibbonIcon(): void {
		const wanted = this.settings.showRibbonIcon
			? resolveRibbonIcon(this.settings.ribbonIcon)
			: null;
		if (wanted === this.ribbonIconId) return;
		this.ribbonEl?.remove();
		this.ribbonEl = null;
		this.ribbonIconId = wanted;
		if (wanted !== null) {
			this.ribbonEl = this.addRibbonIcon(
				wanted,
				'viaim importer: import recordings',
				() => {
					this.openImport();
				},
			);
		}
	}

	// ----- Automatic sync ----------------------------------------------------

	/** Start, restart or stop the sync timer to match the settings. */
	reconcileAutoSync(): void {
		this.stopAutoSync();
		// A pause for a signed-out CLI stays until signIn succeeds.
		if (this.unloaded || !this.settings.autoSyncEnabled) return;
		this.syncTimer = window.setInterval(() => {
			void this.syncNow(false);
		}, this.settings.autoSyncIntervalMinutes * 60_000);
	}

	private stopAutoSync(): void {
		if (this.syncTimer !== null) window.clearInterval(this.syncTimer);
		this.syncTimer = null;
	}

	/**
	 * Import new and changed recordings without asking. `byUser` reports the
	 * result in a notice; a background run speaks only when it imported
	 * something or the CLI sign-in stopped working.
	 */
	private async syncNow(byUser: boolean): Promise<void> {
		if (this.unloaded) return;
		const say = (message: string): void => {
			if (byUser) new Notice(`viaim importer: ${message}`);
		};
		if (!byUser && this.syncState.paused) return;
		const s = this.settings;
		const choice = {
			summary: s.includeSummary,
			transcript: s.includeTranscript,
			audio: s.includeAudio,
		};
		if (isEmptyChoice(choice)) {
			say('nothing to sync: turn on something under What to import.');
			return;
		}
		// One import or sync at a time; a busy run means try again next tick.
		if (!this.imports.tryLock()) {
			say('an import is running. Try again when it finishes.');
			return;
		}
		try {
			// Obsidian is still reading the notes: an index now would miss
			// existing ones and import duplicates. The next tick tries again.
			const index = this.imports.index();
			if (index === null) {
				say(
					'Obsidian is still loading the vault. Try again in a moment.',
				);
				return;
			}
			const failures: string[] = [];
			const result = await runAutoSyncTick({
				// viaim lists by date, not by last change, so one tick reads the
				// whole list as a single page; nothing is missed below a page break.
				listPage: async (skip) => {
					if (skip > 0) return [];
					const all = await this.client.listAll();
					if (this.unloaded) return [];
					// Recordings still processing wait for a later tick. The list
					// cannot tell; a recent read that found no text can. Audio-only
					// sync needs no text, so it does not wait.
					const wantsText = choice.summary || choice.transcript;
					return all.map((r): Recording =>
						isUnprocessed(r) ||
						(wantsText &&
							this.client.recentlyNotReady(
								r.id,
								NOT_READY_WAIT_MS,
							))
							? {
									...r,
									waitPull: true,
									transcriptAvailable: false,
									summaryAvailable: false,
								}
							: r,
					);
				},
				buildIndex: () => index,
				importCandidates: async (newRecs, changedRecs) => {
					const count = async (
						recordings: readonly Recording[],
						policy: 'skip' | 'overwrite',
					): Promise<number> => {
						if (recordings.length === 0 || this.unloaded) return 0;
						const outcome = await this.imports.run({
							recordings,
							choice,
							onDuplicate: policy,
							index: () => this.imports.index(),
							cancelled: () => this.unloaded,
						});
						if (outcome.stop === 'auth-failed') {
							throw new ViaimAuthError(
								'The viaim CLI is signed out. Sign in again from the plugin settings.',
							);
						}
						for (const r of outcome.results) {
							if (r.kind === 'failed') {
								failures.push(
									`${r.recording.title}: ${r.reason}`,
								);
							}
						}
						return outcome.results.filter(
							(r) =>
								(r.kind === 'written' &&
									r.writeOutcome.status !== 'skipped') ||
								r.kind === 'placeholder-written',
						).length;
					};
					// viaim's change time also moves when a recording is only
					// viewed; update just the ones whose content changed.
					const check = await this.imports.checkForChanges(
						changedRecs,
						choice,
						index,
						() => this.unloaded,
					);
					for (const f of check.failures) {
						failures.push(`${f.recording.title}: ${f.reason}`);
					}
					return {
						imported: await count(newRecs, 'skip'),
						updated: await count(
							changedRecs.filter((r) => check.changed.has(r.id)),
							'overwrite',
						),
					};
				},
				pageSize: Number.MAX_SAFE_INTEGER,
				maxImportsPerTick: SYNC_MAX_IMPORTS,
				maxPagesPerTick: 1,
				// Ignored recordings, and notes you moved out of the output
				// folder, are left alone.
				ignoredIds: new Set([
					...s.ignoredRecordingIds,
					...[...this.imports.movedElsewhere()].map(
						(id) => id as RecordingId,
					),
				]),
				log: (message, payload) =>
					this.imports.debugLogger.log({
						kind: 'note',
						message,
						payload,
					}),
			});
			const done = result.imported + result.updated;
			// Every attempt failed: count it as a failed run, not a quiet success.
			this.syncState = nextAutoSyncState(
				this.syncState,
				failures.length > 0 && done === 0 ? 'transient' : 'ok',
			);
			if (failures.length > 0) {
				console.error('viaim importer: sync failures', failures);
				new Notice(
					`viaim importer: sync imported ${result.imported} new and updated ${result.updated}; ${failures.length} failed. First: ${failures[0] ?? ''}`,
				);
			} else if (byUser || done > 0) {
				new Notice(
					`viaim importer: sync imported ${result.imported} new and updated ${result.updated}.`,
				);
			}
		} catch (err) {
			console.error('viaim importer: sync failed', err);
			const classification = classifyError(err, VIAIM_ERROR_POLICY);
			this.syncState = nextAutoSyncState(
				this.syncState,
				tickOutcomeForCategory(classification.category),
			);
			if (byUser || this.syncState.paused) {
				new Notice(
					`viaim importer: sync stopped. ${classification.message}`,
				);
			}
		} finally {
			this.imports.unlock();
		}
	}

	/** The CLI location to run: the setting, else the installer's default. */
	cliPath(): string {
		return (
			this.settings.cliPath.trim() ||
			this.defaultPath ||
			'viaim-oversea-cli'
		);
	}

	/** The installer's default location, shown as the setting's placeholder. */
	defaultCliPath(): string {
		return this.defaultPath ?? 'viaim-oversea-cli';
	}

	/** Run viaim's browser sign-in through the CLI. Returns true when signed in. */
	signIn(): Promise<boolean> {
		// One sign-in at a time: a second would replace the first one's
		// pending authorization and make the open browser page fail.
		if (this.pendingSignIn === null) {
			this.pendingSignIn = this.runSignIn().finally(() => {
				this.pendingSignIn = null;
			});
		} else {
			new Notice(
				'viaim importer: a sign-in is already waiting in your browser.',
			);
		}
		return this.pendingSignIn;
	}

	/**
	 * Check that the CLI runs and is signed in. Returns its version. A working
	 * check also ends a sync pause, for a sign-in done in a terminal.
	 */
	async checkConnection(): Promise<string> {
		const version = await this.client.testConnection();
		this.syncState = INITIAL_AUTO_SYNC_STATE;
		return version;
	}

	private async runSignIn(): Promise<boolean> {
		new Notice(
			'viaim importer: finish signing in on the viaim page in your browser.',
		);
		try {
			await this.client.signIn();
		} catch (err) {
			console.error('viaim importer: sign-in failed', err);
			new Notice(
				`viaim importer: ${classifyError(err, VIAIM_ERROR_POLICY).message}`,
			);
			return false;
		}
		// A pause for a signed-out CLI ends with a working sign-in.
		this.syncState = INITIAL_AUTO_SYNC_STATE;
		new Notice('viaim importer: signed in. You are connected.');
		return true;
	}

	private openImport(): void {
		if (this.importModal !== null) return;
		const modal = new ImportModal(this.app, {
			client: this.client,
			imports: this.imports,
			settings: () => this.settings,
			saveSettings: () => this.saveSettings(),
			onClosed: () => {
				if (this.importModal === modal) this.importModal = null;
			},
		});
		this.importModal = modal;
		modal.open();
	}
}
