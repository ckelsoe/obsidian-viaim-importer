// Reads viaim recordings through viaim's own command line tool,
// `viaim-oversea-cli`, which the user installs and signs in to. viaim has no
// public API; the CLI is its supported interface. This client only runs read
// commands (list, detail, summary versions, version, auth status) plus the
// sign-in the user starts. It never edits, shares or deletes a record, and it
// never sees the sign-in token: the CLI keeps that in its own folder.

import type {
	AdditionalSummary,
	Chapter,
	ErrorClassification,
	Recording,
	RecordingArtifacts,
	RecordingId,
	ServiceErrorPolicy,
} from 'obsidian-recording-importer-core';
import {
	formatTodos,
	isRecord,
	mindMapToOutline,
	parseAudioUrl,
	parseRecordPage,
	parseSummaryText,
	parseSummaryVersions,
	parseTranscript,
	parseVersionDetail,
	ViaimParseError,
} from './viaim-parse';

/** What one CLI run produced. */
export interface CliResult {
	readonly stdout: string;
	readonly stderr: string;
	/** Null when the process did not exit normally (killed, timed out). */
	readonly exitCode: number | null;
	/** Set when the program could not be started; `ENOENT` means not found. */
	readonly spawnError?: string;
}

/** Runs the CLI with `args` (never through a shell). */
export type CliRunner = (
	args: readonly string[],
	timeoutMs: number,
) => Promise<CliResult>;

/** The CLI is not installed where the plugin looks, or cannot run here. */
export class ViaimCliMissingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ViaimCliMissingError';
	}
}

/** The CLI is signed out or its sign-in expired. */
export class ViaimAuthError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ViaimAuthError';
	}
}

/** viaim has no transcript or summary for the recording yet. */
export class ViaimNotProcessedError extends Error {
	constructor() {
		super('viaim has not finished processing this recording yet.');
		this.name = 'ViaimNotProcessedError';
	}
}

/** The CLI reported an error. */
export class ViaimApiError extends Error {
	constructor(
		message: string,
		readonly kind: 'rate-limited' | 'server' | 'network' | 'other',
	) {
		super(message);
		this.name = 'ViaimApiError';
	}
}

const SIGN_IN_HINT =
	'Open the plugin settings and click Sign in, or run "viaim-oversea-cli auth web-login" in a terminal.';

/** The CLI's exit code for a missing or expired sign-in. */
const EXIT_AUTH = 3;
/** The CLI's exit code for a server or business error. */
const EXIT_SERVER = 4;
/** viaim's business code for "too many requests". */
const BUSINESS_RATE_LIMITED = 41;

/** Parse the first of stdout and stderr that holds a JSON object. */
function readEnvelope(result: CliResult): Record<string, unknown> | null {
	for (const text of [result.stdout, result.stderr]) {
		const start = text.indexOf('{');
		if (start < 0) continue;
		try {
			const parsed: unknown = JSON.parse(text.slice(start));
			if (isRecord(parsed)) return parsed;
		} catch {
			// Progress text or a partial write; try the other stream.
		}
	}
	return null;
}

/**
 * Check one CLI run and return its `data`. Throws a typed error for a missing
 * program, a sign-in problem, rate limiting, a server error or unreadable output.
 */
export function unwrapResult(result: CliResult, cliPath: string): unknown {
	if (result.spawnError !== undefined) {
		throw new ViaimCliMissingError(
			result.spawnError === 'ENOENT'
				? `The viaim CLI was not found at ${cliPath}. Install it from viaim, or set its location in the plugin settings.`
				: `The viaim CLI could not run (${result.spawnError}).`,
		);
	}
	const envelope = readEnvelope(result);
	const error =
		envelope !== null && isRecord(envelope['error'])
			? envelope['error']
			: null;
	const message =
		error !== null && typeof error['message'] === 'string'
			? error['message']
			: '';
	const code = error !== null ? error['code'] : undefined;
	if (result.exitCode === EXIT_AUTH || code === EXIT_AUTH) {
		throw new ViaimAuthError(
			`The viaim CLI is not signed in. ${SIGN_IN_HINT}`,
		);
	}
	if (error !== null && error['business_code'] === BUSINESS_RATE_LIMITED) {
		throw new ViaimApiError(
			'viaim is limiting requests. Wait a few minutes and try again.',
			'rate-limited',
		);
	}
	if (envelope === null) {
		if (result.exitCode === null) {
			throw new ViaimApiError(
				'The viaim CLI did not answer in time.',
				'server',
			);
		}
		throw new ViaimParseError(
			`The viaim CLI returned output that is not JSON (exit code ${String(result.exitCode)}).`,
		);
	}
	if (envelope['ok'] !== true) {
		throw new ViaimApiError(
			`viaim reported an error${message ? `: ${message}` : ''}`,
			result.exitCode === EXIT_SERVER || code === EXIT_SERVER
				? 'server'
				: 'other',
		);
	}
	// The CLI answers from its local cache when viaim cannot be reached, or
	// when the cache is past its freshness limit. Cached content may be older
	// than a note already in the vault, so it is never imported.
	const meta = envelope['meta'];
	if (
		isRecord(meta) &&
		(meta['offline'] === true || meta['stale'] === true)
	) {
		throw new ViaimApiError(
			'The viaim CLI could not reach viaim and returned saved data instead. Check your connection and try again.',
			'network',
		);
	}
	return envelope['data'];
}

