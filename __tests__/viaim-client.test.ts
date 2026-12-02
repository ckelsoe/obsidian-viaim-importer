import {
	classifyError,
	type RecordingId,
} from 'obsidian-recording-importer-core';
import {
	unwrapResult,
	VIAIM_ERROR_POLICY,
	ViaimApiError,
	ViaimAuthError,
	ViaimClient,
	ViaimCliMissingError,
	ViaimNotProcessedError,
	type CliResult,
	type CliRunner,
} from '../viaim-client';
import { ViaimParseError } from '../viaim-parse';
import { asyncResult } from './helpers/async-result';
import { at, defined } from './helpers/checked';
import {
	DETAIL,
	errorResult,
	fixtureRunner,
	flag,
	LIST_ITEM,
	NOTE_ID,
	okResult,
} from './fixtures';

const id = NOTE_ID as RecordingId;
const PATH = '/home/u/.local/bin/viaim-oversea-cli';

const client = (run: CliRunner) =>
	new ViaimClient(
		run,
		() => PATH,
		() => Promise.resolve(),
	);

describe('unwrapResult', () => {
	it('returns data from a successful run', () => {
		expect(unwrapResult(okResult({ a: 1 }), PATH)).toEqual({ a: 1 });
	});

	it('reads the error from stderr after progress text', () => {
		const r: CliResult = {
			stdout: '',
			stderr: 'Downloading...\n{"ok":false,"error":{"code":4,"message":"boom"}}',
			exitCode: 4,
		};
		expect(() => unwrapResult(r, PATH)).toThrow(/boom/);
	});

	it('names the path when the program is missing', () => {
		const r: CliResult = {
			stdout: '',
			stderr: '',
			exitCode: null,
			spawnError: 'ENOENT',
		};
		expect(() => unwrapResult(r, PATH)).toThrow(ViaimCliMissingError);
		expect(() => unwrapResult(r, PATH)).toThrow(PATH);
	});

	it('maps exit code 3 to a sign-in error', () => {
		const r = errorResult(3, { code: 3, reason: 'authentication_failed' });
		expect(() => unwrapResult(r, PATH)).toThrow(ViaimAuthError);
	});

	it('maps business code 41 to rate limiting', () => {
		const r = errorResult(4, {
			code: 4,
			business_code: 41,
			message: 'busy',
		});
		expect(
			classifyError(
				catchErr(() => unwrapResult(r, PATH)),
				VIAIM_ERROR_POLICY,
			).category,
		).toBe('rate-limited');
	});

	it.each(['offline', 'stale'])(
		'refuses cached data the CLI marks %s',
		(key) => {
			const r: CliResult = {
				stdout: JSON.stringify({
					ok: true,
					data: {},
					meta: { [key]: true },
				}),
				stderr: '',
				exitCode: 0,
			};
			expect(
				classifyError(
					catchErr(() => unwrapResult(r, PATH)),
					VIAIM_ERROR_POLICY,
				).category,
			).toBe('network-error');
		},
	);

	it('reports a timeout and unreadable output', () => {
		expect(() =>
			unwrapResult({ stdout: '', stderr: '', exitCode: null }, PATH),
		).toThrow(/did not answer in time/);
		expect(() =>
			unwrapResult({ stdout: 'hello', stderr: '', exitCode: 0 }, PATH),
		).toThrow(ViaimParseError);
	});
});

function catchErr(fn: () => unknown): unknown {
	try {
		fn();
	} catch (err) {
		return err;
	}
	throw new Error('expected a throw');
}

