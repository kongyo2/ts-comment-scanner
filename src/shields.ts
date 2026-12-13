import { astGrepReach, rowStartOffsets, type AstGrepReach, type PrecedingNode } from "./astgrep.js";
import { commentsOf, removalUnits, type Container, type RemovalUnit } from "./containers.js";
import { countedHints, hintsNextNode, monocartLines, opensRow, textHints } from "./coverage.js";
import { DPRINT_IGNORES, carriesAstGrepSuppression } from "./directives.js";
import { commentsAround, deciders, opensLineWithItsRun, tiedBehind, type LineRuns } from "./formatters.js";
import {
  LINE_TERMINATOR,
  closesItsLine,
  isBlank,
  isBlankWithinLine,
  lineIndexAt,
  lineStartOffsets,
  occupiesWholeLines,
  opensItsLine,
  touchesLineEdge,
} from "./lines.js";
import { byStart, firstIndexAtOrAfter, rangeAt, rangesWithin, type Range } from "./ranges.js";
import type { HoistSite } from "./scanner.js";
import type { Comment } from "./types.js";

/** What the shields read of a source besides its text. */
export interface ShieldContext {
  /** The source's comments, in document order. */
  comments: readonly Comment[];
  /** The comment-only JSX container each comment in one sits in. */
  containerOf: ReadonlyMap<Comment, Container>;
  /** Comments and the containers that may go with theirs, sorted: what code starts after. */
  skippable: readonly Range[];
  /** What stands in front of each comment carrying an ast-grep suppression (see SourceAnalysis). */
  preceding: ReadonlyMap<Comment, PrecedingNode>;
  /** Every directive each directive comment carries (see SourceAnalysis). */
  directives: ReadonlyMap<Comment, readonly string[]>;
  /** The JSDoc comment that keeps the tags of an earlier one off their node (see SourceAnalysis). */
  shadows: ReadonlyMap<Comment, Comment>;
  /** The cast comments a parenthesized expression follows (see SourceAnalysis). */
  casts: ReadonlySet<Comment>;
  /** The stretch between the code around a comment (see SourceAnalysis). */
  stretch: (comment: Comment) => Range;
  /** Where the union and intersection types start (see SourceAnalysis). */
  unionStarts: ReadonlySet<number>;
  /** The stretch behind a comment across which Biome holds it back (see SourceAnalysis). */
  heldBack: (comment: Comment) => Range;
  /** The place a comment stands in where oxfmt takes comments out of the code (see SourceAnalysis). */
  hoistSite: (comment: Comment) => HoistSite | undefined;
  /** Where the switch statements reading a `no default` comment from the comment's place end (see SourceAnalysis). */
  switchEnds: (comment: Comment) => number[];
}

export interface Shielding {
  /** The removals that remain once the comments the directives need are kept. */
  removed: Comment[];
  /**
   * Lines (1-based) that a surviving directive reaches: the ones below a
   * next-line directive, the ones a line directive stands on and the ones a
   * coverage hint counts. Each stays a line of its own (see ShieldedLines).
   */
  lines: Set<number>;
}

/**
 * A stretch between a directive and the code after it in which a comment
 * has to stay, because the directive only counts while none stands there
 * (see NEXT_TOKEN_DIRECTIVES) or while it is the last one in front of that
 * code (see LAST_COMMENT_DIRECTIVES). One comment does: the first for the
 * former, on the directive's own line where one stands there, and the last
 * for the latter.
 */
interface Gap extends Range {
  stays: "first" | "last";
  /** The line the directive ends on. */
  line: number;
}

/**
 * The comments in front of a suppression at a place where oxfmt takes the
 * comments that open their line out of the code (see HoistSite in
 * scanner.ts), as far as they decide whether the suppression goes with
 * them (see settleHoist).
 */
interface Hoist {
  /**
   * The comments oxfmt reads there in front of the suppression: the first
   * that it leaves in place ends the ones it takes out.
   */
  inFront: readonly Comment[];
  /** Where the left side of a loop ends, in front of which a comment is left in place; -1 where no comment is. */
  leftEnd: number;
  /** The comment in front of those that ends the ones trailing what a default is for, where one does. */
  trailing: Comment | undefined;
}

/**
 * A directive whose reach depends on what stands in front of it on its row:
 * the tool applies it to the lines `from` to `to` (1-based) when `reaches`
 * accepts the text between the row's start and the directive.
 */
interface Front {
  rowStart: number;
  at: number;
  reaches: (prefix: string) => boolean;
  from: number;
  to: number;
}

/**
 * Finds what the directives that stay need the removal to leave in place,
 * so that each applies to the same code afterwards, and keeps the comments
 * among it.
 *
 * Most directives reach lines: the line below a next-line directive
 * (`@ts-expect-error`, `eslint-disable-next-line`, ...), the lines a line
 * directive (`eslint-disable-line`, `nosemgrep` after code, ...) stands on,
 * the lines a coverage hint counts. Those lines are shielded: emptied, one
 * stays as an empty line, and none is joined to another — the removal edits
 * see to both (see ShieldedLines), so the comments on them go all the same.
 * Only a comment-only JSX container that would join such a line keeps its
 * comments, as a line break in its place would change what the element
 * renders. To the tools that only a line feed ends a line for (oxlint,
 * Semgrep, ast-grep, c8, Node's test runner, ast-v8-to-istanbul), a directive
 * reaches rows that can run over several of those lines, and their lines are
 * shielded as well.
 *
 * Other directives are read with the comments around them, and there a
 * comment has to stay:
 *
 * - below a tsc suppression, the first line each compiler cannot step over
 *   in front of the code (see tscReach);
 * - between a directive that only counts as the last comment before its
 *   target (`@deno-types`, a fall-through comment, ...), or a coverage hint
 *   that ast-v8-to-istanbul only applies to the node right after it, and
 *   that target, one comment (see Gap);
 * - in front of a directive that reaches the lines below only where it
 *   opens its row, one comment that keeps it from opening it, where those
 *   lines hold code (see Front);
 * - next to a suppression a formatter applies by where it stands on its
 *   line, a comment whose removal would change that: one spanning lines that
 *   would leave a line break next to it (see PLACED_BY_LINE), or one right
 *   beside it that keeps it from an end of its line (see
 *   PLACED_BY_NEIGHBOURS);
 * - in front of such a suppression in the head of a for-in or for-of
 *   statement, or in front of a default, the comment that ends the ones
 *   oxfmt takes out and prints in front of the code (see settleHoist);
 * - between the two nodes such a suppression stands between, where a
 *   formatter reads the comments there one after another, or reads on from
 *   the suppression past the tokens behind it, a comment that decides which
 *   of the nodes the suppression belongs to (see deciders, settleTie);
 * - behind a `no default` comment, the last comment up to the end of its
 *   switch, which oxlint would take for that comment otherwise;
 * - in front of a union or intersection type, the block comment on the
 *   type's line that makes dprint leave a pragma in front of the token before
 *   the type to the type's first member;
 * - a JSX comment container right after a directive in a container
 *   (`{/* prettier-ignore *​/}`, which applies to the next sibling);
 * - the last JSDoc comment of a node in JavaScript, where an earlier one
 *   that stays holds tags it keeps off the node;
 * - what an ast-grep suppression is keyed to (see astGrepReach).
 *
 * Each directive a comment carries shields what it reaches, whichever one
 * names the comment. Runs to a fixpoint because a comment kept here can
 * itself be a directive (when directives are being removed selectively).
 */
