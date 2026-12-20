import { Feed, type Item } from 'feed';
import * as fs from 'fs/promises';
import { SitemapStream, streamToPromise } from 'sitemap';
import { readContent } from './parser.js';
import { getEntry } from './files.js';
import { DEFAULT_PAGES_DIR } from './constants.js';
import logger from './logger.js';

async function readEntries(baseUrl: string, entryFile: string): Promise<Item[]> {
	const entries = new Map<string, Item>();
	const fileContent = await fs.readFile(entryFile, 'utf8');
	const base = baseUrl.replace(/\/$/, '');

	for (const [index, line] of fileContent.split(/\r?\n/).entries()) {
		if (line.length === 0) continue;

		try {
			const meta = JSON.parse(line);
			const date = new Date(Math.max(meta.created_ts, meta.modified_ts) * 1000);
			if (typeof meta.path_name !== 'string' || Number.isNaN(date.getTime())) {
				throw new Error('Invalid path or timestamp');
			}
			entries.set(meta.path_name, {
				link: `${base}/${meta.path_name.replace(/^\//, '')}`,
				date,
				title: meta.title ?? meta.path_name,
				description: meta.description
			});
		} catch (error) {
			logger.warn(
				{ file: entryFile, line: index + 1, err: error },
				'Skipping malformed sitemap entry'
			);
		}
	}

	return [...entries.values()];
}

/**
 * Creates an RSS feed from a sitemap JSON file
 * @param baseUrl - Base URL of the site
 * @param entryFile - Path to the sitemap JSON file
 * @param rootDir - Root directory for content (default: 'pages')
 * @returns Configured Feed instance
 */
export const makeFeed = async (
	baseUrl: string,
	entryFile: string,
	rootDir: string = DEFAULT_PAGES_DIR
): Promise<Feed> => {
	const entry = await getEntry(rootDir);
	const root = await readContent(entry, false, false);

	const feed = new Feed({
		id: baseUrl,
		title: root.meta.title ?? root.meta.name,
		link: baseUrl,
		description: root.meta.description,
		copyright: 'All rights reserved'
	});

	const entries = await readEntries(baseUrl, entryFile);
	entries.sort((a, b) => b.date.getTime() - a.date.getTime());
	for (const item of entries) feed.addItem(item);

	return feed;
};

/**
 * Creates a sitemap from a sitemap JSON file
 * @param baseUrl - Base URL of the site
 * @param entryFile - Path to the sitemap JSON file
 * @returns Promise resolving to sitemap buffer
 */
export const makeSitemap = async (baseUrl: string, entryFile: string): Promise<Buffer> => {
	const stream = new SitemapStream({ hostname: baseUrl });
	for (const item of await readEntries(baseUrl, entryFile)) {
		stream.write({ url: item.link, lastmod: item.date });
	}

	stream.end();
	return streamToPromise(stream);
};
