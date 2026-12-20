import * as fs from 'fs/promises';
import Path from 'path';
import logger from './logger.js';
import { existsSync, type Stats } from 'fs';
import { DEFAULT_INDEX_FILE } from './constants.js';

/**
 * Represents a file system entry with its metadata
 */
export interface FSEntry {
	readonly path: string;
	readonly stats: Stats;
}

/**
 * Loads and parses a JSON file
 * @param path - Path to the JSON file
 * @returns Parsed JSON content
 * @throws Error if file cannot be read or parsed
 */
export async function loadJSON<T = unknown>(path: string): Promise<T> {
	const content = await fs.readFile(path, 'utf8');
	return JSON.parse(content) as T;
}

/**
 * Creates a URL-friendly slug from a file path
 * @param filePath - Full path to the file
 * @param baseDir - Base directory to make path relative to
 * @returns URL slug without file extension
 */
export function makeSlug(filePath: string, baseDir: string): string {
	const relativePath = Path.relative(baseDir, filePath).replace(/\\/g, '/');
	return relativePath.replace(/\.md$/i, '');
}

/**
 * Gets file system entry information for a path
 * @param path - Path to file or directory
 * @returns FSEntry with path and stats
 * @throws Error if path does not exist
 */
export async function getEntry(path: string): Promise<FSEntry> {
	const stats = await fs.stat(path);
	return { path, stats };
}

/**
 * Reads content from a file system entry
 * For directories, reads the index file; for files, reads the file itself
 * @param entry - File system entry to read
 * @returns File content as string, or empty string if file doesn't exist
 */
export async function readEntryContent(entry: FSEntry): Promise<string> {
	const path = entry.stats.isDirectory() ? Path.join(entry.path, DEFAULT_INDEX_FILE) : entry.path;
	return existsSync(path) ? await fs.readFile(path, 'utf8') : '';
}

/**
 * Lists all entries in a folder
 * @param path - Path to the folder
 * @param recursive - Whether to recursively list subdirectories
 * @returns Array of file system entries
 * @throws Error if folder cannot be read
 */
export async function listFolder(path: string, recursive: boolean = false): Promise<FSEntry[]> {
	return listFolderVisited(path, recursive, new Set());
}

/**
 * Lists a folder, skipping hidden entries and directories already visited by real path
 */
async function listFolderVisited(
	path: string,
	recursive: boolean,
	visited: Set<string>
): Promise<FSEntry[]> {
	const entries: FSEntry[] = [];
	try {
		if (recursive) {
			visited.add(await fs.realpath(path));
		}
		const pathFiles = await fs.readdir(path);
		for (const file of pathFiles) {
			if (file.startsWith('.')) {
				continue;
			}
			const fullPath = Path.join(path, file);
			const stats = await fs.stat(fullPath);

			if (recursive && stats.isDirectory()) {
				// Why: symlinked directories are followed, but a loop back to a visited one is not
				if (visited.has(await fs.realpath(fullPath))) {
					continue;
				}
				const subEntries = await listFolderVisited(fullPath, recursive, visited);
				entries.push(...subEntries);
			} else {
				entries.push({ path: fullPath, stats });
			}
		}
	} catch (error) {
		logger.error({ err: error, path }, 'Failed to list folder');
		throw new Error(`Failed to list folder ${path}: ${error}`, { cause: error });
	}
	return entries;
}