export function shieldDirectives(
  source: string,
  removed: Comment[],
  kept: Comment[],
  skipped: Comment[],
  context: ShieldContext,
): Shielding {
  const lineOffsets = lineStartOffsets(source);
  const totalLines = lineOffsets.length;
  const shieldedLines = new Set<number>();
  const blockingLines = new Set<number>();
  const gaps: Gap[] = [];
  const fronts: Front[] = [];
  const siblingTargets = new Set<Container>();
  /**
   * The suppressions that stay which a formatter places by their line (see
   * PLACED_BY_LINE), each with the comments it is read with (see commentsAround).
   */
  const placed = new Map<Comment, ReturnType<typeof commentsAround>>();
  /** Those of them one places by what stands right next to them (see PLACED_BY_NEIGHBOURS). */
  const placedByNeighbours = new Set<Comment>();
  /** Those of them Biome reads. */
  const readByBiome = new Set<Comment>();
  /**
   * The comments spanning lines behind the others across which Biome holds a
   * suppression back (see stretchHeldBack), and the stretches looked through.
   */
  const heldAcross = new Set<Comment>();
  const heldBack = new Set<Range>();
  /** Where the comments stand that Prettier or Biome reads a suppression with (see tiedBehind). */
  const tied: Range[] = [];
  /** The runs of comments on a line and the chains behind a suppression found so far (see formatters.ts). */
  const lineRuns: LineRuns = new Map();
  const chainEnds = new Map<number, number>();
  /** The comments spanning lines of the runs found so far, to the formatters and to Biome (see spanningInRun). */
  const spanningRuns = { plain: new Map<number, Comment[]>(), toBiome: new Map<number, Comment[]>() };
  /**
   * How many comments the suppressions of a stretch, or of a chain behind
   * one, were read with so far (see READING_BUDGET), and the spans whose
   * comments stay as they are for want of a reading.
   */
  const readings = new Map<string, number>();
  const crowded: Range[] = [];
  /**
   * The comments between such a suppression on a line of its own and the `;`
   * of its statement, where one of them shares its line with what precedes it.
   */
  const lineSharers: Comment[][] = [];
  /** The suppressions that a comment keeps oxfmt from taking out of the code (see Hoist). */
  const hoists: Hoist[] = [];
  const rowTails: Range[] = [];
  const shadows = new Set<Comment>();
  const astGrepReaches: AstGrepReach[] = [];
  const processed = new Set<Comment>();
  // The hints c8 and Node find in the text, until the comment holding one is known to stay.
  let pendingHints = source.includes("ignore next") ? textHints(source) : [];
  // The hints with a count that ast-v8-to-istanbul finds there, likewise.
  let pendingCounts = source.includes("ignore") ? countedHints(source) : [];
  // Where a comment tsc reads a suppression from ends: tsc stops there on its
  // way up from a diagnostic, as it does at a line it cannot step over.
  const suppressions = new Map<number, Comment[]>();
  for (const [comment, names] of context.directives) {
    if (names.some((name) => TSC_SUPPRESSIONS.has(name))) {
      suppressions.set(comment.endLine, [...(suppressions.get(comment.endLine) ?? []), comment]);
    }
  }
  let stillRemoved = removed;
  const removing = new Set(removed);
  let units: RemovalUnit[] | undefined;
  const currentUnits = (): RemovalUnit[] => (units ??= removalUnits(stillRemoved, context.containerOf));
  let rows: number[] | undefined;
  const rowOffsets = (): number[] => (rows ??= rowStartOffsets(source));
  /** The (1-based) line holding the offset. */
  const lineOf = (offset: number): number => lineIndexAt(lineOffsets, offset) + 1;
  /** Where the comment stands among the source's. */
  const indexOf = (comment: Comment): number =>
    firstIndexAtOrAfter(context.comments, comment.start, (other) => other.start);
  /** The comment holding the offset, where it is still to be removed. */
  const removalAt = (offset: number): Comment | undefined => {
    const holder = rangeAt(context.comments, offset);
    return holder !== undefined && removing.has(holder) ? holder : undefined;
  };
  /** The given (1-based) line, which the shields only name when the source has it, and the units on it. */
  const unitsOnLine = (line: number): LineUnits => {
    const start = lineOffsets[line - 1] as number;
    const end = lineOffsets[line] ?? source.length;
    return { start, end, units: currentUnits().filter((unit) => unit.start < end && unit.end > start) };
  };
  /** Whether the lines (1-based, inclusive, each one the source has) hold nothing but whitespace and comments. */
  const holdNoCode = (from: number, to: number): boolean => {
    const end = lineOffsets[to] ?? source.length;
    for (let index = lineOffsets[from - 1] as number; index < end; index += 1) {
      const comment = rangeAt(context.comments, index);
      if (comment !== undefined) index = comment.end - 1;
      else if (!isBlank(source[index] as string)) return false;
    }
    return true;
  };

  let added = false;
  const shieldLines = (from: number, to: number): void => {
    for (let line = from; line <= Math.min(to, totalLines); line += 1) {
      if (shieldedLines.has(line)) continue;
      shieldedLines.add(line);
      added = true;
    }
  };
  /** Shields the lines of the rows (0-based, inclusive) that only a line feed ends. */
  const shieldRows = (from: number, to: number): void => {
    const offsets = rowOffsets();
    const start = offsets[from];
    if (start !== undefined) shieldLines(lineOf(start), lineOf((offsets[to + 1] ?? source.length) - 1));
  };

  /** Where the code in front of the offset ends, past the comments and the blanks between the two. */
  const codeEndBefore = (offset: number): number => {
    let index = offset;
    for (;;) {
      while (index > 0 && isBlank(source[index - 1] as string)) index -= 1;
      const comment = rangeAt(context.comments, index - 1);
      if (comment === undefined) return index;
      index = comment.start;
    }
  };

  /** Whether a comment that is still to be removed stands within the span. */
  const holdsRemoval = (span: Range): boolean => {
    const next = stillRemoved[firstIndexAtOrAfter(stillRemoved, span.start, (other) => other.start)];
    return next !== undefined && next.end <= span.end;
  };

  /**
   * Whether one more suppression may be read with the comments of the span,
   * which those under the same key pay for together. The first always may.
   * Once the suppressions read took more than READING_BUDGET comments
   * between them, the comments of the span stay as they are instead.
   */
  const affords = (key: string, span: Range): boolean => {
    const spent = readings.get(key) ?? 0;
    if (spent > READING_BUDGET) {
      crowded.push(span);
      return false;
    }
    readings.set(key, spent + rangesWithin(context.comments, span).length);
    return true;
  };

  /**
   * The comments a suppression is read with between the nodes around it
   * (see commentsAround): none where no comment of the stretch is to be
   * removed, where the suppression leads the code behind it whatever stands
   * around, or where the stretch cannot afford another reading.
   */
  const readAround = (comment: Comment, everywhere: boolean): ReturnType<typeof commentsAround> => {
    const stretch = context.stretch(comment);
    return holdsRemoval(stretch) &&
      !opensLineWithItsRun(source, context.comments, comment, lineRuns) &&
      affords(`${stretch.start}:${stretch.end}`, stretch)
      ? commentsAround(source, context.comments, comment, stretch, everywhere)
      : UNREAD;
  };

  /** Collects what one of the directives the comment carries reaches. */
  const shieldReach = (comment: Comment, directive: string): void => {
    if (PLACED_BY_LINE.has(directive)) {
      // oxfmt, which reads the suppressions placed by their neighbours, goes
      // through the comments between two nodes everywhere.
      const everywhere = PLACED_BY_NEIGHBOURS.has(directive);
      placed.set(comment, readAround(comment, everywhere));
      // Biome holds its suppression back across the tokens behind it, where
      // a line break left in place of a comment would make it trail the node
      // in front of it.
      if (!everywhere) {
        readByBiome.add(comment);
        const stretch = context.heldBack(comment);
        if (!heldBack.has(stretch)) {
          heldBack.add(stretch);
          for (const other of rangesWithin(stillRemoved, stretch)) {
            if (LINE_TERMINATOR.test(other.text)) heldAcross.add(other);
          }
        }
      }
      if (directive !== "oxfmt-ignore") {
        // The suppressions of one chain, which ends where this one's does, pay together.
        const behind = tiedBehind(source, context.comments, comment, lineRuns, chainEnds);
        if (holdsRemoval(behind) && affords(`behind:${behind.end}`, behind)) tied.push(behind);
      }
      added = true;
    }
    if (PLACED_BY_NEIGHBOURS.has(directive)) {
      placedByNeighbours.add(comment);
      // Between the two sides of a for-in or for-of head, and between a
      // binding or a parameter and its default, oxfmt takes the comments
      // that open their line out and prints them in front of the statement
      // or the element — a suppression among them then suppresses nothing.
      // The first comment it leaves in place ends them, and keeps the ones
      // behind it where they are: a suppression among those leaves the code
      // behind it as written.
      const site = context.hoistSite(comment);
      if (site !== undefined) {
        const hoist = hoistInFront(
          rangesWithin(context.comments, { start: site.start, end: comment.start }),
          site.leftEnd,
        );
        if (hoist !== undefined) {
          hoists.push(hoist);
          added = true;
        }
      }
      // oxfmt takes the last comment in front of the `;` that ends a statement
      // for the statement's suppression: the comments from this one up to
      // such a `;` keep it from being that one, and the last of them stays.
      const codeStart = codeStartAfter(source, comment.end, context.skippable);
      if (codeStart > comment.end && source[codeStart] === ";") {
        gaps.push({ start: comment.end, end: codeStart, stays: "last", line: comment.endLine });
        // A suppression on a line of its own in front of such a `;` is left
        // for the statement after it where every comment from it to the `;`
        // opens its line as well. One that shares its line keeps it with
        // this statement (see settleSharers).
        const upToSemicolon = rangesWithin(context.comments, { start: comment.end, end: codeStart });
        if (opensItsLine(source, comment) && upToSemicolon.some((other) => !opensItsLine(source, other))) {
          lineSharers.push(upToSemicolon);
        }
        added = true;
      }
    }
    if (DPRINT_IGNORES.has(directive)) {
      // dprint leaves the comments right in front of a union or intersection
      // type to the type's first member where a block comment among them
      // starts on the line the type starts on, and a pragma in front of the
      // token before the type goes to that member with them. Without such a
      // comment the pragma is the type's, all of which is then left as
      // written. That comment is the last one in front of the type, and stays.
      const { end } = context.stretch(comment);
      const start = codeEndBefore(end);
      const last = context.comments[firstIndexAtOrAfter(context.comments, end, (other) => other.start) - 1] as Comment;
      const owned =
        context.unionStarts.has(end) &&
        comment.end <= start &&
        last.start >= start &&
        last.kind === "block" &&
        !source.slice(last.start, end).includes("\n");
      if (owned) {
        gaps.push({ start, end, stays: "last", line: comment.endLine });
        added = true;
      }
    }
    // oxlint's default-case takes the last comment from the start of the
    // switch's last clause to its closing brace for the switch's `no default`
    // comment, the code in between notwithstanding: the last comment behind
    // one stays, up to the end of every switch that reads it from there.
    for (const end of directive === "no-default" ? context.switchEnds(comment) : []) {
      gaps.push({ start: comment.end, end, stays: "last", line: comment.endLine });
      added = true;
    }
    const lastComment = isLastCommentDirective(comment, directive);
    const cast = CAST_DIRECTIVES.has(directive) && context.casts.has(comment);
    if (lastComment || cast || (NEXT_TOKEN_DIRECTIVES.has(directive) && hintsNextNode(comment.text))) {
      const codeStart = codeStartAfter(source, comment.end, context.skippable);
      if (codeStart > comment.end && codeStart < source.length) {
        gaps.push({
          start: comment.end,
          end: codeStart,
          stays: lastComment || cast ? "last" : "first",
          line: comment.endLine,
        });
        added = true;
      }
      if (lastComment) return;
    }
    if (TSC_SUPPRESSIONS.has(directive)) {
      const reach = tscReach(source, comment, lineOffsets, context.skippable, (line) =>
        suppressions.get(line)?.map((suppression) => removing.has(suppression)),
      );
      for (const line of reach.blocking) {
        if (blockingLines.has(line)) continue;
        blockingLines.add(line);
        added = true;
      }
      if (reach.target !== undefined) shieldLines(reach.target, reach.target);
    }
    // The row the comment ends on, for the tools that only a line feed ends
    // a line for (oxlint, Semgrep, tree-sitter, c8): a lone CR, U+2028 or
    // U+2029 — a line break to tsc and ESLint — ends no row, so a row can run
    // over several of the lines counted here.
    const endRow = lineIndexAt(rowOffsets(), comment.end - 1);
    // A line directive covers the lines it stands on, which no removal may
    // join to another (see joiningUnits): its rows, to those tools.
    if (coversOwnLine(directive)) shieldRows(lineIndexAt(rowOffsets(), comment.start), endRow);
    if (!isNextLineDirective(directive)) return;
    // In JSX, such a directive in braces applies to the sibling after it,
    // whatever line that is on (prettier leaves the element after
    // `{/* prettier-ignore */}` as is): a comment-only container standing
    // between them has to stay. Range and file pragmas target no sibling.
    const holder = context.containerOf.get(comment);
    if (holder?.next !== undefined && !siblingTargets.has(holder.next)) {
      siblingTargets.add(holder.next);
      added = true;
    }
    // A trailing formatter or scanner suppression (`a = [1]; // oxfmt-ignore`,
    // `secret(); // skipcq`) targets what it trails, not the line below it.
    // In JSX, the container holding the comment is what has to stand on
    // lines of its own.
    if (TRAILING_TARGETS_OWN_LINE.has(directive) && !occupiesWholeLines(source, holder ?? comment)) return;
    const below = rowOffsets()[endRow + 1];
    if (directive === "nosemgrep") {
      // Semgrep reads the rule ids of a `nosemgrep:` off the rest of the row,
      // which runs on where a lone CR or U+2028 ends the comment's line: what
      // stands there is part of the ids it reads.
      const nextLine = lineOffsets[comment.endLine] ?? source.length;
      if (nextLine < (below ?? source.length) && SEMGREP_RULE_IDS.test(comment.text)) {
        rowTails.push({ start: nextLine, end: below ?? source.length });
        added = true;
      }
      // Its reach is a matter of what precedes the marker on its row.
      if (below !== undefined) {
        const rowStart = rowOffsets()[endRow] as number;
        const ownRow = comment.text.slice(comment.text.lastIndexOf("\n") + 1);
        fronts.push({
          rowStart,
          at: Math.max(rowStart, comment.start),
          reaches: (prefix) => SEMGREP_PREVIOUS_LINE.test(prefix + ownRow),
          from: lineOf(below),
          to: lineOf((rowOffsets()[endRow + 2] ?? source.length) - 1),
        });
        added = true;
      }
      return;
    }
    // The line below the directive, and the row below it. oxlint covers the
    // rest of the row a next-line comment ends on as well, up to the end of
    // the row after it (`split_inclusive('\n')` and `lines()` in its
    // `disable_directives.rs`); on the file's last row it covers the rest of
    // the file, which no removal changes.
    shieldLines(comment.endLine + 1, comment.endLine + 1);
    if (below !== undefined) {
      shieldLines(
        OXLINT_NEXT_LINE.has(directive) ? comment.endLine + 1 : lineOf(below),
        lineOf((rowOffsets()[endRow + 2] ?? source.length) - 1),
      );
    }
    if (COUNTED_NEXT_LINE.has(directive)) {
      // monocart counts the lines below the comment's last (see monocartLines).
      const trailing = source.slice(comment.end, lineOffsets[comment.endLine] ?? source.length);
      const counted = monocartLines(comment.kind, comment.text, trailing);
      if (counted !== undefined) shieldLines(comment.endLine + 1, comment.endLine + counted);
    }
  };

  const collectShields = (): boolean => {
    added = false;
    for (const comment of [...kept, ...skipped]) {
      if (processed.has(comment)) continue;
      processed.add(comment);
      const shadow = context.shadows.get(comment);
      if (shadow !== undefined) shadows.add(shadow);
      if (comment.directive === undefined) continue;
      if (carriesAstGrepSuppression(comment.text)) {
        const reach = astGrepReach(source, rowOffsets(), comment, context.preceding.get(comment) as PrecedingNode);
        astGrepReaches.push(reach);
        if (reach.nextRow !== undefined && reach.nextRow.end > reach.nextRow.start) {
          shieldLines(lineOf(reach.nextRow.start), lineOf(reach.nextRow.end - 1));
        }
        added = true;
      }
      for (const directive of context.directives.get(comment) as readonly string[]) shieldReach(comment, directive);
    }
    // c8 ignores the row holding a hint, wherever on it, and from a hint that
    // opens its row the rows below it that the hint counts; Node's test
    // runner ignores the rows below it wherever it stands. A hint in a
    // comment that goes, goes with it.
    pendingHints = pendingHints.filter((hint) => {
      if (removalAt(hint.offset) !== undefined) return true;
      const offsets = rowOffsets();
      const row = lineIndexAt(offsets, hint.offset);
      shieldRows(row, row);
      if (hint.nodeRows > 0) shieldRows(row + 1, row + hint.nodeRows);
      const below = offsets[row + 1];
      if (below !== undefined) {
        fronts.push({
          rowStart: offsets[row] as number,
          at: hint.offset,
          reaches: opensRow,
          from: lineOf(below),
          to: lineOf((offsets[row + hint.rows + 1] ?? source.length) - 1),
        });
        added = true;
      }
      return false;
    });
    // ast-v8-to-istanbul leaves out the nodes that start on the row of a hint
    // with a count, wherever on it the hint stands, or on one of the rows the
    // hint counts below it.
    pendingCounts = pendingCounts.filter((hint) => {
      if (removalAt(hint.offset) !== undefined) return true;
      const row = lineIndexAt(rowOffsets(), hint.offset);
      shieldRows(row, row + hint.rows);
      return false;
    });
    return added;
  };

  /** Takes those of the comments that are still being removed out of the removal and keeps them, each once. */
  const protect = (group: readonly Comment[]): void => {
    const staying = [...new Set(group)].filter((comment) => removing.has(comment));
    if (staying.length === 0) return;
    for (const comment of staying) removing.delete(comment);
    stillRemoved = stillRemoved.filter((comment) => removing.has(comment));
    kept.push(...staying);
    units = undefined;
  };

  /**
   * Shields what a directive reaches below its row where it opens the row,
   * and sees to it that the removal does not make it open one: with the
   * comments in front of it gone, the directive would newly reach those
   * lines. Where they hold no code, that changes nothing as long as they
   * stay lines, so they are shielded as well; where they do, the comment in
   * front that keeps the directive from opening its row stays.
   */
  const settleFront = (front: Front): void => {
    const prefix = source.slice(front.rowStart, front.at);
    if (!front.reaches(prefix)) {
      const inFront = currentUnits().filter((unit) => unit.start < front.at && unit.end > front.rowStart);
      /** The prefix once the units are deleted, all but `staying`. */
      const without = (staying?: RemovalUnit): string => {
        let text = "";
        let cursor = front.rowStart;
        for (const unit of inFront) {
          if (unit === staying) continue;
          text += source.slice(cursor, Math.max(cursor, unit.start));
          cursor = Math.min(front.at, unit.end);
        }
        return text + source.slice(cursor, front.at);
      };
      if (!front.reaches(without())) return;
      if (!holdNoCode(front.from, front.to)) {
        protect((inFront.findLast((unit) => !front.reaches(without(unit))) as RemovalUnit).comments);
        return;
      }
    }
    shieldLines(front.from, front.to);
  };

  /** Keeps the comment a gap needs, unless one that stays already serves. */
  const settleGap = (gap: Gap): void => {
    const within: Comment[] = [];
    for (
      let index = firstIndexAtOrAfter(context.comments, gap.start, (comment) => comment.start);
      (context.comments[index]?.start ?? gap.end) < gap.end;
      index += 1
    ) {
      within.push(context.comments[index] as Comment);
    }
    const first = within[0];
    if (gap.stays === "last" || first === undefined) {
      protect(within.slice(-1));
    } else {
      // Any comment keeps ast-v8-to-istanbul's hint without a target. One on
      // the hint's own line also keeps monocart from counting a line below
      // the hint (see monocartLines), so where the first stands there, only a
      // comment of that line serves.
      const serving = first.line === gap.line ? within.filter((comment) => comment.line === gap.line) : within;
      if (serving.every((comment) => removing.has(comment))) protect([first]);
    }
  };

  /**
   * Whether something that stays shares a line with the comment, in front of
   * it where `step` is -1 and behind it where it is 1. A removal on the way
   * leaves nothing: what stands past a single-line one moves up to the
   * comment, and one that spans lines, or runs to the end of its line, cuts
   * the line off there.
   */
  const sharesLineWithWhatStays = (comment: Comment, step: 1 | -1): boolean => {
    for (
      let index = step === 1 ? comment.end : comment.start - 1;
      index >= 0 && index < source.length && !LINE_TERMINATOR.test(source[index] as string);
      index += step
    ) {
      const holder = removalAt(index);
      if (holder !== undefined) {
        if (holder.kind === "line" || LINE_TERMINATOR.test(holder.text)) return false;
        index = step === 1 ? holder.end - 1 : holder.start;
      } else if (!isBlank(source[index] as string)) {
        return true;
      }
    }
    return false;
  };

  /**
   * Keeps one of the comments (see lineSharers) sharing its line with
   * something in front of it that stays, unless one that stays does already:
   * the first that shares its line, and the comment in front of it.
   */
  const settleSharers = (comments: readonly Comment[]): void => {
    if (comments.some((comment) => !removing.has(comment) && sharesLineWithWhatStays(comment, -1))) return;
    const sharing = comments.findIndex((comment) => !opensItsLine(source, comment));
    protect(comments.slice(Math.max(0, sharing - 1), sharing + 1));
  };

  /**
   * What the comments at a place where oxfmt takes comments out of the code
   * (see Hoist) decide for a suppression behind them, if anything. In a loop
   * head oxfmt reads every comment from the statement's start on, and leaves
   * one in front of the end of the left side in place. In front of a
   * default it has printed the comments trailing what the default is for by
   * then: the ones up to the first that opens its line, or through the first
   * that ends its line (see deciders in formatters.ts).
   */
  const hoistInFront = (comments: readonly Comment[], leftEnd: number | undefined): Hoist | undefined => {
    let inFront = comments;
    let trailing: Comment | undefined;
    if (leftEnd === undefined) {
      const touched = comments.findIndex((other) => touchesLineEdge(source, other));
      if (touched === -1) return undefined;
      trailing = comments[touched] as Comment;
      inFront = comments.slice(opensItsLine(source, trailing) ? touched : touched + 1);
    }
    const stays = (other: Comment): boolean => other.start <= (leftEnd ?? -1) || !opensItsLine(source, other);
    return inFront.some(stays) ? { inFront, leftEnd: leftEnd ?? -1, trailing } : undefined;
  };

  /**
   * Keeps the comment that ends what oxfmt takes out of the code in front of
   * a suppression (see Hoist): the first of the comments in front of it that
   * stands in front of the end of a loop's left side, or that does not open
   * its line — with the comment before it, where that is all it shares its
   * line with, and it would open the line without. In front of a default,
   * the comment that ends the ones trailing what the default is for stays
   * too, or the one kept would become one of them.
   */
  const settleHoist = ({ inFront, leftEnd, trailing }: Hoist): void => {
    const at = inFront.findIndex((other) => other.start <= leftEnd || !opensItsLine(source, other));
    const ending = inFront[at] as Comment;
    const held = ending.start <= leftEnd || sharesLineWithWhatStays(ending, -1);
    protect([...inFront.slice(held ? at : at - 1, at + 1), ...(trailing === undefined ? [] : [trailing])]);
  };

  /**
   * The removals in the run of comments around the given one (see
   * PLACED_BY_LINE), and among the comments it is read with, that would
   * leave a line break in their place (see leavesLineBreak).
   */
  const lineBreakLeavers = (comment: Comment, around: ReturnType<typeof commentsAround>): Comment[] => {
    const inRun = spanningInRun(indexOf(comment), readByBiome.has(comment) ? SAME_LINE_GAP_TO_BIOME : SAME_LINE_GAP);
    const read = new Set([...inRun, ...around.before.flat(), ...around.after.flat()]);
    return [...read].filter(leavesLineBreak);
  };

  /**
   * The comments spanning lines in the run around the comment at the index,
   * which the gaps the pattern matches hold together: the ones that can
   * leave a line break. A run is walked once for all of its comments.
   */
  const spanningInRun = (at: number, gap: RegExp): Comment[] => {
    const runs = gap === SAME_LINE_GAP ? spanningRuns.plain : spanningRuns.toBiome;
    const known = runs.get(at);
    if (known !== undefined) return known;
    const glued = (index: number): boolean =>
      gap.test(source.slice((context.comments[index] as Comment).end, (context.comments[index + 1] as Comment).start));
    let first = at;
    while (first > 0 && glued(first - 1)) first -= 1;
    let last = at;
    while (last + 1 < context.comments.length && glued(last)) last += 1;
    const spanning = context.comments.slice(first, last + 1).filter((other) => LINE_TERMINATOR.test(other.text));
    for (let index = first; index <= last; index += 1) runs.set(index, spanning);
    return spanning;
  };

  /**
   * Whether removing the comment would leave a line break in its place: it
   * spans lines, with something that stays in front of it on its first line
   * and something behind it on its last.
   */
  const leavesLineBreak = (comment: Comment): boolean =>
    removing.has(comment) &&
    LINE_TERMINATOR.test(comment.text) &&
    !closesItsLine(source, comment) &&
    sharesLineWithWhatStays(comment, -1);

  /**
   * Keeps what holds a suppression to its node among the comments behind it
   * that Prettier or Biome reads it with (see tiedBehind): a comment whose
   * line break would make one that stays open its line, and one that opens
   * its line or ends it, the first, unless one that stays does then.
   */
  const settleTie = (span: Range): void => {
    const behind = rangesWithin(context.comments, span);
    protect(behind.filter(leavesLineBreak));
    const breakers = behind.filter((comment) => touchesLineEdge(source, comment));
    // A comment that stays opens its line, or ends it, once the removals next to it are gone.
    const served = behind.some(
      (comment) =>
        !removing.has(comment) && !(sharesLineWithWhatStays(comment, -1) && sharesLineWithWhatStays(comment, 1)),
    );
    if (!served) protect(breakers.slice(0, 1));
  };

  /**
   * The removals right next to the given comment on its line (see
   * PLACED_BY_NEIGHBOURS) that would leave it the first thing on that line,
   * or the last, where it is not.
   */
  const edgeMakers = (comment: Comment): Comment[] => {
    const at = indexOf(comment);
    return [-1 as const, 1 as const].flatMap((step) => {
      const neighbour = context.comments[at + step];
      if (neighbour === undefined || !removing.has(neighbour)) return [];
      const gap = step === 1 ? source.slice(comment.end, neighbour.start) : source.slice(neighbour.end, comment.start);
      return isBlankWithinLine(gap) && !sharesLineWithWhatStays(comment, step) ? [neighbour] : [];
    });
  };

  /** Protects what the shields collected so far hold in place; true when that kept anything. */
  const protectShields = (): boolean => {
    const removingBefore = stillRemoved.length;
    for (const front of fronts) settleFront(front);
    // A comment that would join a shielded line to another leaves its line
    // breaks behind; a container's braces have none to leave without
    // changing what the element renders, so they stay.
    for (const line of currentUnits().some((unit) => unit.braces) ? shieldedLines : []) {
      for (const unit of joiningUnits(source, unitsOnLine(line))) {
        if (unit.braces) protect(unit.comments);
      }
    }
    for (const line of blockingLines) protect(lineOpeningGroup(source, unitsOnLine(line)));
    for (const gap of gaps) settleGap(gap);
    for (const sharers of lineSharers) settleSharers(sharers);
    for (const hoist of hoists) settleHoist(hoist);
    // Where too many suppressions would be read with the same comments, those stay.
    for (const span of crowded) protect(rangesWithin(stillRemoved, span));
    protect([...shadows]);
    for (const target of siblingTargets) protect(target.comments);
    for (const tail of rowTails) {
      protect(commentsOf(currentUnits().filter((unit) => unit.start >= tail.start && unit.start < tail.end)));
    }
    for (const reach of astGrepReaches) protect(commentsOf(currentUnits().filter((unit) => reach.holds(unit))));
    // Last, and until nothing more stays: what a removal would leave next to
    // a suppression depends on what else stays on its line.
    let settling: number;
    do {
      settling = stillRemoved.length;
      for (const [comment, around] of placed) {
        protect(lineBreakLeavers(comment, around));
        if (placedByNeighbours.has(comment)) protect(edgeMakers(comment));
        protect(deciders(source, context.comments, comment, around, (other) => !removing.has(other)));
      }
      protect([...heldAcross].filter(leavesLineBreak));
      for (const behind of tied) settleTie(behind);
    } while (stillRemoved.length < settling);
    return stillRemoved.length < removingBefore;
  };

  collectShields();
  while (protectShields()) {
    if (!collectShields()) break;
  }
  if (stillRemoved.length !== removed.length) {
    kept.sort(byStart);
  }
  return { removed: stillRemoved, lines: shieldedLines };
}

