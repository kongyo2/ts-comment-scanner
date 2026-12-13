import { docblockPragmas } from "./docblock.js";
import { lastLine, splitLines } from "./lines.js";
import type { CommentKind } from "./types.js";

interface DirectiveRule {
  pattern: RegExp;
  /**
   * Fixed name, or derive it from the match, and from the comment's text
   * where the tool looks beyond what matched — returning undefined rejects
   * the match, for checks a single regex cannot express, and a list reports
   * every directive the match carries (a docblock can hold several pragmas).
   * Defaults to the full matched text.
   */
  name?: string | ((match: RegExpExecArray, text: string) => string | readonly string[] | undefined);
  blockOnly?: boolean;
  /** Only match line comments (e.g. JetBrains suppressions in JS/TS). */
  lineOnly?: boolean;
  /**
   * Only match comments whose text holds no line feed — `//` comments and
   * single-line block comments, the comments CodeQL reads suppressions from.
   */
  singleLine?: boolean;
  /** Match any content line, not just the first (for docblock pragmas). */
  anyLine?: boolean;
  /**
   * Match the content lines joined into one, for label-plus-options directives
   * whose options may continue on later lines, like a block comment opening
   * with `jshint` and `esversion: 6` below it. The label still has to open
   * the comment.
   */
  joinLines?: boolean;
  /**
   * Match against the raw comment text, markers included, for tools that
   * compare the literal source (bun's `// @bun` prefix, Stryker's
   * `^\s?Stryker` on the comment value, JSLint's no-space-after-marker rule).
   */
  rawText?: boolean;
  /**
   * Match against the comment's value — the text between its markers,
   * neither split into lines nor trimmed — for tools that trim the value
   * themselves, so the pattern spells out the whitespace they skip
   * (JavaScript's `\s`, with U+0085 for the Rust and Go tools, whose
   * whitespace takes in the next-line character).
   */
  value?: boolean;
  /**
   * Skip `/**`-opened block comments: the datadog analyzer skips only
   * whitespace before its marker, so a leading `*` defeats it.
   */
  notDocblock?: boolean;
  /**
   * Match content lines verbatim, without stripping JSDoc `*` prefixes, for
   * tools that compare the literal comment value (stylelint takes the first
   * token of the trimmed body, so `/** stylelint-disable *​/` is NOT a
   * command to it).
   */
  keepStars?: boolean;
  /**
   * The match only counts when the comment is the file's first comment, for
   * a tool that reads one docblock at the top of the file (Jest) where
   * another tool reports the same name from anywhere (Vitest) — so the gate
   * belongs to the rule rather than to the name.
   */
  firstCommentOnly?: boolean;
  /**
   * The match also counts behind the parentheses that open the file, where a
   * formatter that drops them before it reads the comments finds the file's
   * leading ones (see DirectivePlacement.pastOpeningParens), for a pragma
   * that counts nowhere else below the header.
   */
  pastOpeningParens?: boolean;
}

// stylelint's configuration commands, compared verbatim (as in its
// `configurationComment.mjs`) once the marker has been cut out of the
// comment's first token.
const STYLELINT_MARKER = "stylelint";
const STYLELINT_COMMANDS: ReadonlySet<string> = new Set(["-disable", "-disable-line", "-disable-next-line", "-enable"]);

/**
 * The stylelint command the comment's first whitespace-delimited token
 * carries, if any. Mirrors `isConfigurationComment`: `String#replace` with a
 * string pattern drops only the FIRST `stylelint` in the token, wherever it
 * sits, and the remainder must equal a command exactly (case-sensitively) —
 * so `-disable` alone, or `-disablestylelint`, is a live command to stylelint
 * while `stylelintstylelint-disable` is not.
 */
function stylelintDirective(token: string): string | undefined {
  const command = token.replace(STYLELINT_MARKER, "");
  return STYLELINT_COMMANDS.has(command) ? `${STYLELINT_MARKER}${command}` : undefined;
}

// The whitespace Rust's `trim_start` takes off a text: JavaScript's, and the next-line character.
const LEADING_BLANKS = /^[\s\u0085]+/;

/**
 * Whether Biome reads what follows the keyword on a suppression line as
 * naming the `format` category (`parse_suppression_line` in its
 * biome_suppression crate): categories that whitespace holds apart, each
 * with a value in parentheses behind it or without one, up to a colon, and a
 * reason behind the colon. Without the colon or the reason the line is no
 * suppression, and neither is one whose categories a whitespace character
 * outside ASCII holds apart: Biome 2.6.10 on rejects it, and the releases
 * before fail on it.
 */
