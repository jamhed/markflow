# Markflow

Markflow is markdown content processing toolkit, extendable with custom processors and directives.
Content is supposed to be a folder with markdown files under git control. Markdown files are parsed
into AST with `marked` library and then transformed and rendered into HTML to be presented
by Svelte components.

## Metadata

Each file has metadata associated:

```ts
file: string; // file name
path: string; // file path
created?: string | Date;
created_ts?: number; // unix timestamp
modified?: string | Date;
modified_ts?: number;

author?: string; // git committer
slug?: string; // generated slug

title?: string; // see below
description?: string; // see below
skip?: boolean; // flag to ignore file (for drafts)
hero?: boolean; // flag to include file into top
```

Fields like `created`, `modified` and `author` are populated from git.

## Code

Code blocks are rendered with `shiki`, by default with the `material-theme-palenight` theme.
Set a theme, or light and dark themes rendered as `--shiki-dark` CSS variables:

```ts
import { setCodeHighlighting } from 'markflow-svelte';

setCodeHighlighting('github-dark');
setCodeHighlighting({
	themes: { light: 'github-light', dark: 'github-dark' },
	defaultColor: false
});
```

`new CodeProcessor(options)` takes the same argument.

## Processors

Content is parsed by an ordered registry of processor factories; the built-ins are keyed
`meta` (`MetaProcessor`) and `code` (`CodeProcessor`). Every change clears the content cache.

```ts
import { addProcessor, replaceProcessor, removeProcessor, resetProcessors } from 'markflow-svelte';

addProcessor(() => new MyProcessor(), 'mine'); // append, key optional
replaceProcessor('code', () => new MyCodeProcessor()); // in place; throws if the key is not registered
removeProcessor('mine'); // returns whether it was registered
resetProcessors(); // restore the built-ins only
```

## Strict mode

`listContent` logs an entry that fails to read (a throwing processor, say) and skips it. In
strict mode it still logs each failure, then throws an `AggregateError` of the entries' errors,
nested pages included, so a build fails instead of silently dropping pages.

```ts
import { listContent, setStrict } from 'markflow-svelte';

await listContent('pages', false, false, { strict: true }); // this call only
setStrict(true); // default for every call without the option; isStrict() reads it
```

## Front matter

Markdown file header allows overriding metadata, either with a `---` delimited YAML block at the
very start of the file:

```md
---
title: Title
created: 2024-01-01
---

Description
```

or with a YAML first paragraph:

```md
# Title

field: value

Description
```

- A first paragraph is frontmatter only when it parses to a YAML mapping whose keys are all
  identifiers starting lowercase (`[a-z_][A-Za-z0-9_-]*`, so `typeName` is fine), and, for a
  one-line paragraph, it is not a single key whose value contains a space and ends with `.`, `!`,
  `?` or `…`. So `Note: this is prose.` and `note: this is prose.` stay paragraphs. A rejected
  paragraph made only of `key: value` lines with a key not starting lowercase logs a warning.
- The first H1 becomes `title` (and is removed unless `keepHeader`) when it is the first
  top-level block after optional frontmatter; an intro paragraph before it means no title. A
  frontmatter `title` wins: the H1 then stays in the output.
- The first non-frontmatter paragraph goes into `description`, unless frontmatter sets one.
- Dates are parsed into `Date`; a frontmatter `created`/`modified` also sets
  `createdTs`/`modifiedTs` (unix seconds). Frontmatter cannot override `slug`, `parts`, `path`,
  `name` or `isFolder`.
- Without frontmatter or git history, `created` is the file's birth time (its mtime where the
  file system has none).
- `readContentCached` re-reads an entry when its mtime, or for a folder its `_index.md` mtime,
  changed.

## Contributing

This project uses [semantic-release](https://semantic-release.gitbook.io/) for automated versioning and publishing. Follow [Conventional Commits](https://www.conventionalcommits.org/):

- `fix: ...` → patch release (1.0.x)
- `feat: ...` → minor release (1.x.0)
- `feat!: ...` or `BREAKING CHANGE:` → major release (x.0.0)
- `docs:`, `chore:`, `refactor:` → no release

Examples:

```
fix: resolve parsing error in meta extraction
feat: add RSS feed generation support
feat!: change processor API signature
```