/**
 * Offset of the first character at or after `from` that is neither
 * whitespace nor inside one of the (sorted, non-overlapping) ranges, or the
 * source length when only ranges follow. `from` lies past the start of at
 * least one range (the directive the search is for); when the closest of
 * them runs past `from` — a block comment opened on the directive's line —
 * the search resumes at its end.
 */
function codeStartAfter(source: string, from: number, ranges: readonly Range[]): number {
  let next = firstIndexAtOrAfter(ranges, from, (range) => range.start);
  let index = Math.max(from, (ranges[next - 1] as Range).end);
  while (index < source.length) {
    const range = ranges[next];
    if (range !== undefined && range.start === index) {
      index = range.end;
      next += 1;
    } else if (isBlank(source[index] as string)) {
      index += 1;
    } else {
      return index;
    }
  }
  return source.length;
}

/**
 * What a tsc suppression needs left in place below it. Looking for the
 * suppression a diagnostic falls under, a compiler goes up from the
 * diagnostic's line over the lines it reads as blank or as a `//` comment
 * (see TSC_PASSABLE_LINES) and takes the first suppression it meets. So a
 * suppression applies to the first line below it that the compiler cannot
 * step over:
 *
 * - where that is the line the code below starts on, the line is the
 *   suppression's `target`, which no removal may pull more code onto;
 * - where a line in between stops the compiler first — one opening with a
 *   block comment, say — the suppression has no target for that compiler,
 *   and the line is `blocking`: deleting it would let the suppression reach
 *   the code instead;
 * - where another suppression ends on a line in between, that one takes the
 *   diagnostics from below, and this one reaches nothing past it. The line
 *   is blocking while that suppression is being removed (`suppressions`
 *   tells, for a line, whether each suppression ending on it is).
 *
 * The two compilers can stop at different lines: a line holding only a
 * vertical tab stops tsc 7, while tsc 6 searches on to the next line it
 * cannot pass.
 */
