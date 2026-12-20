import Path, { join } from 'path';
import { type Stats } from 'fs';
import { stat } from 'fs/promises';

import { listFolder, makeSlug, readEntryContent, type FSEntry } from './files.js';
import { getGitMeta } from './git.js';
import { MetaProcessor, type PathPart, type DocumentMeta } from './meta.js';
import { ProcessorChain, type Processor } from './processor.js';
import { CodeProcessor, type CodeProcessorOptions } from './code.js';
import type { BundledTheme } from 'shiki';
import { ContentCache } from './cache.js';
import { DEFAULT_INDEX_FILE, DEFAULT_PAGES_DIR } from './constants.js';
import logger from './logger.js';

/**
 * Extended metadata for content including custom fields
 */
export interface ContentMeta extends DocumentMeta {
	[key: string]: unknown;
}

/**
 * Represents parsed markdown content with metadata and nested pages
 */
export interface Content {
	readonly html: string;
	readonly meta: ContentMeta;
	readonly pages: Content[];
}

/**
 * Factory function that creates a processor instance
 */
export type ProcessorFactory = () => Processor;

/**
 * Global content cache instance
 */
const contentCache = new ContentCache<{ content: Content; version: string }>();

/**
 * Metadata keys derived from the file system that frontmatter cannot override
 */
const PROTECTED_META_KEYS = new Set(['slug', 'parts', 'path', 'name', 'isFolder']);

/**
 * Built-in processor factories, keyed
 */
const builtinProcessors = (): [string, ProcessorFactory][] => [
	['meta', () => new MetaProcessor()],
	['code', () => new CodeProcessor()]
];

/**
 * Registered processor factories, in registration order
 */
const processorFactories = new Map<string, ProcessorFactory>(builtinProcessors());

let anonymousProcessorCount = 0;

let strictMode = false;

/**
 * Options for listContent and readContent
 */
export interface ListContentOptions {
	/** Throw an AggregateError when any entry fails to read; defaults to isStrict() */
	readonly strict?: boolean;
}

/**
 * Sets the default strictness of listContent: when strict, a failing entry throws instead of being skipped
 */
export function setStrict(strict: boolean): void {
	strictMode = strict;
}

/**
 * Returns the default strictness of listContent
 */
export function isStrict(): boolean {
	return strictMode;
}

/**
 * Extracts created timestamp from content metadata
 */
const getCreatedTimestamp = (content: Content): number => content.meta.createdTs ?? 0;

/**
 * Creates breadcrumb path parts from a slug
 * @param slug - URL slug (e.g., "blog/post-1")
 * @returns Array of path parts with names and paths
 */
export const makePathParts = (slug: string): PathPart[] => {
	const parts = slug.split('/');
	const result: PathPart[] = [];
	let path = '/';

	for (const name of parts) {
		path = join(path, name);
		result.push({ name, path });
	}

	return result;
};

/**
 * Filters and formats file stats for content metadata
 * @param stats - File system stats
 * @returns Formatted metadata object
 */
function filterEntryStats(stats: Stats) {
	// Why: ctime changes on chmod and checkout; birthtime is 0 where the file system lacks it
	const created = stats.birthtimeMs > 0 ? stats.birthtime : stats.mtime;
	return {
		isFolder: stats.isDirectory(),
		createdTs: Math.floor(created.getTime() / 1000),
		created
	};
}

/**
 * Converts a frontmatter date (Date or parseable string) to unix seconds
 * @returns Unix seconds, or undefined when the value is not a valid date
 */
function toUnixSeconds(value: unknown): number | undefined {
	const time =
		value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
	return Number.isNaN(time) ? undefined : Math.floor(time / 1000);
}

/**
 * Frontmatter metadata without the protected keys, with createdTs/modifiedTs
 * derived from frontmatter created/modified
 */
function frontmatterMeta(meta: Record<string, unknown>): Record<string, unknown> {
	const result = Object.fromEntries(
		Object.entries(meta).filter(([key]) => !PROTECTED_META_KEYS.has(key))
	);
	const createdTs = toUnixSeconds(result.created);
	if (createdTs !== undefined) {
		result.createdTs = createdTs;
	}
	const modifiedTs = toUnixSeconds(result.modified);
	if (modifiedTs !== undefined) {
		result.modifiedTs = modifiedTs;
	}
	return result;
}

/**
 * Version of an entry's content: its mtime, plus the index file's mtime for a directory
 */
async function entryVersion(entry: FSEntry): Promise<string> {
	const current = await stat(entry.path);
	if (!current.isDirectory()) {
		return String(current.mtimeMs);
	}
	try {
		const index = await stat(join(entry.path, DEFAULT_INDEX_FILE));
		return `${current.mtimeMs}:${index.mtimeMs}`;
	} catch (error: unknown) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
			return `${current.mtimeMs}:none`;
		}
		throw error;
	}
}

/**
 * Registers a custom processor factory, appended after the registered ones
 * @param factory - Function that creates a processor instance
 * @param key - Optional key for later replaceProcessor/removeProcessor calls
 */
export function addProcessor(factory: ProcessorFactory, key?: string): void {
	const registryKey = key ?? `#anonymous-${++anonymousProcessorCount}`;
	// Why: Map.set keeps an existing key's position, append semantics need delete first.
	processorFactories.delete(registryKey);
	processorFactories.set(registryKey, factory);
	clearContentCache();
}

