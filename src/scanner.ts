import ts from "typescript";
import { isFileWidePosition, type PrecedingNode } from "./astgrep.js";
import { bunMarkerOffset, carriesAstGrepSuppression, directiveNames, type DirectivePlacement } from "./directives.js";
import { stretchBetweenNodes, stretchHeldBack } from "./formatters.js";
import { importGroupGaps, type ImportGroupGap } from "./imports.js";
import { jsxLayout, type JsxLayout } from "./jsx.js";
import { LINE_BREAK, holdsTwoBreaks } from "./lines.js";
import { byStart, firstIndexAtOrAfter, rangeAt, type Range } from "./ranges.js";
import type { Comment, CommentKind } from "./types.js";

export interface ScanOptions {
  jsx?: boolean;
  /**
   * The source is JavaScript. It is parsed the way tsc parses a `.js` file —
   * with JSX, and with `a < b > (c)` a comparison, as JavaScript has no type
   * arguments — and the JSDoc tags tsc takes its types from are directives
   * (see DirectivePlacement.jsDoc).
   */
  javascript?: boolean;
}

export function scanComments(source: string, options: ScanOptions = {}): Comment[] {
  return analyzeSource(source, options).comments;
}

/** A source's comments together with the layout of its JSX children, from a single parse. */
export interface SourceAnalysis {
  comments: Comment[];
  /**
   * Every directive each directive comment carries, its `directive` first
   * (see directiveNames).
   */
  directives: ReadonlyMap<Comment, readonly string[]>;
  jsx: JsxLayout;
  /** What stands in front of each comment carrying an ast-grep suppression (see precedingNode). */
  preceding: ReadonlyMap<Comment, PrecedingNode>;
  /**
   * In JavaScript, the tags tsc reads from each JSDoc comment it takes types
   * from (see typeTags). The names are among the comment's directives; they
   * are listed apart because a `@type` docblock is a directive wherever it
   * stands, to prettier, and only where tsc attaches it to a node here.
   */
  typed: ReadonlyMap<Comment, readonly string[]>;
  /**
   * In JavaScript, for each JSDoc comment whose tags tsc does not apply to
   * their node because a later JSDoc comment belongs to the same node, that
   * later comment: tsc takes a node's `@type`, `@param` and the like from
   * its last JSDoc comment alone, so deleting that one would bring the
   * earlier comment's tags to bear on the node.
   */
  shadows: ReadonlyMap<Comment, Comment>;
  /**
   * The JSDoc comments prettier reads as type casts (`@type`, `@satisfies`)
   * that a parenthesized expression follows, past any further comments.
   * Prettier keeps the parentheses only while nothing but whitespace stands
   * between the comment and them (see CAST_DIRECTIVES in shields.ts).
   */
  casts: ReadonlySet<Comment>;
  /**
   * The gaps in front of the import and export declarations the import
   * sorters group, and in front of the statements after the imports, where
   * the linters want an empty line (see importGroupGaps).
   */
  importGroups: ImportGroupGap[];
  /**
   * The gaps between an empty switch clause and the clause after it, where
   * the no-fallthrough rules read from the lines whether the empty clause
   * falls through (see EmptyCaseGap).
   */
  emptyCases: EmptyCaseGap[];
  /**
   * The stretch between the code in front of a comment and the code behind
   * it, in which a formatter reads the comments one after another (see
   * stretchBetweenNodes). Worked out when asked for: only the comments next
   * to a formatter suppression need it.
   */
  stretch: (comment: Range) => Range;
  /**
   * Where the union and intersection types start, a leading `|` or `&`
   * included: dprint leaves the comments in front of one to the type's first
   * member where a block comment among them starts on the type's line (see
   * the dprint pragmas in shields.ts).
   */
  unionStarts: ReadonlySet<number>;
  /**
   * The stretch behind a comment across which Biome holds the comment back
   * before it places it (see stretchHeldBack). Worked out when asked for,
   * like the stretch.
   */
  heldBack: (comment: Range) => Range;
  /**
   * The place a comment stands in where oxfmt takes comments out and prints
   * them in front of the code around them, if it stands in one (see
   * HoistSite). Worked out when asked for: only a suppression oxfmt reads
   * needs it.
   */
  hoistSite: (comment: Range) => HoistSite | undefined;
  /**
   * Where the switch statements end that oxlint's default-case could read a
   * `no default` comment for at the comment's place (see switchEndsAround).
   * Worked out when asked for: only a `no default` comment needs it.
   */
  switchEnds: (comment: Range) => number[];
}