function tscReach(
  source: string,
  comment: Comment,
  lineOffsets: readonly number[],
  ranges: readonly Range[],
  suppressions: (line: number) => boolean[] | undefined,
): { blocking: number[]; target: number | undefined } {
  // A suppression applies from the line below it on, so code sharing its line
  // (`/* @ts-ignore */ foo();`) does not end the search.
  const codeStart = codeStartAfter(source, lineOffsets[comment.endLine] ?? source.length, ranges);
  if (codeStart >= source.length) return { blocking: [], target: undefined };
  const codeLine = lineIndexAt(lineOffsets, codeStart) + 1;
  const blocking: number[] = [];
  let target: number | undefined;
  for (const passable of TSC_PASSABLE_LINES) {
    let line = comment.endLine + 1;
    for (; line < codeLine; line += 1) {
      const removing = suppressions(line);
      if (removing === undefined && passable.test(source.slice(lineOffsets[line - 1], lineOffsets[line]))) continue;
      // A suppression that stays stops the compiler whatever is removed.
      if (removing?.includes(false) !== true) blocking.push(line);
      break;
    }
    if (line === codeLine) target = codeLine;
  }
  return { blocking, target };
}

/** A line, from its start to the next line's (past its line break), with the removal units holding part of it. */
interface LineUnits extends Range {
  units: RemovalUnit[];
}

