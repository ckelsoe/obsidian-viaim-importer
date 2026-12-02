// Starts the viaim CLI as a child process. Desktop only: Node's child_process
// exists only in the desktop app, so it is loaded on demand behind a runtime
// check (the plugin is also marked desktop-only in its manifest).

import { Platform } from 'obsidian';
import type { CliResult, CliRunner } from './viaim-client';

/** The CLI's program name; the installer puts it in a fixed folder per OS. */
const PROGRAM = 'viaim-oversea-cli';
/** Output a large account's list or a long transcript can reach. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/**
 * Where viaim's installer puts the CLI. Obsidian started from the Dock or
 * Start menu does not read the shell's PATH, so the plugin runs the program by
 * its full path instead of its name.
 */
export async function defaultCliPath(): Promise<string> {
	if (!(Platform.isDesktop && Platform.isDesktopApp)) return PROGRAM;
	const { homedir } = await import('os');
	if (!Platform.isWin) return `${homedir()}/.local/bin/${PROGRAM}`;
	// The installer uses %LOCALAPPDATA%, which may be redirected.
	const { env } = await import('process');
	const local = env['LOCALAPPDATA'] || `${homedir()}\\AppData\\Local`;
	return `${local}\\${PROGRAM}\\${PROGRAM}.exe`;
}

/** A runner for the program at `path()`, or one that reports the desktop need. */
export function nodeCliRunner(path: () => Promise<string>): CliRunner {
	return async (args, timeoutMs): Promise<CliResult> => {
		if (!(Platform.isDesktop && Platform.isDesktopApp)) {
			return {
				stdout: '',
				stderr: '',
				exitCode: null,
				spawnError: 'the viaim CLI runs only in the desktop app',
			};
		}
		const { execFile } = await import('child_process');
		const file = await path();
		return new Promise((resolve) => {
			// execFile runs the program directly: no shell, so no argument is
			// ever interpreted as a command.
			execFile(
				file,
				[...args],
				{
					timeout: timeoutMs,
					maxBuffer: MAX_OUTPUT_BYTES,
					windowsHide: true,
					encoding: 'utf8',
				},
				(error, stdout, stderr) => {
					const code = error === null ? 0 : error.code;
					resolve({
						stdout,
						stderr,
						exitCode:
							typeof code === 'number'
								? code
								: error === null
									? 0
									: null,
						...(typeof code === 'string'
							? { spawnError: code }
							: {}),
					});
				},
			);
		});
	};
}