/**
 * A place where oxfmt takes the comments that open their line out of the
 * code and prints them in front of it (`own_line_comments_before` in its
 * print/mod.rs and parameters.rs), for a comment that stands in one:
 *
 * - the head of a for-in or for-of statement, between the loop's left side
 *   and the expression on its right. The comments go in front of the
 *   statement, from the first comment of the statement on, where that one
 *   stands behind the left side;
 * - a binding element or a parameter with a default, between what is bound
 *   and the default. The comments go in front of the element, once the ones
 *   trailing what is bound are printed with it.
 *
 * The parentheses around the expression or the default are no part of it to
 * oxfmt, and the comments behind them stand in the place as well.
 */
export interface HoistSite {
  /** Where the comments start that oxfmt reads at the place: the statement of a loop, the end of what a default is for. */
  start: number;
  /** Where the left side of a loop ends; left out for a default. */
  leftEnd?: number;
}

/**
 * The linters whose no-fallthrough rule goes by the lines below an empty
 * `case`: ESLint, and oxlint from 1.95.0 on, which count every line break
 * ("eslint"), and oxlint up to 1.94.0, which counted line feeds alone
 * ("oxlint").
 */
type FallthroughLinter = "eslint" | "oxlint";

/**
 * The gap between a switch clause without statements and the clause after
 * it, from the end of its `:` to the next `case` or `default`. ESLint's
 * no-fallthrough (in eslint:recommended) lets an empty `case` share the code
 * of the clause below only where that clause starts on the line after it at
 * the latest. With a line in between — an empty one, or one that holds a
 * comment — it reports the clause below like one that statements fall
 * through to (`hasBlankLinesBetween` in its no-fallthrough.js, unless
 * `allowEmptyCase` is set), and so does oxlint's port. Deleting the comment
 * lines there would take the report away, and leave a directive that
 * suppressed it unused.
 */
export interface EmptyCaseGap extends Range {
  /** The linters to which the clause after the gap starts two or more lines below the empty one. */
  apart: FallthroughLinter[];
}

// Whether the linter finds a line between the empty clause and the one after the gap.
const FINDS_LINE_BETWEEN: Readonly<Record<FallthroughLinter, (source: string, gap: Range) => boolean>> = {
  eslint: holdsTwoBreaks(LINE_BREAK),
  oxlint: holdsTwoBreaks("\n"),
};

/** The gap in front of each clause of the switch that an empty clause precedes (see EmptyCaseGap). */
function emptyCaseGaps(source: string, sourceFile: ts.SourceFile, caseBlock: ts.CaseBlock): EmptyCaseGap[] {
  return caseBlock.clauses.flatMap((clause, index) => {
    if (index === 0 || (caseBlock.clauses[index - 1] as ts.CaseOrDefaultClause).statements.length > 0) return [];
    const gap = { start: clause.pos, end: clause.getStart(sourceFile) };
    const apart = (["eslint", "oxlint"] as const).filter((linter) => FINDS_LINE_BETWEEN[linter](source, gap));
    return [{ ...gap, apart }];
  });
}

const BYTE_ORDER_MARK = 0xfeff;