/**
 * The removals on the given line when one of them opens it (holds its first
 * non-whitespace character), so that deleting them would change how the
 * line starts. None when something that survives opens the line instead, or
 * nothing on it is to be removed.
 */
function lineOpeningGroup(source: string, line: LineUnits): Comment[] {
  let first = line.start;
  while (first < line.end && isBlank(source[first] as string)) first += 1;
  return line.units.some((unit) => unit.start <= first && first < unit.end) ? commentsOf(line.units) : [];
}

/**
 * The removal units that would join the given line to another: they reach
 * past one of its ends, with something other than whitespace beyond them on
 * the line they run into. Deleting such a comment takes its line breaks
 * along, so what stands beyond it can land on the line, or what stands on
 * the line move off it, and a directive covering the line would cover other
 * code — unless line breaks of its own take its place (see applyEdits).
 */
function joiningUnits(source: string, line: LineUnits): RemovalUnit[] {
  return line.units.filter(
    (unit) =>
      (unit.end > line.end && !closesItsLine(source, unit)) || (unit.start < line.start && !opensItsLine(source, unit)),
  );
}

// The next-line directives oxlint reads.
const OXLINT_NEXT_LINE = new Set(["eslint-disable-next-line", "oxlint-disable-next-line"]);

/**
 * Whether the directive covers the lines it stands on: the `-line` forms of
 * the suppressions (`eslint-disable-line`, `tslint:disable-line`, ...), the
 * ones that cover the line holding them (see OWN_LINE_DIRECTIVES), and the
 * `ignore next` hints c8 and monocart count lines for (see
 * COUNTED_NEXT_LINE): they ignore the line holding one, from the hint on for
 * monocart, along with the lines below it.
 */
