import { pathToFileURL } from "node:url";
import { convert } from "ast-v8-to-istanbul";
import v8ToIstanbul from "v8-to-istanbul";
import { parseAstAsync } from "vitest/node";

/** What V8 reports for a source that never ran: one block over all of it, entered no times. */
function neverRun(source: string) {
  return { functionName: "", isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: source.length, count: 0 }] };
}

/**
 * The rows (1-based) of the source that c8 leaves out of its report: the ones
 * v8-to-istanbul, the converter c8 reports with, marks as ignored. Every row
 * is given as never run, so the only rows that come out covered are the
 * ignored ones.
 */
export async function ignoredByC8(source: string): Promise<number[]> {
  const converter = v8ToIstanbul("/main.js", 0, { source });
  await converter.load();
  converter.applyCoverage([neverRun(source)]);
  const [file] = Object.values(converter.toIstanbul());
  return Object.entries(file?.s ?? {})
    .filter(([, count]) => count > 0)
    .map(([row]) => Number(row) + 1);
}

/**
 * The calls standing as statements of their own (`a();`, `b();`, ...) that
 * Vitest's v8 provider leaves out of its report: the ones ast-v8-to-istanbul,
 * the converter it reports with, drops for an ignore hint. The source is
 * given as never run, and parsed the way the provider parses it.
 */
export async function callsIgnoredByVitest(source: string): Promise<string[]> {
  const coverage = await convert({
    code: source,
    ast: parseAstAsync(source),
    // The converter turns the URL into a path, which has to be absolute on the platform: with a drive on Windows.
    coverage: { url: pathToFileURL("main.js").href, functions: [neverRun(source)] },
  });
  const [file] = Object.values(coverage);
  const reported = new Set(Object.values(file?.statementMap ?? {}).map(({ start }) => `${start.line}:${start.column}`));
  // The converter numbers the rows that a line feed ends, and the columns from the row's start.
  const position = (offset: number): string => {
    const rowStart = source.lastIndexOf("\n", offset - 1) + 1;
    return `${source.slice(0, rowStart).split("\n").length}:${offset - rowStart}`;
  };
  return [...source.matchAll(/(?<![\w.])[a-z]\(\)(?=;)/g)]
    .filter((call) => !reported.has(position(call.index)))
    .map((call) => call[0]);
}