export function analyzeSource(source: string, options: ScanOptions = {}): SourceAnalysis {
  const javascript = options.javascript === true;
  // tsc reads JavaScript with JSX whatever the extension, and takes
  // `f < a > (b)` for a comparison there, where TypeScript reads type
  // arguments: parsed as TypeScript, a regular expression after such a `>`
  // would be a division, and a `//` or `/*` inside it a comment.
  const [fileName, scriptKind] = javascript
    ? ["module.js", ts.ScriptKind.JS]
    : options.jsx === true
      ? ["module.tsx", ts.ScriptKind.TSX]
      : ["module.ts", ts.ScriptKind.TS];
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind);

  const jsxTextSpans: Range[] = [];
  const jsxParents: Array<ts.JsxElement | ts.JsxFragment> = [];
  const ranges: ts.CommentRange[] = [];
  const seen = new Set<number>();
  /** Every token, in document order. */
  const tokens: ts.Node[] = [];
  /**
   * The insides of the blocks with no statements and the switches with no
   * clauses (see DirectivePlacement.emptyBlock), from just past the opening
   * brace to the block's end — from the `static` keyword on for a class
   * static block — in document order. Nothing but comments sits in such a
   * block, so no two of them overlap.
   */
  const emptyBlocks: Range[] = [];
  /** The JSDoc comments of every node tsc attaches some to, in document order. */
  const jsDocs: ts.JSDoc[][] = [];
  const emptyCases: EmptyCaseGap[] = [];
  const unionStarts = new Set<number>();

  const collect = (found: readonly ts.CommentRange[] | undefined): void => {
    if (!found) return;
    for (const range of found) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      ranges.push(range);
    }
  };

  // Iterative depth-first walk: generated or minified sources nest thousands
  // of expressions deep, where a recursive visitor overflows the call stack
  // even though the parse itself succeeded.
  const pending: ts.Node[] = [sourceFile];
  while (pending.length > 0) {
    const node = pending.pop() as ts.Node;
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) jsxParents.push(node);
    if (ts.isCaseBlock(node)) emptyCases.push(...emptyCaseGaps(source, sourceFile, node));
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) unionStarts.add(node.getStart(sourceFile));
    if ((ts.isBlock(node) && node.statements.length === 0) || (ts.isCaseBlock(node) && node.clauses.length === 0)) {
      // A block the parser had to make up, with no opening brace, holds nothing.
      const start = node.getStart(sourceFile);
      if (source[start] === "{") {
        // oxlint's no-empty-static-block counts the comments of the whole
        // static block, `static /* c */ {}` included (its span starts at the
        // keyword); no comment starts inside the keyword itself.
        const from = ts.isClassStaticBlockDeclaration(node.parent) ? node.parent.getStart(sourceFile) : start + 1;
        emptyBlocks.push({ start: from, end: node.end });
      }
    }
    // JSDoc nodes start inside the comment text itself; descending into them
    // would hide the comment (e.g. a trailing JSDoc attached to the
    // end-of-file token). Treat them as trivia like any other comment.
    const children: ts.Node[] = [];
    const docs: ts.JSDoc[] = [];
    for (const child of node.getChildren(sourceFile)) {
      if (ts.isJSDoc(child)) docs.push(child);
      else children.push(child);
    }
    if (docs.length > 0) jsDocs.push(docs);
    if (children.length === 0) {
      tokens.push(node);
      if (node.kind === ts.SyntaxKind.JsxText) {
        jsxTextSpans.push({ start: node.getFullStart(), end: node.getEnd() });
      }
      collect(ts.getLeadingCommentRanges(source, node.getFullStart()));
      // A JSX closing tag opens with the one token `</`, which getChildren
      // splits into `<` and `/` — and reads that slash as the start of a
      // comment where another slash follows it (`<//* note *​/div>`). The
      // comments after the token start past its slash.
      collect(ts.getTrailingCommentRanges(source, opensClosingTag(node) ? node.end + 1 : node.getEnd()));
      continue;
    }
    for (let index = children.length - 1; index >= 0; index -= 1) {
      pending.push(children[index] as ts.Node);
    }
  }

  // JsxText spans never overlap, so the one a position is inside is found by
  // binary search, keeping comment-dense TSX files out of quadratic time.
  jsxTextSpans.sort(byStart);
  const sorted = ranges.filter((range) => rangeAt(jsxTextSpans, range.pos) === undefined).sort((a, b) => a.pos - b.pos);

  // Directive rules with positional requirements (header pragmas, prettier's
  // first-comment docblock, Bun's file-start marker) get the comment's actual
  // placement; a shebang does not count as content before the first comment,
  // matching jest-docblock.
  const firstTokenStart = sourceFile.getStart(sourceFile);
  const tags = javascript ? typeTags(jsDocs) : NO_TYPE_TAGS;
  const shebangEnd = ts.getShebang(source)?.length ?? 0;
  const firstCommentPos = sorted.length > 0 ? (sorted[0] as ts.CommentRange).pos : -1;
  const bunMarkerPos = bunMarkerOffset(source);
  const emptyFile = holdsNoCode(sourceFile);
  // Only a file whose first character is a parenthesis, comments aside, has
  // a place past dropped ones: a shebang or a byte-order mark is the file's
  // first token to Biome, which no comment behind it leads.
  const pastParensEnd =
    source[firstTokenStart] === "(" && shebangEnd === 0 && source.charCodeAt(0) !== BYTE_ORDER_MARK
      ? startPastDroppedParens(source, sourceFile, tokens, sorted)
      : firstTokenStart;
  // The token after a comment, past any further comments: no token overlaps
  // a comment, so it is the first one ending at or past the comment's end
  // (the end-of-file token ends at the text's end). Token ends never
  // decrease in document order, so a binary search finds it — without
  // skipping the leading trivia a token start would need.
  const tokenAfter = (offset: number): ts.Node =>
    tokens[firstIndexAtOrAfter(tokens, offset, (token) => token.end)] as ts.Node;
  const placementOf = (range: ts.CommentRange): DirectivePlacement => {
    // The switch slots walk the syntax tree, so they are worked out only for
    // the comments a switch-clause rule matched, when it asks.
    let slots: ReturnType<typeof switchSlots> | undefined;
    const slotsOf = (): ReturnType<typeof switchSlots> => (slots ??= switchSlots(tokenAfter(range.end)));
    const firstComment = range.pos === firstCommentPos;
    const jsDoc = tags.read.get(range.pos);
    return {
      header: range.pos < firstTokenStart,
      firstComment: firstComment && /^\s*$/.test(source.slice(shebangEnd, range.pos)),
      fileStart: range.pos === bunMarkerPos,
      pastOpeningParens: range.pos < pastParensEnd,
      // A comment opening the first row has only whitespace in front of it,
      // so only the first comment needs the check.
      fileWide: firstComment && isFileWidePosition(source, range.pos, range.end),
      emptyBlock: rangeAt(emptyBlocks, range.pos) !== undefined,
      emptyFile,
      ...(jsDoc === undefined ? {} : { jsDoc }),
      get fallthroughSlot() {
        return slotsOf().fallthroughSlot;
      },
      get noDefaultSlot() {
        return slotsOf().noDefaultSlot;
      },
    };
  };

  const directives = new Map<Comment, readonly string[]>();
  const comments = sorted.map((range): Comment => {
    const kind: CommentKind = range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? "line" : "block";
    const text = source.slice(range.pos, range.end);
    const startPosition = sourceFile.getLineAndCharacterOfPosition(range.pos);
    const endPosition = sourceFile.getLineAndCharacterOfPosition(range.end);
    const names = directiveNames(kind, text, placementOf(range));
    const directive = names[0];
    const comment: Comment = {
      kind,
      text,
      start: range.pos,
      end: range.end,
      line: startPosition.line + 1,
      column: startPosition.character + 1,
      endLine: endPosition.line + 1,
      endColumn: endPosition.character + 1,
      ...(directive === undefined ? {} : { directive }),
    };
    if (directive !== undefined) directives.set(comment, names);
    return comment;
  });

  const preceding = new Map<Comment, PrecedingNode>();
  const typed = new Map<Comment, readonly string[]>();
  const shadows = new Map<Comment, Comment>();
  const casts = new Set<Comment>();
  const commentAt = (offset: number): Comment =>
    comments[firstIndexAtOrAfter(comments, offset, (comment) => comment.start)] as Comment;
  for (const [index, comment] of comments.entries()) {
    if (carriesAstGrepSuppression(comment.text)) {
      preceding.set(comment, precedingNode(sourceFile, tokens, comments[index - 1], comment.start));
    }
    const read = tags.read.get(comment.start);
    if (read !== undefined) typed.set(comment, read);
    const shadow = tags.shadows.get(comment.start);
    if (shadow !== undefined) shadows.set(comment, commentAt(shadow));
    if (directives.get(comment)?.some((name) => CAST_TAGS.has(name)) === true) {
      const next = tokenAfter(comment.end);
      if (next.kind === ts.SyntaxKind.OpenParenToken && ts.isParenthesizedExpression(next.parent)) casts.add(comment);
    }
  }

  /**
   * The stretch of a comment, worked out once for the gap between two tokens
   * the comment stands in: the comments of a gap share their stretches, and
   * a gap may hold thousands of them.
   */
  const perGap = (find: (comment: Range) => Range): ((comment: Range) => Range) => {
    const found = new Map<number, Range>();
    return (comment) => {
      const gap = firstIndexAtOrAfter(tokens, comment.end, (token) => token.end);
      let stretch = found.get(gap);
      if (stretch === undefined) {
        stretch = find(comment);
        found.set(gap, stretch);
      }
      return stretch;
    };
  };

  return {
    comments,
    directives,
    jsx: jsxLayout(source, sourceFile, jsxParents, comments),
    preceding,
    typed,
    shadows,
    casts,
    importGroups: importGroupGaps(source, sourceFile, comments),
    emptyCases: emptyCases.sort(byStart),
    stretch: perGap((comment) => stretchBetweenNodes(sourceFile, tokens, comment)),
    unionStarts,
    heldBack: perGap((comment) => stretchHeldBack(sourceFile, tokens, comment)),
    hoistSite: (comment) => hoistSiteAround(sourceFile, tokenAfter(comment.end), comment),
    switchEnds: (comment) => switchEndsAround(sourceFile, tokenAfter(comment.end), comment),
  };
}