describe('ViaimClient', () => {
	it('runs every command in English and never through a write command', async () => {
		const calls: string[][] = [];
		const c = client(fixtureRunner(calls));
		await c.testConnection();
		await c.listAll();
		await c.getArtifacts(id);
		await c.getAudioUrl(id);
		for (const args of calls) {
			expect(args.slice(0, 2)).toEqual(['--lang', 'en']);
			expect(args.join(' ')).not.toMatch(
				/\b(update|delete|share|title|speaker|logout|clear|add|move)\b/,
			);
		}
	});

	it('lists both record lists, without documents, newest first', async () => {
		const calls: string[][] = [];
		const all = await client(fixtureRunner(calls)).listAll();
		expect(all.map((r) => r.id)).toEqual([NOTE_ID]);
		expect(calls.map((a) => a.slice(2, 4).join(' '))).toEqual([
			'record list',
			'record listen',
		]);
	});

	it('follows page cursors and stops on a repeated one', async () => {
		const tags: (string | undefined)[] = [];
		const run: CliRunner = (args) =>
			asyncResult(() => {
				const tag = flag(args, '--page-tag');
				tags.push(tag);
				return okResult({
					data: [{ ...LIST_ITEM, record_id: `r${tags.length}` }],
					page_tag: 'p2',
				});
			});
		await client(run).listAll();
		// Main list: first page, then p2 (which repeats p2, so it stops); then listen.
		expect(tags.slice(0, 2)).toEqual([undefined, 'p2']);
	});

	it('builds the artifacts from one detail read and its summary versions', async () => {
		const calls: string[][] = [];
		const a = await client(fixtureRunner(calls)).getArtifacts(id);
		expect(a.summary?.text).toBe(DETAIL.st);
		expect(a.transcript?.segments).toHaveLength(2);
		expect(a.additionalSummaries?.map((s) => s.heading)).toEqual([
			'Mind map',
			'To-dos',
			'Highlights',
			'Real-time Summary',
		]);
		expect(a.chapters).toHaveLength(2);
		expect(calls.filter((c) => c.includes('detail'))).toHaveLength(1);
	});

	it('skips summary versions when only the transcript is wanted, but keeps chapters', async () => {
		const calls: string[][] = [];
		const a = await client(fixtureRunner(calls)).getArtifacts(id, {
			summary: false,
			transcript: true,
		});
		expect(a.summary).toBeNull();
		expect(a.additionalSummaries).toBeUndefined();
		expect(a.chapters).toHaveLength(2);
		expect(
			calls.filter((c) => flag(c, '--summary-id') === 'h1'),
		).toHaveLength(0);
	});

	const EMPTY = {
		...DETAIL,
		st: '',
		mind: '',
		text_section_list: [],
		muti_summary_list: [],
	};

	it('reports a record with nothing written yet as not processed, and remembers it', async () => {
		const c = client(() => asyncResult(() => okResult(EMPTY)));
		await expect(c.getArtifacts(id)).rejects.toThrow(
			ViaimNotProcessedError,
		);
		expect(c.recentlyNotReady(id, 60_000)).toBe(true);
		expect(c.recentlyNotReady(id, 60_000, Date.now() + 120_000)).toBe(
			false,
		);
	});

	it('forgets the not-ready mark once a read finds content', async () => {
		let empty = true;
		const c = client(() =>
			asyncResult(() => okResult(empty ? EMPTY : DETAIL)),
		);
		await expect(c.getArtifacts(id)).rejects.toThrow(
			ViaimNotProcessedError,
		);
		empty = false;
		await c.getArtifacts(id);
		expect(c.recentlyNotReady(id, 60_000)).toBe(false);
	});

	it('does not call an audio-only import unprocessed', async () => {
		const c = client(() => asyncResult(() => okResult(EMPTY)));
		const a = await c.getArtifacts(id, {
			summary: false,
			transcript: false,
		});
		expect(a.transcript).toBeNull();
		expect(c.recentlyNotReady(id, 60_000)).toBe(false);
	});

	it('remembers the version of the last detail read', async () => {
		const c = client(fixtureRunner([]));
		expect(c.versionOfLastRead(id)).toBeUndefined();
		await c.getArtifacts(id);
		expect(c.versionOfLastRead(id)).toBe(DETAIL.update_time);
	});

	it('retries the version mismatch viaim reports right after a list refresh', async () => {
		let n = 0;
		const run: CliRunner = () =>
			asyncResult(() =>
				++n < 3
					? errorResult(4, {
							code: 4,
							message:
								'Record version and detail do not match; query again later',
						})
					: okResult(DETAIL),
			);
		expect(await client(run).getVersionMs(id)).toBe(DETAIL.update_time);
		expect(n).toBe(3);
	});

	it('gives up on the mismatch after the last retry', async () => {
		const run: CliRunner = () =>
			asyncResult(() =>
				errorResult(4, {
					code: 4,
					message: 'Record version and detail do not match',
				}),
			);
		await expect(client(run).getAudioUrl(id)).rejects.toThrow(
			ViaimApiError,
		);
	});

	it('does not retry other errors', async () => {
		let n = 0;
		const run: CliRunner = () =>
			asyncResult(() => {
				n++;
				return errorResult(4, { code: 4, message: 'Record not found' });
			});
		await expect(client(run).getAudioUrl(id)).rejects.toThrow(
			/Record not found/,
		);
		expect(n).toBe(1);
	});

	it('refuses a test build of the CLI', async () => {
		const run: CliRunner = () =>
			asyncResult(() =>
				okResult({ environment: 'test', version: '1.0.0' }),
			);
		await expect(client(run).version()).rejects.toThrow(/test build/);
	});

	it('reports a signed-out CLI from the connection test', async () => {
		const run: CliRunner = (args) =>
			asyncResult(() =>
				args.includes('status')
					? errorResult(3, { code: 3 })
					: okResult({ environment: 'prod', version: '1.1.19' }),
			);
		await expect(client(run).testConnection()).rejects.toThrow(
			ViaimAuthError,
		);
	});

	it('gives sign-in its own long time limit', async () => {
		const limits: number[] = [];
		const run: CliRunner = (args, timeout) =>
			asyncResult(() => {
				limits.push(timeout);
				return okResult(
					args.includes('status') ? { logged_in: true } : {},
				);
			});
		await client(run).signIn();
		expect(at(limits, 0)).toBeGreaterThanOrEqual(5 * 60_000);
		expect(defined(limits[1])).toBeLessThan(at(limits, 0));
	});
});

describe('VIAIM_ERROR_POLICY', () => {
	it.each([
		[new ViaimCliMissingError('x'), 'not-configured'],
		[new ViaimAuthError('x'), 'token-rejected'],
		[new ViaimApiError('x', 'server'), 'server-error'],
		[new ViaimApiError('x', 'other'), 'api-error'],
		[new ViaimParseError('x'), 'parse-error'],
	])('classifies %o as %s', (err, category) => {
		expect(classifyError(err, VIAIM_ERROR_POLICY).category).toBe(category);
	});

	it('marks only not-processed errors as unprocessed', () => {
		expect(
			VIAIM_ERROR_POLICY.isUnprocessed(new ViaimNotProcessedError()),
		).toBe(true);
		expect(VIAIM_ERROR_POLICY.isUnprocessed(new ViaimAuthError('x'))).toBe(
			false,
		);
	});
});