function coversOwnLine(name: string): boolean {
  return (
    (name.endsWith("-line") && !name.endsWith("-next-line")) ||
    OWN_LINE_DIRECTIVES.has(name) ||
    COUNTED_NEXT_LINE.has(name)
  );
}

// Suppressions that apply to the line holding them: Semgrep's to findings
// that start on it, CodeQL's `lgtm` to its alerts up to the comment,
// DeepSource's, SonarQube's, gitleaks', TruffleHog's and detect-secrets' to
// the line, and codespell's to its words.
const OWN_LINE_DIRECTIVES = new Set([
  "nosemgrep",
  "lgtm",
  "skipcq",
  "NOSONAR",
  "gitleaks:allow",
  "trufflehog:ignore",
  "pragma-allowlist-secret",
  "codespell:ignore",
]);

// Semgrep applies a `nosemgrep` to the line below where nothing but
// non-alphanumerics precede it on its line (`nosem_previous_line_re` in its
// Nosemgrep.ml): `// nosemgrep: rule-id` and `}); // nosemgrep` cover the next
// line, `// TODO nosemgrep` and `foo(); // nosemgrep` only their own.
const SEMGREP_PREVIOUS_LINE = /^[^a-zA-Z0-9]* *nosem(?:grep)?/i;
// A `nosemgrep` that names the rules it is for.
const SEMGREP_RULE_IDS = /nosem(?:grep)?[:=]/i;