/**
 * Where the first token starts that Biome's formatter prints of a file that
 * opens with a parenthesis. The formatter drops the parentheses around an
 * expression before it reads the comments (`visit_parenthesized` in
 * biome_js_formatter's syntax_rewriter.rs), so the comments behind the ones
 * that open the file lead its first token, like those of the header, and a
 * `biome-ignore-all format` among them leaves the whole file as written.
 * Where a shebang or a byte-order mark opens the file, that is its first
 * token, and no comment leads it. Biome keeps the parentheses that a JSDoc
 * type cast stands in front of, and those around an optional chain that the
 * code behind them goes on from (see continuesOptionalChain).
 */
function startPastDroppedParens(
  source: string,
  sourceFile: ts.SourceFile,
  tokens: readonly ts.Node[],
  comments: readonly ts.CommentRange[],
): number {
  let next = 0;
  // The end-of-file token, which is no parenthesis, ends the walk at the latest.
  for (let index = 0; ; index += 1) {
    const token = tokens[index] as ts.Node;
    const start = token.getStart(sourceFile);
    // The comments between the token before this one and it.
    let cast = false;
    for (; (comments[next]?.end ?? Infinity) <= start; next += 1) {
      const { pos, end } = comments[next] as ts.CommentRange;
      cast ||= castsForBiome(source.slice(pos, end));
    }
    const dropped =
      token.kind === ts.SyntaxKind.OpenParenToken &&
      ts.isParenthesizedExpression(token.parent) &&
      !cast &&
      !continuesOptionalChain(token.parent);
    if (!dropped) return start;
  }
}

