import * as fs from 'fs/promises';
import Path from 'path';
import git, { type ReadCommitResult } from 'isomorphic-git';
import logger from './logger.js';
import type { FolderEntryMeta } from './meta.js';
import type { FSEntry } from './files.js';

/**
 * Logs a warning for git-related errors
 * @param error - The error that occurred
 * @param message - Context message
 */
function logGitError(error: Error, message: string): void {
	logger.warn({
		msg: message,
		errorName: error.name,
		errorMessage: error.message
	});
}

type GitLocation = { dir: string; gitdir?: string; ref?: string };
let gitLocation: Promise<GitLocation> | undefined;

async function resolveGitLocation(): Promise<GitLocation> {
	let dir = process.cwd();
	while (true) {
		try {
			const marker = await fs.stat(Path.join(dir, '.git'));
			if (marker.isDirectory()) return { dir };
			if (marker.isFile()) break;
		} catch (error) {
			if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
		}
		const parent = Path.dirname(dir);
		if (parent === dir) throw new Error('No git repository found');
		dir = parent;
	}

	const pointer = (await fs.readFile(Path.join(dir, '.git'), 'utf8')).trim();
	const location = /^gitdir:\s*(.+)$/.exec(pointer)?.[1];
	if (!location) throw new Error('Invalid .git file');

	const worktree = Path.resolve(dir, location);
	const common = (await fs.readFile(Path.join(worktree, 'commondir'), 'utf8')).trim();
	if (!common) throw new Error('Empty worktree commondir');

	const gitdir = Path.resolve(worktree, common);
	const head = (await fs.readFile(Path.join(worktree, 'HEAD'), 'utf8')).trim();
	if (/^[0-9a-f]{40}$/.test(head)) return { dir, gitdir, ref: head };
	if (!head.startsWith('ref: refs/heads/') || head.includes('..')) {
		throw new Error('Invalid worktree HEAD');
	}

	const ref = await git.resolveRef({ fs, gitdir, ref: head.slice(5) });
	return { dir, gitdir, ref };
}

/**
 * Retrieves git metadata for a file system entry
 * Extracts creation date, modification date, and author from git history
 * @param entry - File system entry to get git metadata for
 * @returns Folder entry metadata enriched with git information
 */
export async function getGitMeta(entry: FSEntry): Promise<FolderEntryMeta> {
	const path = Path.dirname(entry.path);
	const meta: FolderEntryMeta = {
		name: entry.path,
		path,
		isFolder: entry.stats.isDirectory()
	};

	let commits: ReadCommitResult[];

	try {
		gitLocation ??= resolveGitLocation();
		const location = await gitLocation;
		const filepath = Path.relative(location.dir, Path.resolve(entry.path))
			.split(Path.sep)
			.join('/');
		commits = await git.log({ fs, ...location, filepath, follow: !meta.isFolder });
	} catch (error: unknown) {
		logGitError(error as Error, 'Failed to retrieve git history');
		return meta;
	}

	// No commits found
	if (commits.length === 0) {
		return meta;
	}

	// Get the oldest commit (creation)
	const firstCommit = commits[commits.length - 1];
	if (firstCommit) {
		meta.created = new Date(firstCommit.commit.author.timestamp * 1000).toUTCString();
		meta.createdTs = firstCommit.commit.author.timestamp;
		meta.author = firstCommit.commit.author.name;
	}

	// Get the most recent commit (modification)
	const lastCommit = commits[0];
	if (lastCommit) {
		meta.modified = new Date(lastCommit.commit.author.timestamp * 1000).toUTCString();
		meta.modifiedTs = lastCommit.commit.author.timestamp;
	}

	return meta;
}