// These suppressions only apply to the following node/line when they stand on
// their own line — trailing after code they target (at most) their own line.
// Other next-line directives (`@ts-ignore`, `no-dd-sa`, ...) target the next
// line even when they trail code.
const TRAILING_TARGETS_OWN_LINE = new Set([
  "prettier-ignore",
  "oxfmt-ignore",
  "dprint-ignore",
  "lgtm",
  "codeql",
  "skipcq",
]);

// The suppressions a formatter applies by where the comment stands on its
// line. Prettier attaches a comment that ends its line to the code in front
// of it, where some stands on that line, and one that opens its line to the
// code after it (`isOwnLineComment` and `isEndOfLineComment` in its
// comments/attach.js), and a `prettier-ignore` attached that way keeps the
// statement it trails, or the node it leads, as written; oxfmt and Biome
// place their suppressions the same way. All three take the comments that
// only blanks hold apart as one run, and look for the line break in front of
// the run and behind it, so a line break inside a comment of the run counts
// for nothing: in `a( 1,2 ); /* note\n*/ // prettier-ignore` the
// suppression trails the call. Deleting the note for a line break would put
// the suppression on a line of its own, where it applies to the statement
// below instead, so a comment of the run that would leave a line break
// stays. Comments further off decide as well (see formatters.ts): oxfmt,
// and Biome between the members of a union type, go through the comments
// between two nodes one after another, the tokens in between
// notwithstanding; Prettier reads a suppression with code on both sides of
// it up to the node behind it, past opening parentheses; and Biome, which
// drops the parentheses around an expression first, holds a suppression
// back across the tokens behind it. dprint goes by the comments in front of
// a node wherever they stand, and is not among them. Checked against
// Prettier 3.8.4 and 3.10.1, oxfmt 0.79.0 and 0.80.0 and Biome 2.6.8 and
// 2.6.9; Rome placed its suppressions as Biome does.
const PLACED_BY_LINE = new Set(["prettier-ignore", "oxfmt-ignore", "biome-ignore", "rome-ignore"]);
// A suppression that is read with no comment around it (see commentsAround).
const UNREAD: ReturnType<typeof commentsAround> = { before: [], after: [], target: [] };
// How many comments the suppressions that stand between the same two nodes,
// or in front of the same comments, may be read with between them before the
// comments there simply stay. Each suppression is read with every comment
// around it, so the work grows with the product of the two: a stretch that
// holds thousands of suppressions would take time and memory by their
// square. Code has a handful of comments between two nodes, and one
// suppression among them, which is always read.
const READING_BUDGET = 4096;
// What holds two comments of one run apart: blanks, and no line feed.
const SAME_LINE_GAP = /^[^\S\n]*$/;
// Biome drops the parentheses around an expression before it reads the
// comments, so an opening parenthesis holds no run apart to it: in
// `d ?? /* note\n*/ ( /* biome-ignore format: x */`, a line break in place
// of the note would put the suppression on a line of its own.
const SAME_LINE_GAP_TO_BIOME = /^(?:[^\S\n]|\()*$/;
// oxfmt, which honours `prettier-ignore` as well, goes by what stands right
// next to the comment instead: oxc's parser notes for every comment whether a
// line break precedes it and whether one follows it, another comment on its
// line in between included. So a suppression has to stay the first thing on
// its line, or the last, exactly where it is one, and a comment next to it
// whose removal would make it one stays: after `break` on the line above,
// `/* note */ /* oxfmt-ignore */ ;` ignores nothing, and `/* oxfmt-ignore */ ;`
// alone on that line the statement below it. oxfmt also suppresses a
// statement whose last comment in front of its `;` is a suppression trailing
// the code (`is_node_suppressed` in its formatter/comments.rs, for the `;`
// that semicolon-less code opens the next line with), so the last comment
// between a suppression and such a `;` stays as well: below
// `import { a,b } from "m" // oxfmt-ignore`, a comment in front of the `;`
// on the next line keeps the import formatted.
const PLACED_BY_NEIGHBOURS = new Set(["prettier-ignore", "oxfmt-ignore"]);

// The suppressions tsc looks past blank and `//` lines for (see tscReach).
// They stay next-line directives as well: Flow, which honours them in
// TypeScript files, applies them to the very next line.
const TSC_SUPPRESSIONS = new Set(["@ts-ignore", "@ts-expect-error"]);

// The lines each compiler steps over on its way up from a diagnostic to a
// suppression, matched against the whole line, line break included. tsc 6
// trims the line and accepts nothing or a `//` comment; tsc 7 accepts only
// spaces and tabs before the line break or the `//`.
const TSC_PASSABLE_LINES = [/^\s*(?:\/\/|$)/, /^[ \t]*(?:[\r\n]|\/\/)/];

// Directives that only count while no other comment sits between them and
// their target: deno_graph reads `@deno-types`/`@ts-types` from the last
// comment before an import, ts-prune and graphql-tag-pluck from the closest
// leading comment, and ESLint's no-fallthrough and default-case from the last
// comment before the next case or the closing brace. JetBrains IDEs take a
// `noinspection` suppression from the comment right in front of a statement,
// past whitespace alone (`getStatementToolSuppressedIn` in the platform's
// SuppressionUtil), and a `language=` injection from the comment in front of
// the literal. Deleting every comment in that gap would newly activate such a
// directive, so the last one of them stays, trailing comments in front of
// the code included. With no code left there is nothing to target, and the
// switch-clause comments are only detected in front of the `case`, `default`
// or `}` their rules read them before.
const LAST_COMMENT_DIRECTIVES = new Set([
  "@deno-types",
  "@ts-types",
  "ts-prune-ignore-next",
  "GraphQL",
  "fallthrough",
  "no-default",
  "noinspection",
  "language-injection",
]);

function isLastCommentDirective(comment: Comment, directive: string): boolean {
  // `//file:noinspection` suppresses for the whole file, wherever the code is.
  return LAST_COMMENT_DIRECTIVES.has(directive) && !(directive === "noinspection" && /^\/\/file:/.test(comment.text));
}

// The JSDoc type casts prettier keeps the parentheses of (see the rule in
// directives.ts): it does while nothing but whitespace stands between the
// comment and the parenthesis (`text.slice(previousCommentEnd, start).trim()`
// in its parse/postprocess), under its Babel, acorn and meriyah parsers. A
// comment in between leaves the cast out of effect, and prettier drops
// redundant parentheses there, so the last comment of that gap stays.
const CAST_DIRECTIVES = new Set(["@type", "@satisfies"]);

// The coverage hints ast-v8-to-istanbul, Vitest's v8 provider, applies to the
// node that starts at the very token after them, where it reads them (see
// hintsNextNode): with another comment in between, the hint has no target,
// and deleting every comment there would bring it into effect. One comment of
// the gap up to the code stays, on top of the lines below the hint, which c8,
// Node and monocart count.
const NEXT_TOKEN_DIRECTIVES = new Set([
  "istanbul-ignore-next",
  "istanbul-ignore-if",
  "istanbul-ignore-else",
  "c8-ignore-next",
  "c8-ignore-if",
  "c8-ignore-else",
  "v8-ignore-next",
  "v8-ignore-if",
  "v8-ignore-else",
  "node:coverage-ignore",
  "node:coverage-ignore-if",
  "node:coverage-ignore-else",
]);

// Directives that target the line or node directly below them. File- and
// range-scoped pragmas (`istanbul-ignore-file`, `c8-ignore-start`, ...) are
// absent: they do not target the following line, so they never shield it.
// They go by their names here: Vitest's v8 provider reads a range hint
// spelled out on any line of this file, and would drop the rest of the file
// from this project's coverage. So are the coverage hints no tool counts
// lines for by their name — the `istanbul` ones and the `if` and `else`
// forms, which istanbul and ast-v8-to-istanbul alone read, and apply to a
// node wherever its line is (see NEXT_TOKEN_DIRECTIVES).
const NEXT_LINE_DIRECTIVES = new Set([
  "@ts-ignore",
  "@ts-expect-error",
  "biome-ignore",
  "deno-lint-ignore",
  "deno-fmt-ignore",
  "deno-coverage-ignore",
  "prettier-ignore",
  "oxfmt-ignore",
  "dprint-ignore",
  "rome-ignore",
  "c8-ignore-next",
  "v8-ignore-next",
  "node:coverage-ignore",
  // Directives that hang off the node or line directly below them: the line
  // below stays a line, so that no code moves up under them.
  "million-ignore",
  "@million-skip",
  "@million-jsx-skip",
  "deepcode-ignore",
  "skipcq",
  "lgtm",
  "codeql",
  "nosemgrep",
  "no-dd-sa",
  "datadog-disable",
  "@next-codemod-error",
  "@next-codemod-ignore",
  "$FlowFixMe",
  "$FlowExpectedError",
  "$FlowIssue",
  "$FlowIgnore",
  "pragma-allowlist-nextline-secret",
  "cspell:disable-next",
  "HTML",
]);

function isNextLineDirective(name: string): boolean {
  return name.endsWith("-next-line") || NEXT_LINE_DIRECTIVES.has(name);
}

// The coverage pragmas a line count after `ignore next` applies to: c8
// (v8-to-istanbul), Node's test-runner coverage and monocart-coverage-reports
// count lines, each in its own way (see coverage.ts). ast-v8-to-istanbul,
// Vitest's v8 provider, counts the rows behind a hint of any tool's, an
// istanbul one included, which it finds by searching the text (see
// countedHints); those rows are shielded apart from the names here. The
// istanbul provider applies a hint to the next node whatever count follows.
// Everything else — `@ts-expect-error`, `eslint-disable-next-line` and
// friends — covers exactly one line too, no matter what prose about the
// calls to "ignore next" appears in the reason text.
const COUNTED_NEXT_LINE = new Set(["c8-ignore-next", "v8-ignore-next", "node:coverage-ignore"]);