/**
 * Whether the comment is a type cast to Biome (`is_type_comment` in
 * biome_js_formatter's comments.rs): a `/**` comment one of whose words is
 * `@type` or `@satisfies`, alone or with the `{` of a type right behind it.
 */
function castsForBiome(text: string): boolean {
  return (
    text.startsWith("/**") &&
    text
      .replace(/^(?:\/\*\*)+/, "")
      .replace(/(?:\*\/)+$/, "")
      .split(/\s+/)
      .some((word) => /^@(?:type|satisfies)(?:\{|$)/.test(word))
  );
}

/**
 * Whether the parentheses hold an optional chain that the code around them
 * goes on from, so that Biome keeps them (`optional_chain_needs_parens` in
 * its syntax_rewriter.rs): without them `(a?.b).c` would short-circuit as
 * `a?.b.c` does. The chain may end in non-null assertions, and what goes on
 * from it — a member access or a call without a `?.` of its own, a `new`, a
 * tagged template — may stand behind further parentheses, non-null
 * assertions and type arguments.
 */
function continuesOptionalChain(parentheses: ts.ParenthesizedExpression): boolean {
  if (!isOptionalChainThroughNonNull(parentheses.expression)) return false;
  let element: ts.Node = parentheses;
  let parent = element.parent;
  while (
    ts.isNonNullExpression(parent) ||
    ts.isExpressionWithTypeArguments(parent) ||
    ts.isParenthesizedExpression(parent)
  ) {
    element = parent;
    parent = parent.parent;
  }
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) {
    return parent.questionDotToken === undefined && parent.expression === element;
  }
  return (
    (ts.isNewExpression(parent) && parent.expression === element) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === element)
  );
}