/**
 * viaim answers "Record version and detail do not match; query again later"
 * when a record is read soon after the list refreshed (seen 2026-12-02 on 5
 * of 8 back-to-back reads). It clears within seconds, so it is retried.
 */
function isVersionMismatch(err: unknown): boolean {
	return (
		err instanceof ViaimApiError &&
		/version and detail do not match/i.test(err.message)
	);
}

/** Pause before each retry of a mismatch, in milliseconds. */
const RETRY_DELAYS_MS: readonly number[] = [2000, 5000, 10000];
/** Records per list page; the CLI fetches up to MAX_PAGES pages per run. */
const PAGE_SIZE = 50;
const MAX_PAGES = 20;
const READ_TIMEOUT_MS = 120_000;
/** The browser sign-in waits for the user to finish in viaim's web page. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => {
		window.setTimeout(resolve, ms);
	});

export class ViaimClient {
	/** `update_time` from the latest detail read of each record. */
	private readonly lastVersion = new Map<string, number>();
	/** When a read last found each record with no text yet. */
	private readonly notReady = new Map<string, number>();

	constructor(
		private readonly run: CliRunner,
		/** Shown in error text: where the CLI is expected. */
		private readonly cliPath: () => string,
		private readonly wait: (ms: number) => Promise<void> = sleep,
	) {}

	private async call(
		args: readonly string[],
		timeoutMs = READ_TIMEOUT_MS,
	): Promise<unknown> {
		// English messages, so errors read the same for every user and the
		// mismatch check above can match them.
		const full = ['--lang', 'en', ...args];
		for (let attempt = 0; ; attempt++) {
			try {
				return unwrapResult(
					await this.run(full, timeoutMs),
					this.cliPath(),
				);
			} catch (err) {
				const delay = RETRY_DELAYS_MS[attempt];
				if (delay === undefined || !isVersionMismatch(err)) throw err;
				await this.wait(delay);
			}
		}
	}

	/** The CLI's version text. Throws if it is missing or not the overseas build. */
	async version(): Promise<string> {
		const data = await this.call(['version']);
		if (!isRecord(data) || typeof data['version'] !== 'string') {
			throw new ViaimParseError(
				'The viaim CLI did not report its version.',
			);
		}
		if (data['environment'] !== 'prod') {
			throw new ViaimApiError(
				'This viaim CLI is a test build. Install the release build from viaim.',
				'other',
			);
		}
		return data['version'];
	}

	/** True when the CLI is signed in. */
	async isSignedIn(): Promise<boolean> {
		try {
			const data = await this.call(['auth', 'status']);
			return isRecord(data) && data['logged_in'] === true;
		} catch (err) {
			if (err instanceof ViaimAuthError) return false;
			throw err;
		}
	}

	/** Confirms the CLI runs and is signed in. Throws on failure. */
	async testConnection(): Promise<string> {
		const version = await this.version();
		if (!(await this.isSignedIn())) {
			throw new ViaimAuthError(
				`The viaim CLI is not signed in. ${SIGN_IN_HINT}`,
			);
		}
		return version;
	}

	/**
	 * Start viaim's browser sign-in. The CLI opens viaim's web page and returns
	 * once the user finishes there (or gives up after its own time limit).
	 */
	async signIn(): Promise<void> {
		await this.call(['auth', 'web-login'], SIGN_IN_TIMEOUT_MS);
		if (!(await this.isSignedIn())) {
			throw new ViaimAuthError(
				'viaim sign-in did not finish. Try again.',
			);
		}
	}

	private async listCommand(base: readonly string[]): Promise<Recording[]> {
		const all: Recording[] = [];
		let tag: string | null = null;
		do {
			const data = await this.call([
				...base,
				'--page-size',
				String(PAGE_SIZE),
				'--max-pages',
				String(MAX_PAGES),
				...(tag !== null ? ['--page-tag', tag] : []),
			]);
			const page = parseRecordPage(data);
			all.push(...page.recordings);
			// A cursor that does not move would loop forever.
			tag = page.nextTag !== tag ? page.nextTag : null;
		} while (tag !== null);
		return all;
	}

	/**
	 * Every recording, newest first: the default list (calls, on-site,
	 * media, interpretation, fusion, uploaded audio) plus listening records,
	 * which the CLI lists separately.
	 */
	async listAll(): Promise<Recording[]> {
		const main = await this.listCommand(['record', 'list']);
		const listen = await this.listCommand(['record', 'listen', 'list']);
		const seen = new Set<string>();
		return [...main, ...listen]
			.filter((r) => !seen.has(r.id) && seen.add(r.id))
			.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
	}

	private async detail(id: RecordingId): Promise<Record<string, unknown>> {
		const data = await this.call(['record', 'detail', '--record-id', id]);
		if (!isRecord(data))
			throw new ViaimParseError('Record detail is not an object');
		const version = data['update_time'];
		if (typeof version === 'number') this.lastVersion.set(id, version);
		return data;
	}

	/** The record's change marker (`update_time`), read fresh from viaim. */
	async getVersionMs(id: RecordingId): Promise<number | undefined> {
		await this.detail(id);
		return this.lastVersion.get(id);
	}

	/** The change marker the latest content read returned, without a new read. */
	versionOfLastRead(id: RecordingId): number | undefined {
		return this.lastVersion.get(id);
	}

	/**
	 * True when a read in the last `windowMs` found the record still processing.
	 * Automatic sync waits on such records, so they cannot crowd out older
	 * recordings that are ready.
	 */
	recentlyNotReady(
		id: RecordingId,
		windowMs: number,
		now = Date.now(),
	): boolean {
		const seen = this.notReady.get(id);
		return seen !== undefined && now - seen < windowMs;
	}

	/** A temporary link to the recording's audio, or null when viaim has none. */
	async getAudioUrl(id: RecordingId): Promise<string | null> {
		return parseAudioUrl(await this.detail(id));
	}

	/**
	 * The parts of a recording `want` asks for: summary, mind map, to-dos and
	 * extra summary versions with `summary`; transcript and chapters with
	 * `transcript`. Throws ViaimNotProcessedError when viaim has neither a
	 * transcript nor a summary.
	 */
	async getArtifacts(
		id: RecordingId,
		want: { readonly summary: boolean; readonly transcript: boolean } = {
			summary: true,
			transcript: true,
		},
	): Promise<RecordingArtifacts> {
		const detail = await this.detail(id);
		const transcript = parseTranscript(id, detail);
		const summaryText = parseSummaryText(detail);
		const versions = parseSummaryVersions(detail);
		const mind = mindMapToOutline(
			typeof detail['mind'] === 'string' ? detail['mind'] : '',
		);
		// Audio alone needs no text; otherwise a record with no text at all
		// is still processing, and gets a placeholder instead of an empty note.
		if (
			(want.summary || want.transcript) &&
			transcript === null &&
			summaryText === null &&
			mind === null &&
			versions.length === 0
		) {
			this.notReady.set(id, Date.now());
			throw new ViaimNotProcessedError();
		}
		this.notReady.delete(id);
		const extras: AdditionalSummary[] = [];
		const chapters: Chapter[] = [];
		if (want.summary) {
			if (mind !== null) extras.push({ heading: 'Mind map', text: mind });
			const todos = formatTodos(detail['todo_list']);
			if (todos !== null) extras.push({ heading: 'To-dos', text: todos });
		}
		// Each version is one more CLI run, so only when its part is wanted.
		for (const ref of versions) {
			const isRealtime = ref.type === 'realtime';
			if (!want.summary && !(isRealtime && want.transcript)) continue;
			const parsed = parseVersionDetail(
				ref,
				await this.call([
					'record',
					'summary',
					'version-detail',
					'--record-id',
					id,
					'--summary-id',
					ref.summaryId,
				]),
			);
			if (want.summary && parsed.section !== null)
				extras.push(parsed.section);
			if (want.transcript) chapters.push(...parsed.chapters);
		}
		return {
			transcript: want.transcript ? transcript : null,
			summary:
				want.summary && summaryText !== null
					? { id, text: summaryText }
					: null,
			...(chapters.length > 0 ? { chapters } : {}),
			...(extras.length > 0 ? { additionalSummaries: extras } : {}),
		};
	}
}