/**
 * Replaces a registered processor factory in place
 * @param key - Registry key ('meta', 'code', or a key given to addProcessor)
 * @param factory - Function that creates the replacement processor
 * @throws Error if no processor is registered under the key
 */
export function replaceProcessor(key: string, factory: ProcessorFactory): void {
	if (!processorFactories.has(key)) {
		throw new Error(`Processor "${key}" is not registered`);
	}
	processorFactories.set(key, factory);
	clearContentCache();
}

/**
 * Removes a registered processor factory
 * @param key - Registry key
 * @returns Whether a processor was removed
 */
export function removeProcessor(key: string): boolean {
	const removed = processorFactories.delete(key);
	clearContentCache();
	return removed;
}

/**
 * Configures code highlighting of the built-in 'code' processor
 * @param options - Shiki theme name or theme options
 */
export function setCodeHighlighting(options: BundledTheme | CodeProcessorOptions): void {
	replaceProcessor('code', () => new CodeProcessor(options));
}

/**
 * Restores the registry to the built-in processors only
 */
export function resetProcessors(): void {
	processorFactories.clear();
	for (const [key, factory] of builtinProcessors()) {
		processorFactories.set(key, factory);
	}
	clearContentCache();
}

/**
 * Reads content with caching; an entry is re-read when its mtime (or its index file's) changed
 * @param entry - File system entry to read
 * @returns Cached or freshly read content
 */
export async function readContentCached(entry: FSEntry): Promise<Content> {
	const version = await entryVersion(entry);
	const cached = contentCache.get(entry.path);
	if (cached && cached.version === version) {
		return cached.content;
	}

	const content = await readContent(entry);
	contentCache.set(entry.path, { content, version });
	return content;
}

/**
 * Clears the content cache
 */
export function clearContentCache(): void {
	contentCache.clear();
}

/**
 * Flattens nested content pages into a single array, depth-first pre-order in input order
 * Uses iterative approach to avoid stack overflow on deep nesting
 * @param entries - Array of content entries
 * @returns Flattened array of all content including nested pages
 */
export function flattenPages(entries: Content[]): Content[] {
	const result: Content[] = [];
	const stack = [...entries].reverse();

	for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
		result.push(entry);
		for (let i = entry.pages.length - 1; i >= 0; i--) {
			const page = entry.pages[i];
			if (page !== undefined) {
				stack.push(page);
			}
		}
	}

	return result;
}

/**
 * Lists and parses all content in a directory
 * @param path - Directory path to list
 * @param deep - Whether to deeply load nested pages
 * @param recurse - Whether to recursively process subdirectories
 * @param options - strict: throw an AggregateError when any entry fails (default isStrict())
 * @returns Sorted array of parsed content
 * @throws AggregateError of the entries' errors when strict and any entry failed
 */
export async function listContent(
	path: string,
	deep: boolean = false,
	recurse: boolean = false,
	options: ListContentOptions = {}
): Promise<Content[]> {
	const strict = options.strict ?? isStrict();
	logger.info({ path }, 'Listing content');

	const entries = await listFolder(path);
	const filteredPaths = entries
		.filter((entry) => entry.path.endsWith('.md') || entry.stats.isDirectory())
		.filter((entry) => !Path.basename(entry.path).startsWith('_'));

	const results = await Promise.allSettled(
		filteredPaths.map(async (entry) => await readContent(entry, deep, recurse, { strict }))
	);

	const failures: { path: string; error: unknown }[] = [];
	results.forEach((result, index) => {
		if (result.status === 'rejected') {
			const entryPath = filteredPaths[index]?.path ?? path;
			failures.push({ path: entryPath, error: result.reason });
			logger.error({ err: result.reason, path: entryPath }, 'Failed to read content entry');
		}
	});
	if (strict && failures.length > 0) {
		const noun = failures.length === 1 ? 'entry' : 'entries';
		throw new AggregateError(
			failures.map((failure) => failure.error),
			`Failed to read ${failures.length} content ${noun}: ${failures.map((failure) => failure.path).join(', ')}`
		);
	}

	// Extract successful results
	const pages = results
		.filter((r): r is PromiseFulfilledResult<Content> => r.status === 'fulfilled')
		.map((r) => r.value)
		.filter((page) => !page.meta.skip)
		.sort((a, b) => getCreatedTimestamp(b) - getCreatedTimestamp(a));

	return pages;
}

/**
 * Reads and parses markdown content from a file system entry
 * @param entry - File system entry to read
 * @param deep - Whether to deeply load nested pages
 * @param recurse - Whether to recursively process subdirectories
 * @param options - strict: passed to the nested listContent
 * @returns Parsed content with metadata and nested pages
 */
export async function readContent(
	entry: FSEntry,
	deep: boolean = false,
	recurse: boolean = true,
	options: ListContentOptions = {}
): Promise<Content> {
	logger.info({ path: entry.path }, 'Reading content');

	const content = await readEntryContent(entry);
	const chain = new ProcessorChain(
		...Array.from(processorFactories.values(), (factory) => factory())
	);
	const html = await chain.parse(content);
	const slug = makeSlug(entry.path, DEFAULT_PAGES_DIR);

	const base = {
		...filterEntryStats(entry.stats),
		...(await getGitMeta(entry)),
		slug,
		parts: makePathParts(slug)
	};
	const meta: ContentMeta = { ...base, ...frontmatterMeta(chain.meta) };

	const pages =
		(recurse || deep) && entry.stats.isDirectory()
			? await listContent(entry.path, deep, false, options)
			: [];

	return { html, meta, pages };
}
