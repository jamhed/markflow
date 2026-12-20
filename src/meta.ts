import { CORE_SCHEMA, load, timestampTag } from 'js-yaml';
import { Lexer, type Token, type Tokens } from 'marked';
import { Processor, type Dispatch } from './processor.js';
import logger from './logger.js';

/**
 * Basic metadata for file system entries
 */
export interface FolderEntryMeta {
	name: string;
	path: string;
	isFolder: boolean;
	slug?: string;
	created?: string | Date;
	createdTs?: number;
	author?: string;
	modified?: string | Date;
	modifiedTs?: number;
}

/**
 * Represents a part of a breadcrumb path
 */
export interface PathPart {
	name: string;
	path: string;
}

/**
 * Extended metadata for markdown documents
 */
export interface DocumentMeta extends FolderEntryMeta {
	title?: string;
	skip?: boolean;
	hero?: boolean;
	parts?: PathPart[];
	description?: string;
}

/**
 * Configuration options for the metadata processor
 */
export interface MetaProcessorOptions {
	keepHeader?: boolean;
}

/**
 * Why: js-yaml 5's default schema no longer parses timestamps into Date objects
 */
const FRONTMATTER_SCHEMA = CORE_SCHEMA.withTags(timestampTag);

/**
 * Type guard to check if a token has nested tokens
 */
function isGenericToken(token: Token): token is Tokens.Generic {
	return 'tokens' in token && Array.isArray((token as Tokens.Generic).tokens);
}

/**
 * Extracts plain text from a token tree
 * @param token - Token to extract text from
 * @returns Plain text content
 */
function tokenToText(token: Token): string {
	if (isGenericToken(token) && token.tokens) {
		return token.tokens.map(tokenToText).join('');
	}
	return 'text' in token ? (token as { text: string }).text : '';
}

/** Keys a frontmatter paragraph may use: identifiers starting lowercase (camelCase allowed) */
const FRONTMATTER_KEY = /^[a-z_][A-Za-z0-9_-]*$/;

/** A `key: value` line */
const KEY_VALUE_LINE = /^\s*[A-Za-z_][\w-]*\s*:/;

/** A `---` frontmatter delimiter line */
const DELIMITER_LINE = /^---[ \t]*$/;

/**
 * Parses YAML into a plain object, or undefined when it is not one
 */
function parseFrontmatter(yaml: string): Record<string, unknown> | undefined {
	let parsed: unknown;
	try {
		parsed = load(yaml, { schema: FRONTMATTER_SCHEMA });
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return undefined;
	}
	if (parsed instanceof Date) {
		return undefined;
	}
	return { ...parsed };
}

/**
 * Whether a parsed first paragraph is frontmatter rather than prose:
 * every key is an identifier starting lowercase, and a single-line paragraph is not
 * a single key whose value is a sentence (contains a space and ends with . ! ? or …)
 */
function isParagraphFrontmatter(raw: string, data: Record<string, unknown>): boolean {
	const entries = Object.entries(data);
	if (entries.length === 0 || !entries.every(([key]) => FRONTMATTER_KEY.test(key))) {
		return false;
	}
	const [first] = entries;
	if (first && entries.length === 1 && !raw.trim().includes('\n')) {
		const value = first[1];
		if (typeof value === 'string' && /\s/.test(value) && /[.!?…]$/.test(value.trim())) {
			return false;
		}
	}
	return true;
}

/**
 * Processor that extracts metadata from markdown documents
 * - Parses `---` delimited YAML frontmatter at the start of the document
 * - Otherwise parses YAML frontmatter from the first paragraph (keys starting lowercase)
 * - Extracts title from the first H1 when it is the first top-level block (frontmatter title wins)
 * - Extracts description from first text paragraph
 */
export class MetaProcessor extends Processor {
	private headingCount: number;
	private paragraphCount: number;
	private depth: number;
	private delimitedFrontmatter: boolean;
	private contentStarted: boolean;
	private titleTaken: boolean;
	private skipToken: boolean;
	public meta: Partial<DocumentMeta>;

	constructor(private readonly options: MetaProcessorOptions = {}) {
		super();
		this.headingCount = 0;
		this.paragraphCount = 0;
		this.depth = 0;
		this.delimitedFrontmatter = false;
		this.contentStarted = false;
		this.titleTaken = false;
		this.skipToken = false;
		this.meta = {};
	}

	/**
	 * Strips `---` delimited frontmatter before processing the top-level tokens
	 */
	override async processAllTokens(tokens: Token[]): Promise<Token[]> {
		this.depth++;
		try {
			const input = this.depth === 1 ? this.stripDelimitedFrontmatter(tokens) : tokens;
			return await super.processAllTokens(input);
		} finally {
			this.depth--;
		}
	}