/** Whether the expression is an optional chain, one that non-null assertions end or interrupt included. */
function isOptionalChainThroughNonNull(expression: ts.Expression): boolean {
  for (let node = expression; ; node = node.expression) {
    if (ts.isNonNullExpression(node)) continue;
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node) && !ts.isCallExpression(node)) {
      return false;
    }
    if (node.questionDotToken !== undefined) return true;
  }
}

/** Whether the token is the `<` that getChildren makes of the `</` opening a JSX closing tag. */
function opensClosingTag(token: ts.Node): boolean {
  return (
    token.kind === ts.SyntaxKind.LessThanToken &&
    (ts.isJsxClosingElement(token.parent) || ts.isJsxClosingFragment(token.parent))
  );
}

// The tags prettier's isTypeCastComment looks for (see the JSDoc type cast rule in directives.ts).
const CAST_TAGS: ReadonlySet<string> = new Set(["@type", "@satisfies"]);

// The JSDoc tags tsc reads types from in a JavaScript file, by the name a
// comment holding one is given. Aliases share a name: `@arg` and `@argument`
// are `@param`, `@return` is `@returns`, `@augments` is `@extends` and
// `@constructor` is `@class`. The tags tsc parses and reads nothing from
// (`@author`, `@deprecated`, `@see`, `@throws`) and the ones it does not know
// (`@example`, `@default`, ...) are absent: a comment holding only those is
// documentation.
const TYPE_TAGS: ReadonlyMap<ts.SyntaxKind, string> = new Map([
  [ts.SyntaxKind.JSDocTypedefTag, "@typedef"],
  [ts.SyntaxKind.JSDocCallbackTag, "@callback"],
  [ts.SyntaxKind.JSDocEnumTag, "@enum"],
  [ts.SyntaxKind.JSDocImportTag, "@import"],
  [ts.SyntaxKind.JSDocOverloadTag, "@overload"],
  [ts.SyntaxKind.JSDocTypeTag, "@type"],
  [ts.SyntaxKind.JSDocSatisfiesTag, "@satisfies"],
  [ts.SyntaxKind.JSDocParameterTag, "@param"],
  [ts.SyntaxKind.JSDocReturnTag, "@returns"],
  [ts.SyntaxKind.JSDocTemplateTag, "@template"],
  [ts.SyntaxKind.JSDocThisTag, "@this"],
  [ts.SyntaxKind.JSDocAugmentsTag, "@extends"],
  [ts.SyntaxKind.JSDocImplementsTag, "@implements"],
  [ts.SyntaxKind.JSDocClassTag, "@class"],
  [ts.SyntaxKind.JSDocPublicTag, "@public"],
  [ts.SyntaxKind.JSDocPrivateTag, "@private"],
  [ts.SyntaxKind.JSDocProtectedTag, "@protected"],
  [ts.SyntaxKind.JSDocReadonlyTag, "@readonly"],
  [ts.SyntaxKind.JSDocOverrideTag, "@override"],
]);

// The tags that declare something of their own — a type, an import, a
// signature — which tsc binds from every JSDoc comment of a node. The other
// tags describe the node, and tsc applies those from the node's last JSDoc
// comment alone (`filterOwnedJSDocTags` in its utilities.ts), though it
// checks the types of every one, and counts what they refer to as used.
const DECLARING_TAGS: ReadonlySet<string> = new Set(["@typedef", "@callback", "@enum", "@import", "@overload"]);

/** The type tags of JSDoc comments, by the offset the comment starts at. */
interface TypeTags {
  /** The names of the tags tsc reads from the comment (see TYPE_TAGS). */
  read: ReadonlyMap<number, readonly string[]>;
  /** For a comment holding tags a later one of its node keeps off the node, where that later comment starts. */
  shadows: ReadonlyMap<number, number>;
}

