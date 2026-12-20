import type { Token, Tokens } from 'marked';
import { type BundledTheme, codeToHtml } from 'shiki';
import { Processor } from './processor.js';

/**
 * Default syntax highlighting theme
 */
const DEFAULT_THEME: BundledTheme = 'material-theme-palenight';

/**
 * Code highlighting options: a single theme, or several themes keyed by color name
 * (rendered as CSS variables, e.g. `--shiki-dark`)
 */
export type CodeProcessorOptions =
	| { theme: BundledTheme }
	| {
			themes: { light: BundledTheme; dark: BundledTheme } & Partial<Record<string, BundledTheme>>;
			defaultColor?: string | false;
	  };

type ThemeOptions =
	| { theme: BundledTheme }
	| { themes: Partial<Record<string, BundledTheme>>; defaultColor?: string | false };

/**
 * Processor that adds syntax highlighting to code blocks using Shiki
 */
export class CodeProcessor extends Processor {
	private readonly themeOptions: ThemeOptions;

	/**
	 * Creates a new code processor
	 * @param options - Shiki theme name or theme options (default: material-theme-palenight)
	 */
	constructor(options: BundledTheme | CodeProcessorOptions = DEFAULT_THEME) {
		super();
		if (typeof options === 'string') {
			this.themeOptions = { theme: options };
		} else if ('themes' in options) {
			this.themeOptions =
				options.defaultColor === undefined
					? { themes: options.themes }
					: { themes: options.themes, defaultColor: options.defaultColor };
		} else {
			this.themeOptions = { theme: options.theme };
		}
	}

	/**
	 * Processes code blocks and applies syntax highlighting
	 * @param token - Code token to process
	 * @returns HTML token with syntax-highlighted code
	 */
	protected async code(token: Tokens.Code): Promise<boolean | Token> {
		const language = token.lang || 'text';
		const html = await codeToHtml(token.text, {
			lang: language,
			...this.themeOptions
		});

		return {
			type: 'html',
			raw: html,
			pre: false,
			text: html,
			block: true
		};
	}
}