	/**
	 * Tracks whether a top-level block other than space, frontmatter or the title heading was seen
	 */
	protected override async dispatchToken(token: Token): Dispatch {
		const topLevel = this.depth === 1;
		this.skipToken = false;
		const result = await super.dispatchToken(token);
		if (topLevel && token.type !== 'space' && !this.skipToken) {
			this.contentStarted = true;
		}
		return result;
	}

	/**
	 * Removes frontmatter delimited by `---` lines at the very start of the document
	 * Why: marked lexes it as an hr followed by a setext heading or paragraphs,
	 * so the source is rebuilt from the top-level token raws
	 */
	private stripDelimitedFrontmatter(tokens: Token[]): Token[] {
		const [first] = tokens;
		if (first?.type !== 'hr' || !/^---[ \t]*(\n|$)/.test(first.raw)) {
			return tokens;
		}
		const source = tokens.map((token) => token.raw).join('');
		const lines = source.split('\n');
		const yamlStart = (lines[0]?.length ?? 0) + 1;
		let lineStart = yamlStart;
		let closeStart = -1;
		for (const line of lines.slice(1)) {
			if (DELIMITER_LINE.test(line)) {
				closeStart = lineStart;
				break;
			}
			lineStart += line.length + 1;
		}
		if (closeStart < 0) {
			return tokens;
		}
		const data = parseFrontmatter(source.slice(yamlStart, closeStart));
		if (!data) {
			return tokens;
		}
		const lineEnd = source.indexOf('\n', closeStart);
		const closeEnd = lineEnd < 0 ? source.length : lineEnd;

		let position = 0;
		let consumed = 0;
		for (const token of tokens) {
			if (position >= closeEnd) {
				break;
			}
			position += token.raw.length;
			consumed++;
		}
		const rest = tokens.slice(consumed);
		const overlap = source.slice(closeEnd, position);

		Object.assign(this.meta, data);
		this.delimitedFrontmatter = true;
		if (overlap.trim() === '') {
			return rest;
		}
		// Why: the closing delimiter ended inside a block, so the tail of that block is lexed again
		return [...new Lexer().lex(overlap), ...rest];
	}

	/**
	 * Converts a token to its string representation
	 * @param token - Token to convert
	 * @returns Plain text content
	 */
	private async tokenToString(token: Token): Promise<string> {
		return tokenToText(token);
	}

	/**
	 * Processes heading tokens, extracting the title from the first H1
	 * when it is the first top-level block after optional frontmatter
	 */
	protected async heading(token: Tokens.Heading): Dispatch {
		this.headingCount++;

		if (this.depth === 1 && !this.contentStarted && !this.titleTaken && token.depth === 1) {
			this.titleTaken = true;
			this.skipToken = true;
			// Why: a frontmatter title wins, and the heading then stays in the output
			if (typeof this.meta.title === 'string') {
				return true;
			}
			this.meta.title = await this.tokenToString(token);
			return this.options.keepHeader ? true : false;
		}

		return undefined;
	}

	/**
	 * Processes paragraph tokens, extracting YAML frontmatter and description
	 */
	protected async paragraph(token: Tokens.Paragraph): Dispatch {
		// Why: paragraphs in list items and table cells are never frontmatter or description
		if (this.containerDepth > 0) {
			return undefined;
		}
		this.paragraphCount++;

		if (this.paragraphCount === 1) {
			const data = this.delimitedFrontmatter ? undefined : parseFrontmatter(token.raw);
			if (data && isParagraphFrontmatter(token.raw, data)) {
				Object.assign(this.meta, data);
				this.skipToken = true;
				return false;
			}
			if (
				data &&
				isParagraphFrontmatter(
					token.raw,
					Object.fromEntries(
						Object.entries(data).map(([key, value]) => [
							key.charAt(0).toLowerCase() + key.slice(1),
							value
						])
					)
				) &&
				token.raw
					.trim()
					.split('\n')
					.every((line) => KEY_VALUE_LINE.test(line))
			) {
				logger.warn(
					{ keys: Object.keys(data) },
					'First paragraph looks like frontmatter but a key does not start lowercase; rendering it as text'
				);
			}
			// Why: an explicit frontmatter description wins over body text
			if (!this.meta.description) {
				this.meta.description = await this.tokenToString(token);
			}
		}

		// Use second paragraph as description if we don't have one yet
		if (this.paragraphCount === 2 && !this.meta.description) {
			this.meta.description = await this.tokenToString(token);
		}

		return undefined;
	}
}