const NO_TYPE_TAGS: TypeTags = { read: new Map(), shadows: new Map() };

/**
 * What tsc reads from the JSDoc comments of a JavaScript file, given the
 * comments of every node it attaches some to. A comment no node holds — one
 * in front of a closing brace, or sharing the line of the token before it —
 * is not among them, and tsc reads nothing from it.
 */
function typeTags(jsDocs: readonly (readonly ts.JSDoc[])[]): TypeTags {
  const read = new Map<number, readonly string[]>();
  const shadows = new Map<number, number>();
  for (const docs of jsDocs) {
    const last = docs.at(-1) as ts.JSDoc;
    for (const doc of docs) {
      const names = (doc.tags ?? []).flatMap((tag) => typeTagName(tag) ?? []);
      if (names.length > 0) read.set(doc.pos, [...new Set(names)]);
      if (doc !== last && names.some((name) => !DECLARING_TAGS.has(name))) shadows.set(doc.pos, last.pos);
    }
  }
  return { read, shadows };
}

/**
 * The name of the tag when tsc reads it. A `@returns` without a type says
 * nothing. A `@param` without one still does: a function with any `@param`
 * tag has the parameters it declares, each required unless its tag says
 * otherwise, where one without takes any number of arguments.
 */
function typeTagName(tag: ts.JSDocTag): string | undefined {
  if (ts.isJSDocReturnTag(tag) && tag.typeExpression === undefined) return undefined;
  return TYPE_TAGS.get(tag.kind);
}

/**
 * What stands in front of the comment at `offset` in tree-sitter's tree.
 * tree-sitter puts a comment in the innermost node with code on both sides
 * of it, so the comment's previous sibling is the comment right before it
 * when no token stands between them, and otherwise the outermost node that
 * ends with the token before it. TypeScript's nodes end where tree-sitter's
 * do, except that tree-sitter's automatic semicolon can take a trailing
 * comment into its statement, which makes the sibling smaller and starting
 * no earlier: the start read off here is never on a later row.
 */
function precedingNode(
  sourceFile: ts.SourceFile,
  tokens: readonly ts.Node[],
  previous: Comment | undefined,
  offset: number,
): PrecedingNode {
  // Empty lists are leaves too, as are missing tokens; neither holds text.
  let index = firstIndexAtOrAfter(tokens, offset + 1, (token) => token.end) - 1;
  while (index >= 0 && (tokens[index] as ts.Node).getStart(sourceFile) >= (tokens[index] as ts.Node).end) index -= 1;
  const token = tokens[index];
  const tokenEnd = token?.end ?? 0;
  if (previous !== undefined && previous.end > tokenEnd) return { start: previous.start, tokenEnd };
  if (token === undefined) return { tokenEnd };
  let node = token;
  while (!ts.isSourceFile(node.parent) && node.parent.end === token.end) node = node.parent;
  return { start: node.getStart(sourceFile), tokenEnd };
}

/**
 * The switch slots (see DirectivePlacement) a comment in front of the given
 * token sits in. The token is what follows the comment past any further
 * comments — the end-of-file token at the latest, whose parent is the file.
 */