/** Maps the client's errors onto the shared import categories. */
export const VIAIM_ERROR_POLICY: ServiceErrorPolicy = {
	pluginName: 'viaim Importer',
	classify(err: unknown): ErrorClassification | null {
		if (err instanceof ViaimCliMissingError) {
			return {
				category: 'not-configured',
				message: err.message,
				canRetry: false,
			};
		}
		if (err instanceof ViaimAuthError) {
			return {
				category: 'token-rejected',
				message: err.message,
				canRetry: false,
			};
		}
		if (err instanceof ViaimNotProcessedError) {
			return {
				category: 'api-error',
				message: err.message,
				canRetry: true,
			};
		}
		if (err instanceof ViaimApiError) {
			if (err.kind === 'rate-limited') {
				return {
					category: 'rate-limited',
					message: err.message,
					canRetry: true,
				};
			}
			if (err.kind === 'network') {
				return {
					category: 'network-error',
					message: err.message,
					canRetry: true,
				};
			}
			return {
				category: err.kind === 'server' ? 'server-error' : 'api-error',
				message: err.message,
				canRetry: err.kind === 'server',
			};
		}
		if (err instanceof ViaimParseError) {
			return {
				category: 'parse-error',
				message: `viaim sent data this plugin does not understand: ${err.message}`,
				canRetry: false,
			};
		}
		return null;
	},
	isUnprocessed: (err: unknown) => err instanceof ViaimNotProcessedError,
};