function namesFormatCategory(categories: string): boolean {
  let format = false;
  let line = categories.replace(LEADING_BLANKS, "");
  for (;;) {
    const separator = line.search(/[:(\s\u0085]/);
    if (separator === -1) return false;
    const mark = line[separator] as string;
    format ||= line.slice(0, separator) === "format";
    let rest = line.slice(separator + 1);
    if (mark === ":") return format && rest.replace(LEADING_BLANKS, "") !== "";
    if (mark === "(") {
      // A value needs a category in front of it, and its closing parenthesis.
      const close = rest.indexOf(")");
      if (separator === 0 || close === -1) return false;
      rest = rest.slice(close + 1);
    } else if (mark > "\x7f") {
      return false;
    }
    line = rest.replace(LEADING_BLANKS, "");
  }
}

// What Biome takes off behind its keyword, in this order, each in capitals
// and then in small letters. The last one it finds names the kind.
const BIOME_KINDS = ["-all", "-start", "-end"] as const;

/**
 * The suppression Biome reads from a comment line that opens with its
 * keyword — in any case, and with `_` for the `-`: `/biome[-_]ignore/i`, as
 * `parse_suppression_comment_with_line_prefix` in its biome_suppression
 * crate puts it — given what follows the keyword on the line: the name of
 * its kind, and what follows the kind. Biome then looks that name up in the
 * whole comment, spelled as it is here (`base.find(kind.as_str())`), and
 * reads no suppression from a comment without it. So `BIOME_IGNORE` alone
 * suppresses nothing, and does in a comment that goes on to mention
 * `biome-ignore`.
 */
function biomeSuppression(behindKeyword: string, text: string): { name: string; categories: string } | undefined {
  let kind = "";
  let categories = behindKeyword;
  for (const suffix of BIOME_KINDS) {
    for (const spelling of [suffix.toUpperCase(), suffix]) {
      if (!categories.startsWith(spelling)) continue;
      kind = suffix;
      categories = categories.slice(spelling.length);
    }
  }
  const name = `biome-ignore${kind}`;
  return text.includes(name) ? { name, categories } : undefined;
}

// The comment texts dprint's TypeScript plugin takes for its node pragma: its
// own default, and the one `deno fmt` configures it with.
const DPRINT_IGNORE_MARKERS = ["dprint-ignore", "deno-fmt-ignore"] as const;

/** The names of the node pragmas dprint and `deno fmt` read. */
export const DPRINT_IGNORES: ReadonlySet<string> = new Set(DPRINT_IGNORE_MARKERS);

/**
 * Whether dprint leaves the node after a comment with this value as it is
 * (`text_has_dprint_ignore` in dprint-core): it looks at the first place the
 * marker stands in the text alone, and wants no letter or digit right after
 * it, and none in the byte right before it — which a character outside ASCII
 * never ends in. So `xdprint-ignore` and `dprint-ignoreé` are no pragmas, and
 * neither is a second marker behind one of them, while `édprint-ignore` is
 * one. Checked against dprint 0.65.0 with its TypeScript plugin 0.101.0.
 */
function ignoresForDprint(value: string, marker: string): boolean {
  const at = value.indexOf(marker);
  return (
    at !== -1 &&
    !/[A-Za-z0-9]/.test(value.charAt(at - 1)) &&
    !/^[\p{Alphabetic}\p{N}]/u.test(value.slice(at + marker.length))
  );
}

/**
 * The node pragmas dprint and `deno fmt` read from a comment with this value,
 * the one that stands first in it first: it is the one the comment opens
 * with, where it opens with one, and names the comment.
 */
function dprintIgnoreMarkers(value: string): string[] {
  return DPRINT_IGNORE_MARKERS.filter((marker) => ignoresForDprint(value, marker)).sort(
    (marker, other) => value.indexOf(marker) - value.indexOf(other),
  );
}

// Prettier's FORMAT_PRAGMAS and FORMAT_IGNORE_PRAGMAS (its
// `src/utilities/pragma/pragma.evaluate.js`): the docblock keys that
// --require-pragma looks for and --check-ignore-pragma stops on.
const FORMAT_PRAGMA_KEYS: ReadonlySet<string> = new Set(["format", "prettier", "noformat", "noprettier"]);

// The docblock keys jest-runner reads to pick and configure a file's test environment.
const JEST_DOCBLOCK_KEYS: ReadonlySet<string> = new Set(["jest-environment", "jest-environment-options"]);

// The canonical spelling of each JSX pragma, keyed by its lowercased name.
const JSX_PRAGMAS: ReadonlyMap<string, string> = new Map(
  ["jsx", "jsxFrag", "jsxRuntime", "jsxImportSource", "jsxImportSourceTypes"].map((name) => [
    name.toLowerCase(),
    `@${name}`,
  ]),
);

// typescript-strict-plugin's two pragmas; the capture is the `-ignore` suffix.
const tsStrictName = (match: RegExpExecArray): string => (match[1] === undefined ? "@ts-strict" : "@ts-strict-ignore");

/**
 * The name of a coverage hint, from the tool and the mode its rule captures
 * (one pair per alternative): `<tool>-ignore-<mode>`, except that Node's
 * `ignore next` keeps the plain `node:coverage-ignore`, as the line-counted
 * pragma it is to Node, and its `disable`/`enable` go without `ignore`.
 */
function coverageName(match: RegExpExecArray): string {
  const [tool, mode] = match.slice(1).filter((group) => group !== undefined) as [string, string];
  if (tool !== "node:coverage") return `${tool}-ignore-${mode}`;
  if (mode.endsWith("next")) return "node:coverage-ignore";
  return mode === "disable" || mode === "enable" ? `node:coverage-${mode}` : `node:coverage-ignore-${mode}`;
}

const RULES: DirectiveRule[] = [
  // ESLint and oxlint. ESLint takes the label from the trimmed comment value
  // (`[a-z]+(?:-[a-z]+)*` followed by whitespace or the end) and honours only
  // `eslint-disable-line`/`-next-line` in `//` comments; oxlint reads all four
  // commands, and its own prefix, from comments of either kind, under the
  // same boundary. A JSDoc star in front of the label defeats both, and so
  // does a glued suffix (`eslint-disable-foo`, `eslint-disable:foo`). oxlint
  // trims and splits on Rust's whitespace, which adds U+0085 to what `\s`
  // matches, so a next-line character may stand around the label too, on a
  // line of its own in front of it included — hence the match on the whole
  // value. Bun's linter ports both readings (all labels, U+0085 included, in
  // its oxlint mode), and oxc's React Compiler trims the same way before it
  // looks for a react-hooks rule.
  {
    pattern: /^[\s\u0085]*((?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable))(?=[\s\u0085]|$)/,
    value: true,
    name: (match) => match[1] as string,
  },
  // React Compiler (babel-plugin-react-compiler) skips the functions a
  // suppression of its react-hooks rules covers. It searches every comment
  // value for `eslint-disable-next-line ` or `eslint-disable ` with one of
  // the rules right after that one space, anywhere in the text — JSDoc blocks
  // and mid-text mentions included. Its `eslint-enable` pattern never takes
  // effect: the range is closed in the loop pass that found its
  // `eslint-disable`, before a later comment is read. (The compiler's Rust
  // port and Bun's and oxc's ports only read a value that opens with the
  // suppression, which the rule above already names.)
  {
    pattern: /eslint-(disable(?:-next-line)?) react-hooks\/(?:exhaustive-deps|rules-of-hooks)/,
    rawText: true,
    name: (match) => `eslint-${match[1] as string}`,
  },
  // ESLint's other labels, read from block comments only. ESLint 10 reports
  // `/* eslint-env */` comments as no longer supported, and ESLint 9 warns of
  // them in flat config. The label alone makes a configuration comment:
  // ESLint lists a bare `/* eslint */`, `/* global */` or `/* exported */`
  // with the others and warns of it under noInlineConfig. Same boundary as
  // above.
  { pattern: /^[\s\u0085]*(eslint-env)(?=[\s\u0085]|$)/, blockOnly: true, keepStars: true, name: "eslint-env" },
  // ESLint 8 and 9's eslintrc mode instead find `eslint-env` with a regex over
  // the whole file text, /\/\*\s*eslint-env\s.+?(?:\*\/|$)/gsu, so a
  // `/* eslint-env mocha */` written inside any comment — `// see /*
  // eslint-env mocha */`, or after other text in a block comment — enables
  // the environment as well.
  { pattern: /\/\*\s*eslint-env\s/, rawText: true, name: "eslint-env" },
  { pattern: /^[\s\u0085]*eslint(?=[\s\u0085]|$)/, name: "eslint", blockOnly: true, keepStars: true },
  {
    pattern: /^[\s\u0085]*(globals?|exported)(?=[\s\u0085]|$)/,
    name: (match) => match[1] as string,
    blockOnly: true,
    keepStars: true,
  },
  // TSLint (legacy): tslint:(enable|disable)(-line|-next-line)? ending at a
  // colon, whitespace or the end of the comment value.
  { pattern: /^tslint:(?:enable|disable)(?:-line|-next-line)?(?=:|\s|$)/, keepStars: true },
  // JSHint (legacy): `key: value` options and ignore markers (`jshint
  // esversion: 6`, `jshint ignore:line`) plus `-W###`/`+W###` warning toggles.
  // Requiring those shapes keeps prose like `jshint is unused` ordinary.
  { pattern: /^jshint\s+(?:[A-Za-z$_][\w$]*\s*:|[-+]W\d+\b)/, name: "jshint", joinLines: true },
  // JSCS (legacy) allows whitespace on both sides of the colon (`jscs :
  // enable`), so the name is normalised to the compact form.
  {
    pattern: /^jscs\s*:\s*(disable|enable|ignore)/,
    name: (match) => `jscs:${match[1]}`,
    joinLines: true,
    keepStars: true,
  },
  // JSLint: the directive word must sit immediately after the comment marker
  // with no space (`/*jslint devel*/` works, `/* jslint */` does not) and
  // needs a body, so these match the raw text; `//global` counts too. The
  // whole-line pragmas (`/*jslint-disable*/`, `//jslint-ignore-line`) are
  // exact strings.
  { pattern: /^\/[/*](jslint|property|global)\s+\S/, rawText: true, name: (match) => match[1] as string },
  { pattern: /^\/\*jslint-(disable|enable)\*\/$/, rawText: true, name: (match) => `jslint-${match[1]}` },
  { pattern: /^\/\/jslint-(ignore-line|quiet)$/, rawText: true, name: (match) => `jslint-${match[1]}` },
  // Biome parses every line of a comment (leading `*`s stripped) that opens
  // with `biome-ignore`; `-all` applies only before the file's first token
  // (anything later is rejected as a misplaced top-level suppression).
  {
    pattern: /^biome-ignore(-all|-start|-end)?/,
    name: (match) => `biome-ignore${match[1] ?? ""}`,
    anyLine: true,
  },
  // Biome takes the keyword in any case, and with `_` for its `-`, where the
  // comment spells the name of the suppression's kind out somewhere (see
  // biomeSuppression): the formatter leaves the statement below
  // `// BIOME-IGNORE format: as biome-ignore does` as written. The kind is
  // the last of the suffixes it takes off, so `biome-ignore-all-start` opens
  // a range, in a comment that names `biome-ignore-start` as well. Checked
  // against Biome 2.6.9 and 2.6.11.
  {
    pattern: /^biome[-_]ignore/i,
    name: (match, text) => biomeSuppression(match.input.slice(match[0].length), text)?.name,
    anyLine: true,
  },
  // Biome's formatter drops the parentheses around an expression before it
  // reads the comments (`visit_parenthesized` in its syntax_rewriter.rs). So
  // behind the parentheses that open the file, a `biome-ignore-all` naming
  // the `format` category leads the file's first token to it, and the whole
  // file is left as written — where the linter, which reads the tree as it
  // is written, rejects the same comment as misplaced. Checked against Biome
  // 2.6.9 and 2.6.11.
  {
    pattern: /^biome[-_]ignore/i,
    name: (match, text) => {
      const suppression = biomeSuppression(match.input.slice(match[0].length), text);
      const fileWide = suppression?.name === "biome-ignore-all" && namesFormatCategory(suppression.categories);
      return fileWide ? "biome-ignore-all" : undefined;
    },
    anyLine: true,
    pastOpeningParens: true,
  },
  // Rome (Biome's predecessor) used the same line-by-line parser: a
  // case-insensitive keyword with `-` or `_`, then categories (`lint`,
  // `lint/<group>/<rule>`, `format`, `parse`, ...) and a mandatory colon —
  // without the colon Rome reported a parse diagnostic and the suppression
  // stayed inert.
  {
    pattern:
      /^rome[-_]ignore\s*(?:(?:lint(?:\/[A-Za-z0-9]+){0,2}|parse(?:\/[A-Za-z0-9]+)?|format|organizeImports)(?:\([^)]*\))?\s*)+:/i,
    name: "rome-ignore",
    anyLine: true,
  },
  // ast-grep (`is_suppression_comment` in its `combined.rs`) reads a comment
  // holding `ast-grep-ignore` as a suppression: anywhere in the text up to
  // 0.45.2, and since 0.45.3 only where its first alphabetic character starts
  // the marker, so that a word in front makes it prose. `: rule-id, ...`
  // limits it to the rules named. What it covers depends on where it stands
  // (see astgrep.ts), whatever directive names the comment.
  { pattern: /ast-grep-ignore/, rawText: true, name: "ast-grep-ignore" },
  // Deno. deno_lint compares the first whitespace-delimited token of the
  // trimmed comment text with the directive, so a JSDoc star in front defeats
  // it; `deno-lint-ignore` may be a block comment (the only form inside JSX
  // children), the file form only a line comment in the header. The coverage
  // directives are line comments compared the same way, and
  // `deno-coverage-ignore-file` only counts as the file's first comment.
  { pattern: /^deno-lint-ignore(?=\s|$)/, keepStars: true },
  { pattern: /^deno-(?:lint-ignore-file|coverage-ignore(?:-file|-start|-stop)?)(?=\s|$)/, lineOnly: true },
  // Deno type directives. deno_graph matches them case-insensitively at the
  // start of the comment text; `@deno-types` accepts a bare specifier, the
  // newer names require quotes. A JSDoc star in front defeats them.
  { pattern: /^@deno-types\s*=\s*(?:["'][^"']+["']|\S+)/i, keepStars: true, name: "@deno-types" },
  { pattern: /^@ts-types\s*=\s*["'][^"']+["']/i, keepStars: true, name: "@ts-types" },
  { pattern: /^@ts-self-types\s*=\s*["'][^"']+["']/i, keepStars: true, name: "@ts-self-types" },
  // stylelint. A configuration comment is recognised from the first
  // whitespace-delimited token of the trimmed comment body alone (see
  // stylelintDirective), so a glued rule list, a suffix, prose before the
  // marker or a different case leave the comment inert — as does a JSDoc star
  // after `/**`, which postcss keeps as comment text (hence keepStars). `//`
  // comments count too: postcss-scss and postcss-less hand stylelint the same
  // trimmed text. Verified against stylelint 17.16 and 18.1. A project-specific
  // `configurationComment` prefix cannot be known here, so only the default
  // marker is matched.
  { pattern: /^\S+/, keepStars: true, name: (match) => stylelintDirective(match[0]) },
  // Formatter suppressions (prettier, and oxfmt, which honours both markers).
  // Prettier's isPrettierIgnoreComment compares `comment.value.trim()` with
  // the exact string, for line and block comments alike, and oxfmt's
  // `is_suppression_marker` compares the value trimmed of Rust's whitespace,
  // which takes in U+0085 — so the marker must be the whole value:
  // hyphenated lookalikes (`oxfmt-ignore-more`) and prose stay ordinary, and
  // so do `prettier-ignore-start`/`-end`, which prettier only reads in
  // Markdown. The literal comparison also means a JSDoc `*` before the marker
  // (`/** prettier-ignore *​/`) leaves the comment ordinary.
  { pattern: /^[\s\u0085]*prettier-ignore[\s\u0085]*$/, value: true, name: "prettier-ignore" },
  { pattern: /^[\s\u0085]*oxfmt-ignore[\s\u0085]*$/, value: true, name: "oxfmt-ignore" },
  // dprint, and `deno fmt`, which runs dprint's TypeScript plugin with
  // `deno-fmt-ignore`/`deno-fmt-ignore-file` as its comment texts. The file
  // pragma is a starts-with check on the file's leading comments, after only
  // spaces in a `//` comment and any whitespace in a block one, so a tab or a
  // `/**` docblock star defeats it. The node pragma is a substring bounded by
  // non-alphanumerics anywhere in the comment (see ignoresForDprint), so a
  // reason may follow — and below the header a stray file pragma still counts
  // as one.
  {
    pattern: /^\/(?:\/ *|\*\s*)(dprint|deno-fmt)-ignore-file/,
    rawText: true,
    name: (match) => `${match[1] as string}-ignore-file`,
  },
  {
    pattern: /(?:dprint|deno-fmt)-ignore/,
    value: true,
    name: (match) => dprintIgnoreMarkers(match.input),
  },
  // Prettier pragma mode (--require-pragma / --check-ignore-pragma). Prettier
  // reads the pragmas through jest-docblock (its `src/language-js/pragma.js`):
  // only the file's first block comment counts, and a pragma is a key that
  // opens a line of the docblock, so `@prettier-plugin` is a different key and
  // stays ordinary. The port in docblock.ts carries jest-docblock's exact
  // line-shape rules (spaces only before the gutter star and the `@`).
  {
    pattern: /^\/\*/,
    rawText: true,
    blockOnly: true,
    name: (match) =>
      docblockPragmas(match.input)
        .filter((key) => FORMAT_PRAGMA_KEYS.has(key))
        .map((key) => `@${key}`),
  },
  // JSDoc type casts. Prettier's isTypeCastComment takes any `/**` docblock
  // whose value matches /@(?:type|satisfies)\b/ and keeps the parentheses of
  // the expression that follows it (`/** @type {Foo} *​/ (bar)`), the cast
  // tsc itself honours in JavaScript. A `/*` comment or `@typedef` is not one.
  { pattern: /^\/\*\*[^]*?@(type|satisfies)\b/, rawText: true, blockOnly: true, name: (match) => `@${match[1]}` },
  // Import sorting. prettier-plugin-organize-imports skips a file whose text
  // contains `// organize-imports-ignore` or `// tslint:disable:ordered-imports`
  // (single space included, so it matches the raw comment text);
  // @trivago/prettier-plugin-sort-imports, and Bun's port of it, skip one
  // whose leading or import comments start with `sort-imports-ignore` once
  // leading whitespace is trimmed.
  {
    pattern: /\/\/ (?:organize-imports-ignore|tslint:disable:ordered-imports)/,
    rawText: true,
    name: "organize-imports-ignore",
  },
  { pattern: /^sort-imports-ignore/, keepStars: true, name: "sort-imports-ignore" },
  // js-beautify (legacy): exact-shape block comments with single spaces; only
  // the ignore/preserve pairs have an effect. The comment ending an ignored
  // range is searched with `\s` instead, so any one whitespace character
  // separates its words.
  {
    pattern: /^\/\*(?: beautify(?: (?:ignore|preserve):(?:start|end))+ |\sbeautify\signore:end\s)\*\/$/,
    rawText: true,
    blockOnly: true,
    name: "beautify",
  },
  // Coverage hints, named for the tool and the mode (see coverageName) so
  // that consumers can tell the next-node hints (`next`, `if`, `else`) from
  // the file and range ones. Each coverage tool reads them its own way, and
  // a comment counts when one of them reads it. Comments in this file must
  // never open with a hint, nor spell a range hint or a hint with a count
  // out on any line: Vitest's v8 provider would read them here too and
  // change this file's coverage.
  //
  // ast-v8-to-istanbul (Vitest's v8 provider) cuts `/**` or `/*`, then a
  // `//`, off the comment and wants the tool, `ignore` and a mode at the
  // start of what is left, with any whitespace between, line breaks
  // included; a JSDoc star in front of the hint on a later line defeats it.
  {
    pattern: /^\/(?:\/|\*\*?(?:\/\/)?)\s*(istanbul|[cv]8|node:coverage)\s+ignore\s+(if|else|next|file)(?=\W|$)/,
    rawText: true,
    name: coverageName,
  },
  // istanbul-lib-instrument (nyc, babel-plugin-istanbul, Vitest's istanbul
  // provider) matches the comment value the same way but cuts no JSDoc star;
  // its swc port, swc-plugin-coverage-instrument, takes Rust's whitespace,
  // U+0085 included.
  {
    pattern: /^[\s\u0085]*(istanbul)[\s\u0085]+ignore[\s\u0085]+(if|else|next|file)(?=\W|$)/,
    value: true,
    name: coverageName,
  },
  // monocart-coverage-reports trims the value and wants `v8 ignore` or
  // `c8 ignore`, one space between, then a mode as the prefix of what
  // follows past any whitespace, so `nextLine` is `next` and `stopwatch` a
  // range hint; after `node:coverage`, `disable`, `enable` or `ignore next`.
  {
    pattern: /^\/[/*]\s*(?:([cv]8) ignore\s*(next|start|stop)|(node:coverage)\s*(disable|enable|ignore next))/,
    rawText: true,
    name: coverageName,
  },
  // c8 (v8-to-istanbul) and Node's test runner search every line for the
  // block comment with single spaces in it, so it counts inside another
  // comment too: `foo(); // see /* c8 ... */` exempts the call's line.
  {
    pattern:
      /\/\* (?:([cv]8|node:coverage) ignore (next)|([cv]8) ignore (start|stop)|(node:coverage) (disable|enable))/,
    rawText: true,
    name: coverageName,
  },
  // ast-v8-to-istanbul and Vitest's istanbul provider find the ranges with a
  // text search over every line, after any other text, and split the lines
  // at `\n` alone, so a lone CR or U+2028 can stand between the words. The
  // istanbul provider wants no boundary after the mode: `startup` opens a
  // range to it.
  {
    pattern:
      /(?:(istanbul)(?:[^\S\r\n]|\r(?!\n))+ignore(?:[^\S\r\n]|\r(?!\n))+(start|stop)|([cv]8|node:coverage)(?:[^\S\r\n]|\r(?!\n))+ignore(?:[^\S\r\n]|\r(?!\n))+(start|stop)(?=\W|$))/,
    rawText: true,
    name: coverageName,
  },
  // From 1.1.0 on, ast-v8-to-istanbul finds an `ignore next` hint with a
  // count the same way, after any other text on a line, and leaves the nodes
  // that start on the hint's line or on one of that many lines below it out
  // of the report (see countedHints in coverage.ts). So a hint with a count
  // that follows other words is one to it, and so is an istanbul one, whose
  // count no other tool reads.
  {
    pattern:
      /(istanbul|[cv]8|node:coverage)(?:[^\S\r\n]|\r(?!\n))+ignore(?:[^\S\r\n]|\r(?!\n))+(next)(?:[^\S\r\n]|\r(?!\n))+\d+(?=\W|$)/,
    rawText: true,
    name: coverageName,
  },
  // type-coverage: substring match in any comment. There is no ignore-file
  // comment — file-level ignores are a CLI option only.
  {
    pattern: /type-coverage:ignore-(next-line|line)/,
    name: (match) => `type-coverage:ignore-${match[1]}`,
    anyLine: true,
  },
  // StrykerJS mutation testing. The instrumenter runs
  // /^\s?Stryker (disable|restore)(?: (next-line))? ([a-zA-Z, ]+)/ against the
  // raw comment value: at most one space before `Stryker`, single literal
  // spaces, and a mandatory mutator list (`all` or names, which may itself
  // open with blanks or a comma) — hence the rawText match.
  {
    pattern: /^\/[/*]\s?Stryker (disable|restore)( next-line)? [a-zA-Z, ]/,
    rawText: true,
    name: (match) => `stryker-${match[1]}${match[2] === undefined ? "" : "-next-line"}`,
  },
  // ts-prune: substring of the closest leading comment above an export.
  { pattern: /ts-prune-ignore-next/, name: "ts-prune-ignore-next", anyLine: true },
  // typescript-strict-plugin. Its CLI splits `//` lines on spaces and compares
  // the tokens, so the pragma may sit anywhere on such a line; its IDE plugin
  // finds it with tsc's TODO-comment scan instead — case-insensitively, right
  // after the comment opener or a line's leading stars, and followed by
  // anything but an ASCII letter or digit (`@ts-strict-ignore: legacy`).
  { pattern: /(?:^|\s)@ts-strict(-ignore)?(?=\s|$)/, name: tsStrictName, anyLine: true },
  { pattern: /(?:^[\s*]*|\/\/+\s*|\/\*+\s*)@ts-strict(-ignore)?(?![A-Za-z0-9])/im, rawText: true, name: tsStrictName },
  // tsc's stripInternal leaves a declaration out of the emitted .d.ts when
  // one of its leading comments contains `@internal` — a bare substring
  // check on the raw comment text, of either kind (`hasInternalAnnotation`
  // in tsc 6's declarations transformer and in tsc 7's port alike). knip
  // also skips exports tagged `@internal` in production mode.
  { pattern: /@internal/, rawText: true, name: "@internal" },
  // Flow. The pragmas live in the file's leading comments. Prettier's babel
  // parser switches to Flow syntax when /@(?:no)?flow\b/ matches anywhere in
  // the text before the first token (isFlowFile in its parse/babel.js), so
  // `foo@flow.com` or `@flow-strict` in a header comment is live to it; Flow's
  // own tokenised pragma (`@flow` as a whole word) is a subset of that.
  // Suppressions must open the comment and take an optional [error-code]
  // (Flow now requires one; older releases did not); all four historical
  // suppressors are recognised ($FlowIssue/$FlowIgnore stopped working in
  // Flow 0.281 but still gate older setups). flowlint takes rule:severity
  // pairs.
  {
    pattern: /@(no)?flow\b/,
    name: (match) => (match[1] === undefined ? "@flow" : "@noflow"),
    anyLine: true,
  },
  {
    pattern: /^\$Flow(FixMe|ExpectedError|Issue|Ignore)(?:\[[a-z-]+\])?(?![\w-])/,
    name: (match) => `$Flow${match[1]}`,
  },
  // React Compiler also skips a component under a Flow suppression of its
  // `react-rule-*` errors, found anywhere in a comment. After `FlowFixMe`,
  // babel-plugin-react-compiler takes `\w*`, and oxc's Rust port (in
  // oxc-transform-react) any letter or digit, non-ASCII ones included
  // (`char::is_alphanumeric`).
  {
    pattern: /\$(?:(FlowFixMe)[\p{Alphabetic}\p{N}_]*|(FlowExpectedError|FlowIssue))\[react-rule/u,
    rawText: true,
    name: (match) => `$${match[1] ?? match[2]}`,
  },
  {
    pattern: /^flowlint(-line|-next-line)?\s+[a-z][a-z-]*\s*:\s*(?:off|warn|error)/,
    name: (match) => `flowlint${match[1] ?? ""}`,
    joinLines: true,
  },
  // Bundlers. webpack's gate regex requires the colon to follow the key
  // immediately and evaluates the body as an object literal, which JSDoc
  // stars break. Turbopack reads the whole comment as one `key: value` pair
  // instead, split at its first colon and trimmed of Rust's whitespace,
  // which takes in U+0085 — so blanks and line breaks may stand before the
  // colon — and honours webpackIgnore and webpackExports as well as its own
  // keys.
  { pattern: /^webpack[A-Z][A-Za-z]+:/, name: "webpack-magic-comment", keepStars: true },
  {
    pattern: /^[\s\u0085]*(?:turbopack[A-Z][A-Za-z]+|webpack(?:Ignore|Exports))[\s\u0085]*:/,
    value: true,
    name: "turbopack-magic-comment",
  },
  // Rspack reads block comments only, and has found the keys three ways. 1.x
  // pulls `webpack<Name>: value` pairs out of the text wherever they stand —
  // glued to other words, behind prose or JSDoc stars — with any whitespace
  // before the colon, U+0085 included. 2.0 parses the whole comment as an
  // object literal, so a key may be quoted. Since 2.1 the `rspack` prefix
  // works too (`rspackChunkName`, `rspackIgnore`), and the text is parsed
  // from the first key, quoted or not, that no word character (Rust's
  // Unicode `\w`) precedes. The value is not checked: Rspack 2 leaves a
  // `new URL()` alone when its ignore key holds anything but a boolean.
  {
    pattern:
      /webpack[A-Z][A-Za-z]+[\s\u0085]*:|(?<![\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control}])(?:rspack[A-Z][A-Za-z]+|(["'])(?:webpack|rspack)[A-Z][A-Za-z]+\1)[\s\u0085]*:/u,
    rawText: true,
    blockOnly: true,
    name: "rspack-magic-comment",
  },
  // Vite tests the source of an `import()` call (or of a `new URL()` or
  // worker argument) against /\/\*\s*@vite-ignore\s*\*\// (hasViteIgnoreRE
  // in importAnalysis), so the block comment counts inside another comment
  // too (`// see /* @vite-ignore *​/`). Rolldown, which Vite 8 builds with,
  // leaves an import unbundled when a comment inside it opens with `@vite`
  // after ASCII whitespace (oxc's `is_vite`), line comments and trailing
  // words included (`// @vite-ignore`, `/* @vite-ignore: computed *​/`).
  // Only `@vite-ignore` itself is taken from that reading, so comments that
  // open by naming an `@vitejs/` or `@vitest/` package stay ordinary.
  { pattern: /\/\*\s*@vite-ignore\s*\*\//, rawText: true, name: "@vite-ignore" },
  { pattern: /^[ \t\n\f\r]*@vite-ignore/, value: true, name: "@vite-ignore" },
  // Terser/Rollup annotations: a bare substring search over any comment kind,
  // so leading or trailing words keep the annotation active.
  { pattern: /[#@]__(?:PURE|NO_SIDE_EFFECTS|INLINE|NOINLINE|KEY|MANGLE_PROP)__/, anyLine: true },
  // Million.js: substring of the leading comments of a component; the skip
  // annotations are compared with the whole trimmed comment value.
  { pattern: /million-ignore/, name: "million-ignore", anyLine: true },
  {
    pattern: /^@million (jsx-)?skip$/,
    joinLines: true,
    keepStars: true,
    name: (match) => (match[1] === undefined ? "@million-skip" : "@million-jsx-skip"),
  },
  // Nx project graph: substring; the comment has to end on the line right
  // above the import it hides.
  { pattern: /nx-ignore-next-line/, name: "nx-ignore-next-line", anyLine: true },
  // UnoCSS: include/ignore (and the language server's ide-include) are raw
  // whole-file substring checks; the skip markers must be their own comment.
  {
    pattern: /@unocss-(include|ignore|ide-include)/,
    name: (match) => `@unocss-${match[1]}`,
    anyLine: true,
  },
  { pattern: /^@unocss-skip-(start|end)\b/, name: (match) => `@unocss-skip-${match[1]}` },
  // Next.js codemod markers: `next build` fails while an unresolved
  // @next-codemod-error comment is attached to the call.
  { pattern: /@next-codemod-(error|ignore)/, name: (match) => `@next-codemod-${match[1]}`, anyLine: true },
  // Bun: the runtime treats a file whose first line, or whose line right after
  // a `#!` line, starts with the literal bytes `// @bun` (optionally followed
  // by flags like `@bytecode`) as already transpiled.
  { pattern: /^\/\/ @bun/, rawText: true, lineOnly: true, name: "@bun" },
  // React Fast Refresh / solid-refresh. react-refresh looks for the
  // substring `@refresh reset` in any comment; solid-refresh requires its
  // pragma to be the entire trimmed comment value.
  {
    pattern: /^@refresh (skip|reload|jsx-skip)$/,
    joinLines: true,
    keepStars: true,
    name: (match) => `@refresh-${match[1]}`,
  },
  { pattern: /@refresh reset/, name: "@refresh-reset", anyLine: true },
  // Embedded-language tag comments: prettier formats the following template
  // literal when the whole comment is `GraphQL` (graphql-tag-pluck compares
  // the trimmed value case-insensitively) or `HTML` (prettier's exact ` HTML `
  // value).
  { pattern: /^graphql$/i, joinLines: true, keepStars: true, name: "GraphQL" },
  { pattern: /^\/\* HTML \*\/$/, rawText: true, blockOnly: true, name: "HTML" },
  // Source maps (`//# sourceMappingURL=`, legacy `//@`, and the block form).
  // deno_graph matches the name in any case and allows blanks around the `=`.
  {
    pattern: /^[#@]\s*(source(?:Mapping)?URL)\s*=/i,
    name: (match) => ((match[1] as string).toLowerCase() === "sourceurl" ? "sourceURL" : "sourceMappingURL"),
  },
  // JSX pragmas. esbuild and Bun look at every `@` of every comment, Babel at
  // every comment line (its TypeScript plugin anywhere in the text), and the
  // oxc transformer at the leading comments — line comments included, all
  // case-sensitive, all needing whitespace and an argument after the name.
  // tsc lowercases the name of a block-comment pragma, and deno_graph matches
  // `@jsxImportSource(Types)` block comments in any case, so block comments
  // also match case-insensitively.
  {
    pattern: /@(jsx(?:Frag|Runtime|ImportSource)?)\s+\S/,
    joinLines: true,
    name: (match) => `@${match[1] as string}`,
  },
  {
    pattern: /@(jsx(?:frag|runtime|importsource(?:types)?)?)\s+\S/i,
    blockOnly: true,
    joinLines: true,
    name: (match) => JSX_PRAGMAS.get((match[1] as string).toLowerCase()),
  },
  // Test runners. Jest reads these from the file's leading docblock, but
  // Vitest (which also honours the @jest- spellings) matches the pragma with
  // a bare regex over the whole file (detectCodeBlock in its
  // test-helpers.ts), so any comment kind and position can be active, and the
  // whitespace after the tag runs onto later lines of a block comment, which
  // may hold the value on a line of its own. The environment is `[\w-]+` up
  // to a word boundary, so it holds a word character; the options are
  // whatever follows on that line, parsed as JSON. A JSDoc star there fails
  // the whole run, and a bare `/* …-options */` counts too: only the first
  // match is read, so it hides any later options.
  {
    pattern: /@((?:jest|vitest)-environment)\s+[\w-]*\w/,
    rawText: true,
    name: (match) => `@${match[1]}`,
  },
  {
    pattern: /@((?:jest|vitest)-environment-options)\s+./,
    rawText: true,
    name: (match) => `@${match[1]}`,
  },
  // Jest itself reads the two @jest- pragmas from the docblock opening the
  // file, through jest-docblock (`docblock.parse(docblock.extract(source))`
  // in jest-runner), and takes whatever value follows the key: a scoped
  // package (`@edge-runtime/jest-environment`) or a path (`./env.js`), which
  // Vitest's `[\w-]+` value never matches.
  {
    pattern: /^\/\*/,
    rawText: true,
    blockOnly: true,
    firstCommentOnly: true,
    name: (match) =>
      docblockPragmas(match.input)
        .filter((key) => JEST_DOCBLOCK_KEYS.has(key))
        .map((key) => `@${key}`),
  },
  // Vitest module tags: /(\/\/|\*)\s*@module-tag\s+([\w\-/]+)\b/ over the
  // whole file, so the tag has to follow a `//` or a `*` — any of the
  // comment's — with only whitespace between.
  { pattern: /(?:\/\/|\*)\s*@module-tag\s+[\w/-]*\w/, rawText: true, name: "@module-tag" },
  // Vitest runs a file that its `includeSource` globs match as a test file
  // when the text holds `import.meta.vitest` anywhere, comments included
  // (isInSourceTestCode in its globProjectFiles.ts): deleting the only
  // mention drops the file, and the tests it registers, from the run.
  { pattern: /import\.meta\.vitest/, rawText: true, name: "import.meta.vitest" },
  // SonarQube/SonarCloud (SonarJS): the comment value, minus ONE leading `*`,
  // trimmed, has to START with NOSONAR, case-insensitively; any suffix keeps
  // it active. A star-prefixed line inside a block comment does not count.
  { pattern: /^\/[/*]\*?\s*NOSONAR/i, rawText: true, name: "NOSONAR" },
  // Semgrep: ` nosemgrep`/` nosem` (case-insensitive) on the finding line or
  // standalone above it, with optional `:`/`=` rule ids. Semgrep itself needs
  // no trailing boundary; the lookahead just keeps words like `nosemantic`
  // ordinary.
  { pattern: /(?:^|\s)nosem(?:grep)?(?![\w-])/i, name: "nosemgrep", anyLine: true },
  // CodeQL / LGTM alert suppressions: the JavaScript AlertSuppression query
  // reads every comment whose text holds no line feed — `//` comments and
  // single-line block comments alike. `lgtm[...]` matches anywhere in the
  // text; bare `lgtm` only at its start or after a `;`; `codeql[...]` requires
  // the bracketed query id.
  { pattern: /\blgtm\s*\[[^\]]*\]/i, rawText: true, singleLine: true, name: "lgtm" },
  { pattern: /(?:^\/[/*]|;)\s*lgtm(?!\w)(?!\s*\[)/i, rawText: true, singleLine: true, name: "lgtm" },
  { pattern: /\bcodeql\s*\[[^\]]*\]/i, rawText: true, singleLine: true, name: "codeql" },
  // DeepSource: bare `skipcq` or `skipcq: CODE1, CODE2`, on the flagged line
  // or standalone above it (it may trail other comment text).
  { pattern: /\bskipcq(?![\w-])/, name: "skipcq", anyLine: true },
  // Snyk Code (DeepCode, legacy): `deepcode ignore RuleId: reason`, with a
  // `file ` prefix for the file-wide form.
  { pattern: /^(?:file\s+)?deepcode\s+ignore\b/, name: "deepcode-ignore" },
  // Datadog static analysis: the keyword must directly follow the comment
  // opener (whitespace aside); a `/**` star defeats it. Applies to the next
  // line, or the whole file from line 1.
  { pattern: /^(no-dd-sa|datadog-disable)/, notDocblock: true, name: (match) => match[1] as string },
  // Secret scanners: raw substring checks on the finding line.
  { pattern: /gitleaks:allow/, name: "gitleaks:allow", anyLine: true },
  { pattern: /trufflehog:ignore/, name: "trufflehog:ignore", anyLine: true },
  // detect-secrets: `pragma: allowlist secret` (legacy `whitelist`) on the
  // finding line, or the nextline form standing alone above it.
  { pattern: /^pragma: ?allowlist[ -]nextline[ -]secret/, name: "pragma-allowlist-nextline-secret" },
  { pattern: /^pragma: ?(?:allow|white)list[ -]secret/, name: "pragma-allowlist-secret" },
  // cspell in-document directives: `\b(?:spell-?checker|c?spell)::?` (yes,
  // bare `spell:` counts) anywhere in the text, case-insensitive, followed by
  // one of the known directive verbs. Names are normalised to `cspell:<verb>`.
  {
    pattern:
      /\b(?:c?spell|spell-?checker)::?\s*(disable(?:-line|-next(?:-line)?)?|enable|ignore(?:-?words?)?|words?|(?:flag|forbid)(?:-?words?)?|ignore_?reg_?exp|include_?reg_?exp|dictionar(?:y|ies)|locale?|language|(?:enable|disable)(?:allow)?compoundwords|(?:enable|disable)casesensitive)\b(?!-)/i,
    name: (match) => `cspell:${(match[1] as string).toLowerCase()}`,
    anyLine: true,
  },
  // cspell's legacy emacs-style word list (case-sensitive, colon optional).
  { pattern: /\bLocalWords(?::|\s+\S)/, name: "LocalWords", anyLine: true },
  // codespell: the tag must follow a punctuation character (the comment
  // marker itself at line starts), with any whitespace between.
  {
    pattern: /(?:^|[^\w\s]\s*)codespell:ignore(?:(-next-line)\b|(?![\w-]))/,
    name: (match) => `codespell:ignore${match[1] ?? ""}`,
    anyLine: true,
  },
  // JetBrains IDEs. `noinspection` suppressions are line comments in JS/TS
  // (`//\s*noinspection\s+ids`, or `//file:noinspection` for the whole file)
  // and take comma-separated inspection ids; editor-fold markers are
  // substring checks; a `language=` comment injects a language into the
  // literal that follows.
  { pattern: /^\/\/(?:file:)?\s*noinspection\s+[\w.-]+/, rawText: true, lineOnly: true, name: "noinspection" },
  {
    pattern: /<(\/?)editor-fold/,
    name: (match) => (match[1] === "/" ? "editor-fold-end" : "editor-fold"),
    anyLine: true,
  },
  { pattern: /^language=\S/, name: "language-injection" },
  // ReSharper/Rider suppressions (`ReSharper disable once RuleName`, ...).
  { pattern: /^ReSharper (disable|restore)\b/, lineOnly: true, name: (match) => `resharper-${match[1]}` },
  // Editor folding regions: VS Code folds `// #region` and `// region`
  // comments (`^\s*//\s*#?region\b`), IntelliJ any comment that opens with
  // marker characters, blanks and `region` (`[/*#-]*\s*region.*`).
  { pattern: /^[/*#-]*\s*#?(region|endregion)\b/, rawText: true, name: (match) => `#${match[1] as string}` },
  // ESLint's no-fallthrough (in eslint:recommended) accepts a case that falls
  // through when the last comment before the next case matches
  // /falls?\s?through/iu anywhere in its value (unless the value is an ESLint
  // directive); oxlint's port and JSHint's `/* falls through */` accept
  // narrower forms of the same words, and deno_lint any comment there holding
  // `fallthrough`, `falls through` or `fall through`, directives included.
  // ESLint's and oxlint's default-case, and typescript-eslint's
  // switch-exhaustiveness-check (and tsgolint's port of it), accept a final
  // comment that is exactly `no default`, in any case — trimmed of Rust's or
  // Go's whitespace, U+0085 included, by oxlint and tsgolint. Both only count
  // in front of the code those rules read them before (see
  // SWITCH_CLAUSE_SLOTS), so the same words elsewhere are prose.
  { pattern: /falls?\s?through/iu, rawText: true, name: "fallthrough" },
  {
    pattern: /^\/(?:\/[\s\u0085]*no default[\s\u0085]*|\*[\s\u0085]*no default[\s\u0085]*\*\/)$/iu,
    rawText: true,
    name: "no-default",
  },
];

// tsc 6 (the JavaScript compiler) reads triple-slash directives with
// tripleSlashXMLCommentStartRegEx: the directive name (matched
// case-insensitively) must be followed by whitespace and the tag has to close
// with `/>`, and the AMD directives additionally need their mandatory quoted
// argument, or the pragma is dropped altogether. tsc 7 (the Go port) has no
// AMD directives left and reads `reference` as a name of letters and hyphens
// that needs neither: `/// <reference types="node">` is a live type reference
// to it, and a bare `/// <reference>` a directive it rejects (TS1084).
const TRIPLE_SLASH = /^\/\/\/\s*<(reference|amd-dependency|amd-module)\s.*?\/>/i;
const TRIPLE_SLASH_REQUIRED_ARGUMENT: Readonly<Record<string, RegExp>> = {
  "amd-dependency": /\spath\s*=\s*(?:'[^']*'|"[^"]*")/i,
  "amd-module": /\sname\s*=\s*(?:'[^']*'|"[^"]*")/i,
};
const TS7_TRIPLE_SLASH_REFERENCE = /^\/\/\/[ \t]*<reference(?![A-Za-z-])/i;

/** The canonical triple-slash directive name the line comment carries, if either tsc would honour it. */
function tripleSlashDirective(text: string): string | undefined {
  const match = TRIPLE_SLASH.exec(text);
  if (match) {
    const name = (match[1] as string).toLowerCase();
    const requiredArgument = TRIPLE_SLASH_REQUIRED_ARGUMENT[name];
    if (requiredArgument === undefined || requiredArgument.test(text)) return `triple-slash-${name}`;
  }
  return TS7_TRIPLE_SLASH_REFERENCE.test(text) ? "triple-slash-reference" : undefined;
}

/**
 * Where a comment sits in its file, for directives that are only honoured in
 * particular positions. Omitting the placement treats every position as
 * valid, which matches how a lone comment string is best interpreted.
 */
export interface DirectivePlacement {
  /** The comment starts before the file's first token. */
  header: boolean;
  /** The comment is the file's first comment, preceded only by whitespace (or a shebang). */
  firstComment: boolean;
  /**
   * The comment starts where Bun looks for its `// @bun` marker: the very
   * first character of the file, or the first character after the line break
   * that ends a leading `#!` line (see bunMarkerOffset).
   */
  fileStart: boolean;
  /**
   * The comment starts behind nothing but the parentheses that open the file
   * and that Biome's formatter drops before it reads the comments: in front
   * of the first token of the file as that formatter prints it, where it
   * reads a file-wide suppression (see startPastDroppedParens). Left out, the
   * comment is assumed not to.
   */
  pastOpeningParens?: boolean;
  /**
   * The comment sits where ast-grep's suppression comment applies to the
   * whole file: it opens tree-sitter's first row (nothing but whitespace
   * before it) and whatever follows it starts two or more rows further down,
   * or nothing does (see isFileWidePosition). Left out, the comment is
   * assumed not to.
   */
  fileWide?: boolean;
  /**
   * The comment sits where a linter reads a switch fall-through comment
   * (`// falls through`): in front of a `case` or `default` clause other than
   * the first (ESLint, oxlint and deno_lint), or in front of the closing brace
   * of a block that ends a clause another clause follows (the comment inside
   * `case 0: { a(); // falls through }`). Left out, nextToken decides.
   */
  fallthroughSlot?: boolean;
  /**
   * The comment sits where `default-case` reads its `// no default` comment in
   * a switch without a default clause: after its last clause, in front of the
   * switch's closing brace (ESLint), or anywhere from that clause's start on
   * (oxlint). Left out, nextToken decides.
   */
  noDefaultSlot?: boolean;
  /**
   * The comment sits inside a block that holds no statements — a function
   * body, a class static block, any other `{}` block — or inside a `switch`
   * with no clauses. The linters' empty-block rules count any comment there as
   * the block's content and leave the block unreported (see EMPTY_BLOCK). In
   * an empty class static block, the stretch between `static` and the opening
   * brace counts too: oxlint's no-empty-static-block reads its comments from
   * the keyword on. Left out, the comment is assumed not to.
   */
  emptyBlock?: boolean;
  /**
   * The file holds no code: nothing but empty statements, blocks holding only
   * those, and a directive prologue (`"use strict";`). The no-empty-file
   * rules of oxlint and eslint-plugin-unicorn report such a file unless one
   * of its line comments opens with `///` (see EMPTY_FILE). Left out, the
   * file is assumed to hold code.
   */
  emptyFile?: boolean;
  /**
   * The token that follows the comment past any further comments (`case`,
   * `}`, an identifier, ...), or `""` when only comments follow: a coarser
   * stand-in for the switch slots above, used when they are left out, where
   * the fall-through and default-case comments count only in front of
   * `case`, `default` or `}`. Left out too, any position is assumed.
   */
  nextToken?: string;
  /**
   * The JSDoc tags tsc reads in the comment (`@typedef`, `@param`, `@returns`,
   * `@template`, ...), which it does in a JavaScript file where the comment
   * is the JSDoc of a node: with `checkJs` they are the file's type
   * annotations, and deleting one changes what the file means to the
   * compiler. Each is a directive under its own name. Left out, the comment
   * is assumed to hold none: in a TypeScript file tsc reads no types from
   * JSDoc.
   */
  jsDoc?: readonly string[];
}

const ANY_PLACEMENT: DirectivePlacement = { header: true, firstComment: true, fileStart: true };

/**
 * The offset at which Bun reads its `// @bun` marker (`has_bun_pragma` in its
 * parser): the start of the text, or, when the text opens with a `#!` line,
 * the character after that line's first `\n` — -1 when the shebang line is
 * the whole text, leaving no place for the marker.
 */
export function bunMarkerOffset(text: string): number {
  if (!text.startsWith("#!")) return 0;
  const lineFeed = text.indexOf("\n");
  return lineFeed === -1 ? -1 : lineFeed + 1;
}

// File-wide pragmas (check pragmas, triple-slash directives, Flow/JSLint
// header pragmas, Biome's top-level suppression, Deno's lint file pragma,
// dprint/deno fmt file pragmas and @ts-self-types) only count before the first
// token; anywhere later the tools treat them as ordinary text — or, for a
// stray dprint/deno fmt file pragma, as the node pragma it contains, which the
// next rule then reports. Coverage file pragmas (`istanbul ignore file`,
// `c8/v8 ignore file`) are NOT gated: istanbul-lib-instrument and Vitest's v8
// provider (ast-v8-to-istanbul) honour them on any comment in the file. Test
// environment pragmas are not gated either: Vitest matches them (including
// the @jest- spellings) with a regex over the whole file, and neither are
// @ts-strict pragmas (typescript-strict-plugin scans every line). @jsx
// pragmas stay ungated too: tsc only reads leading ones, but Babel's JSX
// transform scans every comment in the file.
const HEADER_ONLY_DIRECTIVES = new Set([
  "@ts-nocheck",
  "@ts-check",
  "@flow",
  "@noflow",
  "@ts-self-types",
  "jslint",
  "property",
  "biome-ignore-all",
  "deno-lint-ignore-file",
  "dprint-ignore-file",
  "deno-fmt-ignore-file",
]);

// Prettier's pragma mode reads the pragma through jest-docblock, which only
// ever extracts the file's FIRST comment (a shebang may precede it) — a
// docblock behind any other comment is ignored. Cross-checked against the
// real prettier in directives.prettier.test.ts. Deno's coverage reads its
// file pragma from the first comment alone, too.
const FIRST_COMMENT_ONLY_DIRECTIVES = new Set([
  "@format",
  "@noformat",
  "@prettier",
  "@noprettier",
  "deno-coverage-ignore-file",
]);

// Bun treats a file as pre-transpiled only when `// @bun` opens it or the
// line after its shebang; anywhere else the marker is inert.
const FILE_START_ONLY_DIRECTIVES = new Set(["@bun"]);

// The linters read their switch comments only in particular slots (see
// fallthroughSlot and noDefaultSlot); in front of anything else the same
// words are prose. Without the slots, the tokens a comment in one of them can
// stand in front of are the coarse check.
const SWITCH_CLAUSE_SLOTS: ReadonlyMap<
  string,
  { slot: (placement: DirectivePlacement) => boolean | undefined; tokens: ReadonlySet<string> }
> = new Map([
  ["fallthrough", { slot: (placement) => placement.fallthroughSlot, tokens: new Set(["case", "default", "}"]) }],
  ["no-default", { slot: (placement) => placement.noDefaultSlot, tokens: new Set(["}"]) }],
]);

// ESLint's no-empty and no-empty-static-block (both in eslint:recommended)
// and no-empty-function leave a block alone once a comment sits inside it, as
// do typescript-eslint's no-empty-function, oxlint's and deno_lint's ports
// and Biome's noEmptyBlockStatements: whatever it says, such a comment is
// what keeps an empty block, function body or switch from being reported
// (see DirectivePlacement.emptyBlock). It is named for that when no rule
// names it. Every comment of the block gets the name, so removing some of
// them never changes what the others are called.
const EMPTY_BLOCK = "empty-block";

// unicorn's no-empty-file (in eslint-plugin-unicorn's recommended config, and
// among oxlint's default correctness rules) leaves a file that holds no code
// alone while any of its line comments has a value opening with `/` — a
// triple-slash directive to the rule, `/// <reference>` or not (see
// DirectivePlacement.emptyFile). Every such comment of the file gets the name
// when no rule names it, as with EMPTY_BLOCK.
const EMPTY_FILE = "empty-file";

function isActiveAt(name: string, placement: DirectivePlacement): boolean {
  if (FILE_START_ONLY_DIRECTIVES.has(name)) return placement.fileStart;
  if (FIRST_COMMENT_ONLY_DIRECTIVES.has(name)) return placement.firstComment;
  if (HEADER_ONLY_DIRECTIVES.has(name) || name.startsWith("triple-slash-")) {
    return placement.header;
  }
  const switchClause = SWITCH_CLAUSE_SLOTS.get(name);
  if (switchClause !== undefined) {
    const slot = switchClause.slot(placement);
    if (slot !== undefined) return slot;
    return placement.nextToken === undefined || switchClause.tokens.has(placement.nextToken);
  }
  return true;
}

// Mirrors the TypeScript compilers' own comment-directive matching, verified
// against tsc 6.0 and 7.0 (a comment counts when either honours it). The
// suppression directives are case-sensitive PREFIX matches (`@ts-ignoreTODO`
// is active). In `//` comments tsc 6 allows one extra slash and any
// whitespace before the `@`, tsc 7 any number of extra slashes but only
// spaces and tabs — so `//// @ts-ignore` is live to tsc 7 alone.
const TS_LINE_SUPPRESSION = /^\/\/(?:\/?\s*|\/*[ \t]*)@ts-(ignore|expect-error)/;
// The file-wide check pragmas go through each compiler's case-insensitive
// pragma parser. tsc 6 reads the name up to the next whitespace or colon
// (`@ts-nocheck:reason` is active, `@ts-nocheckfoo` and `@ts-nocheck-foo` are
// not); tsc 7 reads it as a run of ASCII letters and hyphens after spaces and
// tabs only, so `@ts-nocheck.` and `@ts-nocheck1` are active to it.
const TS6_LINE_CHECK_PRAGMA = /^\/\/\/?\s*@ts-(nocheck|check)(?=[^\S\r\n]|:|$)/i;
const TS7_LINE_CHECK_PRAGMA = /^\/\/\/?[ \t]*@ts-(nocheck|check)(?![A-Za-z-])/i;
// Block comments: only the suppression directives, and only on the comment's
// literal last line (`*/` included), even when that line is otherwise blank.
// tsc trims the line and then allows one run of `/`/`*` characters before the
// directive, so `* @ts-ignore */` counts but `/ * @ts-ignore */` does not.
const TS_BLOCK_SUPPRESSION = /^\s*[/*]*\s*@ts-(ignore|expect-error)/;
// Flow, which also checks TypeScript files, honours the same suppressions
// there with its own matching: the directive must OPEN the comment value,
// after any spaces, tabs, line breaks and stars — in a block comment
// whatever its last line holds — and end where an identifier would
// (`@ts-ignore: reason` counts, `@ts-ignoree` does not).
const FLOW_LINE_SUPPRESSION = /^\/\/[ \t*]*@ts-(ignore|expect-error)(?![\w-])/;
const FLOW_BLOCK_SUPPRESSION = /^\/\*[ \t\r\n*]*@ts-(ignore|expect-error)(?![\w-])/;

/**
 * Returns the canonical name of the compiler/linter/tooling directive the
 * comment represents, or `undefined` when the comment is an ordinary comment.
 *
 * When a placement is given, directives that the corresponding tool only
 * honours in certain positions (header pragmas, prettier's docblock pragma,
 * `// @bun`) are skipped elsewhere — and the remaining rules still run, so a
 * live directive later in the same comment (`// deno-lint-ignore-file
 * nosemgrep` in mid-file) is not masked by a positionally dead one. A comment
 * no rule names is still named for the type tags tsc reads from it in a
 * JavaScript file, `empty-block` where the placement puts it inside an empty
 * block, and a `///` line comment `empty-file` in a file that holds no code.
 */
export function detectDirective(kind: CommentKind, text: string, placement?: DirectivePlacement): string | undefined {
  return directiveNames(kind, text, placement)[0];
}

/**
 * Every directive the comment carries that is live at the placement, the
 * name detectDirective reports first. A comment can carry several: what a
 * removal has to leave in place for each of them (`// cspell:ignore foo --
 * falls through`, read as a fall-through comment where it is the last
 * comment before a `case`) must not hide behind the name.
 */
export function directiveNames(kind: CommentKind, text: string, placement?: DirectivePlacement): string[] {
  const at = placement ?? ANY_PLACEMENT;
  const names: string[] = [];
  if (kind === "line") {
    const tripleSlash = tripleSlashDirective(text);
    if (tripleSlash !== undefined && isActiveAt(tripleSlash, at)) names.push(tripleSlash);
    const suppression = TS_LINE_SUPPRESSION.exec(text) ?? FLOW_LINE_SUPPRESSION.exec(text);
    if (suppression) names.push(`@ts-${suppression[1]}`);
    const checkPragma = TS6_LINE_CHECK_PRAGMA.exec(text) ?? TS7_LINE_CHECK_PRAGMA.exec(text);
    if (checkPragma) {
      const name = `@ts-${checkPragma[1]?.toLowerCase()}`;
      if (isActiveAt(name, at)) names.push(name);
    }
  } else {
    const suppression = TS_BLOCK_SUPPRESSION.exec(lastLine(text)) ?? FLOW_BLOCK_SUPPRESSION.exec(text);
    if (suppression) names.push(`@ts-${suppression[1]}`);
  }

  // A directive that opens the comment names it, however the comment goes on
  // to mention other tools' markers (`// nosemgrep: ... @jsx h` stays a
  // Semgrep suppression); only without one does a marker found after other
  // text name the comment. The type tags of a JSDoc comment come before such
  // mentions too.
  const mentions: string[] = [];
  for (const match of ruleMatches(kind, text)) {
    if (isMatchActiveAt(match, at)) (match.opening ? names : mentions).push(match.name);
  }
  names.push(...(at.jsDoc ?? []), ...mentions);
  if (names.length > 0) return [...new Set(names)];
  if (at.emptyBlock === true) return [EMPTY_BLOCK];
  return at.emptyFile === true && kind === "line" && text.startsWith("///") ? [EMPTY_FILE] : [];
}

/**
 * A rule's directive name, whether its match opens the comment rather than
 * following other text, whether the rule only counts in the file's first
 * comment, and whether it also counts behind the parentheses that open the
 * file.
 */
interface RuleMatch {
  name: string;
  opening: boolean;
  firstCommentOnly: boolean;
  pastOpeningParens: boolean;
}

function isMatchActiveAt(match: RuleMatch, placement: DirectivePlacement): boolean {
  const active = isActiveAt(match.name, placement) || (match.pastOpeningParens && placement.pastOpeningParens === true);
  return active && (!match.firstCommentOnly || placement.firstComment);
}

function* ruleMatches(kind: CommentKind, text: string): Generator<RuleMatch> {
  const lines = contentLines(kind, text, false);
  const literalLines = kind === "block" ? contentLines(kind, text, true) : lines;
  // The comment's value: the text past `//`, or between `/*` and `*/`.
  const value = kind === "line" ? text.slice(2) : text.replace(/^\/\*/, "").replace(/\*\/$/, "");
  // Where the raw text's content begins, past the comment opener, stars and
  // blanks.
  const contentStart = (/^[/*\s]*/.exec(text) as RegExpExecArray)[0].length;
  for (const rule of RULES) {
    if (rule.blockOnly === true && kind !== "block") continue;
    if (rule.lineOnly === true && kind !== "line") continue;
    if (rule.singleLine === true && text.includes("\n")) continue;
    if (rule.notDocblock === true && kind === "block" && text.startsWith("/**")) continue;
    const ruleLines = rule.keepStars === true ? literalLines : lines;
    const candidates =
      rule.rawText === true
        ? [text]
        : rule.value === true
          ? [value]
          : rule.anyLine === true
            ? ruleLines
            : rule.joinLines === true
              ? [ruleLines.join(" ")]
              : ruleLines.slice(0, 1);
    for (const [index, line] of candidates.entries()) {
      const match = rule.pattern.exec(line);
      if (!match) continue;
      // A match in the raw text or the value (two characters in, past the
      // opener) opens the comment when only stars and blanks precede it; one
      // in the content lines when it starts the first of them.
      const rawIndex = rule.rawText === true ? match.index : rule.value === true ? match.index + 2 : undefined;
      const opening = rawIndex === undefined ? index === 0 && match.index === 0 : rawIndex <= contentStart;
      const name =
        typeof rule.name === "string" ? rule.name : typeof rule.name === "function" ? rule.name(match, text) : match[0];
      if (name === undefined) continue;
      const gates = {
        firstCommentOnly: rule.firstCommentOnly === true,
        pastOpeningParens: rule.pastOpeningParens === true,
      };
      for (const each of typeof name === "string" ? [name] : name) yield { name: each, opening, ...gates };
    }
  }
}

// ast-grep suppresses the whole file from a suppression comment in the
// file-wide position (see DirectivePlacement.fileWide), and only a row from
// one anywhere else — so a comment moving into that position changes its
// reach.
const FILE_WIDE_SUPPRESSIONS: ReadonlySet<string> = new Set(["ast-grep-ignore"]);

/**
 * Whether some ast-grep release reads the comment as a suppression. A
 * comment named for another directive can carry one too (`// @ts-ignore
 * ast-grep-ignore`), so the removal asks this rather than the name.
 */
export function carriesAstGrepSuppression(text: string): boolean {
  return text.includes("ast-grep-ignore");
}

/**
 * The position-dependent directives (prettier's first-comment pragmas, Jest's
 * docblock pragmas, Deno's coverage file pragma, Bun's file-start marker,
 * ast-grep's file-wide suppression) the comment carries that are active at
 * the given placement, sorted. Unlike detectDirective — which reports one
 * canonical name — this sees through masking: an eslint config block can also
 * hold a `@format` pragma, and whether that pragma is live must not hide
 * behind the name an earlier rule already claimed. Only first-comment,
 * file-start and file-wide gates are consulted; header-gated directives
 * cannot change activation when the comments around them change.
 */
export function activePositionalDirectives(kind: CommentKind, text: string, placement: DirectivePlacement): string[] {
  const names = new Set<string>();
  for (const match of ruleMatches(kind, text)) {
    const { name } = match;
    if (FILE_WIDE_SUPPRESSIONS.has(name)) {
      if (placement.fileWide === true) names.add(`${name}:file`);
      continue;
    }
    const positional =
      match.firstCommentOnly || FIRST_COMMENT_ONLY_DIRECTIVES.has(name) || FILE_START_ONLY_DIRECTIVES.has(name);
    if (positional && isMatchActiveAt(match, placement)) names.add(name);
  }
  return [...names].sort();
}

// Copyright notices and license grants in their conventional wording, as the
// headers of most projects and of vendored code spell them out without any
// tag: `Copyright (c) Microsoft Corporation. All rights reserved.`, `Copyright
// 2011 Mozilla Foundation`, `Copyright Joyent, Inc.`, `© 2024 Someone`,
// `Licensed under the MIT License`, the MIT, BSD, MPL and GPL texts. These
// are what license scanners (REUSE, ScanCode) read a file's notices from.
const LEGAL_NOTICES: readonly RegExp[] = [
  /\bcopyright\s*(?:\(c\)|©|\d{4})/i,
  /\bCopyright\s+[A-Z]/,
  /(?:©|\(c\))\s*\d{4}/i,
  /\blicensed under\b/i,
  /\ball rights reserved\b/i,
  /\bpermission is hereby granted\b/i,
  /\bredistribution and use in source and binary forms\b/i,
  /\bsubject to the terms of the Mozilla Public License\b/i,
  /\bGNU (?:Affero |Lesser )?General Public License\b/i,
];

/**
 * True for license/legal comments that build tools conventionally keep when
 * stripping comments and that license scanners rely on: the ones terser
 * keeps (a value opening with `!` after any stars — `/*!`, `/**!`, `//!` —
 * or holding `@preserve`, `@copyright` or `@lic…`), which cover esbuild's
 * (`/*!`, `//!`, `@license`, `@preserve`); the machine-readable
 * `SPDX-License-Identifier:` / `SPDX-FileCopyrightText:` tags; and copyright
 * notices and license grants in their conventional wording.
 */
export function isLegalComment(text: string): boolean {
  if (/^\/[/*]\**!/.test(text)) return true;
  if (/@(?:preserve|copyright|lic)/i.test(text)) return true;
  if (/\bSPDX-(?:License-Identifier|FileCopyrightText):/i.test(text)) return true;
  return LEGAL_NOTICES.some((notice) => notice.test(text));
}

/**
 * Non-empty content lines of the comment, with comment markers stripped.
 * For line comments only the `//` marker itself is removed: extra slashes or
 * stars are content, so `/// eslint-disable-line` and `// * prettier-ignore`
 * stay ordinary. JSDoc-style `*` prefixes are stripped for block comments unless
 * `keepStars` asks for the literal lines (for tools that compare the raw
 * comment value, where a leading `*` defeats the directive).
 */
function contentLines(kind: CommentKind, text: string, keepStars: boolean): string[] {
  // In keepStars mode only the literal `/*` and `*/` markers go, matching how
  // prettier/oxfmt read the comment value: the second star of a `/**` opener
  // is content and defeats their exact comparison.
  const inner =
    kind === "line"
      ? text.replace(/^\/\//, "")
      : keepStars
        ? text.replace(/^\/\*/, "").replace(/\*\/\s*$/, "")
        : text.replace(/^\/\*+/, "").replace(/\*+\/\s*$/, "");
  const lines: string[] = [];
  for (const line of splitLines(inner)) {
    const stripped = (kind === "block" && !keepStars ? line.replace(/^\s*\*+\s*/, "") : line).trim();
    if (stripped !== "") lines.push(stripped);
  }
  return lines;
}