function switchSlots(token: ts.Node): { fallthroughSlot: boolean; noDefaultSlot: boolean } {
  let fallthroughSlot = false;
  let noDefaultSlot = false;
  const parent = token.parent;
  if (
    (token.kind === ts.SyntaxKind.CaseKeyword || token.kind === ts.SyntaxKind.DefaultKeyword) &&
    ts.isCaseOrDefaultClause(parent)
  ) {
    // In front of a clause: where ESLint, oxlint and deno_lint read the
    // comment saying the clause before it falls through — so not the first.
    fallthroughSlot = parent.parent.clauses[0] !== parent;
  } else if (
    token.kind === ts.SyntaxKind.CloseBraceToken &&
    ts.isBlock(parent) &&
    ts.isCaseOrDefaultClause(parent.parent)
  ) {
    // Inside a block that is the last statement of a clause (its only one,
    // for ESLint and oxlint), in front of its closing brace — read when
    // another clause follows.
    const clause = parent.parent;
    const clauses = clause.parent.clauses;
    fallthroughSlot = clause.statements.at(-1) === parent && clauses.at(-1) !== clause;
  } else if (token.kind === ts.SyntaxKind.CloseBraceToken && ts.isCaseBlock(parent)) {
    // After the last clause of a switch, in front of its closing brace:
    // where ESLint's default-case reads its comment.
    noDefaultSlot = lacksDefaultClause(parent);
  }
  // oxlint's default-case reads the last comment from the last clause's
  // start to the switch's end, so the comments inside that clause count too
  // — all but one in front of the clause's opening `case`.
  for (let node = parent; !noDefaultSlot && !ts.isSourceFile(node); node = node.parent) {
    noDefaultSlot =
      ts.isCaseClause(node) &&
      node.parent.clauses.at(-1) === node &&
      lacksDefaultClause(node.parent) &&
      (node !== parent || token.kind !== ts.SyntaxKind.CaseKeyword);
  }
  return { fallthroughSlot, noDefaultSlot };
}

/**
 * The place the comment stands in where oxfmt takes comments out of the code
 * (see HoistSite). `token` is the token after the comment: the `in`, `of` or
 * `=` of the place, or one that what follows it opens with, so the place is
 * the first loop, or element with a default, around the token.
 */
function hoistSiteAround(sourceFile: ts.SourceFile, token: ts.Node, comment: Range): HoistSite | undefined {
  for (let node = token.parent; !ts.isSourceFile(node); node = node.parent) {
    // What `in`, `of` or `=` follows, what follows it, and where oxfmt starts to read the comments.
    let sides: [left: ts.Node, right: ts.Node, start: number | undefined];
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      sides = [node.initializer, node.expression, node.getStart(sourceFile)];
    } else if ((ts.isBindingElement(node) || ts.isParameter(node)) && node.initializer !== undefined) {
      const type = ts.isParameter(node) ? node.type : undefined;
      const optional = ts.isParameter(node) ? node.questionToken : undefined;
      sides = [type ?? optional ?? node.name, node.initializer, undefined];
    } else {
      continue;
    }
    const [left, right, start] = sides;
    let inner = right;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (comment.start < left.end || comment.end > inner.getStart(sourceFile)) return undefined;
    return start === undefined ? { start: left.end } : { start, leftEnd: left.end };
  }
  return undefined;
}

/**
 * The ends of the switch statements without a default clause that hold the
 * comment from their last clause's start on, innermost first: the stretch
 * oxlint's default-case takes the last comment of (`has_default_comment` in
 * its default_case.rs), whatever code stands in it. `token` is the token
 * after the comment.
 */
function switchEndsAround(sourceFile: ts.SourceFile, token: ts.Node, comment: Range): number[] {
  const ends: number[] = [];
  for (let node = token.parent; !ts.isSourceFile(node); node = node.parent) {
    if (!ts.isCaseBlock(node) || !lacksDefaultClause(node)) continue;
    const lastClause = node.clauses.at(-1) as ts.CaseOrDefaultClause;
    if (comment.start >= lastClause.getStart(sourceFile)) ends.push(node.end);
  }
  return ends;
}

/** Whether the switch has clauses but none of them is a default clause. */
function lacksDefaultClause(caseBlock: ts.CaseBlock): boolean {
  return caseBlock.clauses.length > 0 && !caseBlock.clauses.some(ts.isDefaultClause);
}

/**
 * Whether the file holds no code, as the no-empty-file rules of oxlint and
 * eslint-plugin-unicorn read it (see DirectivePlacement.emptyFile): every
 * statement is an empty one or a block of nothing else, past the directive
 * prologue — the string-literal statements that open the file.
 */
function holdsNoCode(sourceFile: ts.SourceFile): boolean {
  let prologue = true;
  return sourceFile.statements.every((statement) => {
    prologue &&= ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);
    return prologue || isEmptyStatement(statement);
  });
}

function isEmptyStatement(statement: ts.Statement): boolean {
  return ts.isEmptyStatement(statement) || (ts.isBlock(statement) && statement.statements.every(isEmptyStatement));
}
