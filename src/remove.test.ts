import { describe, it, expect } from "vitest";
import { removeComments } from "./remove.js";
import { scanComments } from "./scanner.js";

describe("removeComments", () => {
  it("removes a whole-line comment including its line", () => {
    const result = removeComments("// gone\nconst x = 1;\n");

    expect(result.code).toBe("const x = 1;\n");
    expect(result.removed).toHaveLength(1);
    expect(result.changed).toBe(true);
  });

  it("removes an indented whole-line comment", () => {
    const result = removeComments("function f() {\n  // gone\n  return 1;\n}\n");

    expect(result.code).toBe("function f() {\n  return 1;\n}\n");
  });

  it("removes a trailing comment and the gap before it", () => {
    const result = removeComments("const x = 1; // gone\n");

    expect(result.code).toBe("const x = 1;\n");
  });

  it("removes a multi-line block comment occupying whole lines", () => {
    const result = removeComments("/**\n * docs\n */\nconst x = 1;\n");

    expect(result.code).toBe("const x = 1;\n");
  });

  it("keeps tokens apart when a block comment separates them", () => {
    const result = removeComments("const a = 1;/* gone */const b = 2;\n");

    expect(result.code).toBe("const a = 1; const b = 2;\n");
  });

  it("collapses the gap of an inline comment surrounded by spaces", () => {
    const result = removeComments("const a = 1; /* gone */ const b = 2;\n");

    expect(result.code).toBe("const a = 1; const b = 2;\n");
  });

  it("removes a comment at the start of a line before code", () => {
    const result = removeComments("/* gone */ const x = 1;\n");

    expect(result.code).toBe("const x = 1;\n");
  });

  it("preserves indentation when removing a leading inline comment", () => {
    const result = removeComments("  /* gone */ return 1;\n");

    expect(result.code).toBe("  return 1;\n");
  });

  it("keeps a line break where a removed multi-line comment separated code", () => {
    const result = removeComments("const x = 1 /* gone\nstill gone */ + 2;\n");

    expect(result.code).toBe("const x = 1\n + 2;\n");
  });

  it("does not merge statements separated only by a multi-line comment", () => {
    const result = removeComments("const a = 1/* note\nspanning lines */const b = 2;\n");

    expect(result.code).toBe("const a = 1\nconst b = 2;\n");
  });

  it("preserves automatic semicolon insertion after return", () => {
    const result = removeComments("function f() {\n  return /* explanation\n over two lines */ g();\n}\n");

    expect(result.code).toBe("function f() {\n  return\n g();\n}\n");
  });

  it("still collapses a single-line block comment between code without a line break", () => {
    const result = removeComments("const x = f(/* arg */ 1);\n");

    expect(result.code).toBe("const x = f(1);\n");
  });

  it("handles several comments on the same line", () => {
    const result = removeComments("const a = 1; /* one */ const b = 2; // two\n");

    expect(result.code).toBe("const a = 1; const b = 2;\n");
  });

  it("drops a line that only contained two block comments", () => {
    const result = removeComments("/* a */ /* b */\nconst x = 1;\n");

    expect(result.code).toBe("const x = 1;\n");
  });

  it("returns the source unchanged when there is nothing to remove", () => {
    const source = "const x = 1;\n";
    const result = removeComments(source);

    expect(result.code).toBe(source);
    expect(result.changed).toBe(false);
    expect(result.removed).toEqual([]);
  });

  it("returns the source unchanged when every comment is protected", () => {
    const source = "// @ts-nocheck\nconst x = 1;\n";
    const result = removeComments(source);

    expect(result.code).toBe(source);
    expect(result.changed).toBe(false);
    expect(result.kept).toHaveLength(1);
  });

  it("produces an empty file when the source was only comments", () => {
    expect(removeComments("// one\n// two\n").code).toBe("");
  });

  it("handles a comment on the last line without a trailing newline", () => {
    expect(removeComments("const x = 1;\n// gone").code).toBe("const x = 1;\n");
    expect(removeComments("const x = 1; // gone").code).toBe("const x = 1;");
  });

  it("preserves CRLF line endings", () => {
    const result = removeComments("const x = 1; // gone\r\nconst y = 2;\r\n");

    expect(result.code).toBe("const x = 1;\r\nconst y = 2;\r\n");
  });

  it("removes whole CRLF comment lines", () => {
    const result = removeComments("// gone\r\nconst x = 1;\r\n");

    expect(result.code).toBe("const x = 1;\r\n");
  });

  it("inserts a CRLF line break when splitting code around a CRLF multi-line comment", () => {
    const result = removeComments("const a = 1 /* gone\r\nstill gone */ + 2;\r\n");

    expect(result.code).toBe("const a = 1\r\n + 2;\r\n");
  });

  it("does not touch comment-looking text inside strings or templates", () => {
    const source = 'const s = "// keep";\nconst t = `/* keep */`;\n';
    const result = removeComments(source);

    expect(result.code).toBe(source);
    expect(result.changed).toBe(false);
  });

  it("removes a JSX comment together with its braces", () => {
    const result = removeComments("const e = <div>{/* gone */}</div>;\n", { jsx: true });

    expect(result.code).toBe("const e = <div></div>;\n");
  });

  it("keeps directives by default and reports them as kept", () => {
    const source = "// @ts-expect-error broken types\nconst x: number = null;\n// gone\n";
    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error broken types\nconst x: number = null;\n");
    expect(result.kept).toHaveLength(1);
    expect(result.kept[0]?.directive).toBe("@ts-expect-error");
  });

  it("removes directives when removeDirectives is set", () => {
    const source = "// eslint-disable-next-line no-console\nconsole.log(1);\n";
    const result = removeComments(source, { removeDirectives: true });

    expect(result.code).toBe("console.log(1);\n");
  });

  it("keeps license comments by default and removes them with removeLegal", () => {
    const source = "/*! (c) kongyo2 */\nconst x = 1;\n";

    expect(removeComments(source).code).toBe(source);
    expect(removeComments(source, { removeLegal: true }).code).toBe("const x = 1;\n");
  });

  it("honours a custom shouldRemove predicate", () => {
    const source = "// TODO keep me\n// gone\nconst x = 1;\n";
    const result = removeComments(source, {
      shouldRemove: (comment) => !comment.text.includes("TODO"),
    });

    expect(result.code).toBe("// TODO keep me\nconst x = 1;\n");
    expect(result.skipped).toHaveLength(1);
    expect(result.kept).toHaveLength(0);
    expect(result.removed).toHaveLength(1);
  });

  it("reports protected and predicate-skipped comments separately", () => {
    const source = "// @ts-nocheck\n// note\nconst x = 1;\n";
    const result = removeComments(source, { shouldRemove: (comment) => comment.directive === undefined });

    expect(result.code).toBe("// @ts-nocheck\nconst x = 1;\n");
    expect(result.skipped.map((comment) => comment.directive)).toEqual(["@ts-nocheck"]);
    expect(result.kept).toEqual([]);
  });

  it("keeps the shebang line", () => {
    const source = "#!/usr/bin/env node\n// gone\nconst x = 1;\n";

    expect(removeComments(source).code).toBe("#!/usr/bin/env node\nconst x = 1;\n");
  });

  it("leaves an empty line where a comment line sat between a next-line directive and its code", () => {
    // The directive covers the line below it, whatever that line holds: with
    // the line gone, it would cover `console.log(1)`.
    const source = "// eslint-disable-next-line no-console\n// note\nconsole.log(1);\n// gone\n";
    const result = removeComments(source);

    expect(result.code).toBe("// eslint-disable-next-line no-console\n\nconsole.log(1);\n");
    expect(result.kept.map((comment) => comment.text)).toEqual(["// eslint-disable-next-line no-console"]);
    expect(result.removed.map((comment) => comment.text)).toEqual(["// note", "// gone"]);
  });

  it("leaves the line below @ts-expect-error the same way", () => {
    const source = "// @ts-expect-error\n// note\nconst x: number = null;\n";

    expect(removeComments(source).code).toBe("// @ts-expect-error\n\nconst x: number = null;\n");
  });

  it("leaves no empty line where nothing follows the comment line", () => {
    // Nothing can move up into the directive's reach.
    expect(removeComments("// eslint-disable-next-line\n// note\n").code).toBe("// eslint-disable-next-line\n");
    expect(removeComments("foo();\n// @ts-expect-error\n// note\n\n// more\n").code).toBe(
      "foo();\n// @ts-expect-error\n",
    );
  });

  it("counts the empty line among the blank lines it leaves around a removed comment", () => {
    const source = "foo();\n\n// eslint-disable-next-line no-console\n// note\n\n// more\n\nconsole.log(1);\n";

    expect(removeComments(source).code).toBe("foo();\n\n// eslint-disable-next-line no-console\n\nconsole.log(1);\n");
  });

  it("still removes a trailing comment on the line after a next-line directive", () => {
    const source = "// @ts-expect-error\nconst x: number = null; // gone\n";
    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error\nconst x: number = null;\n");
  });

  it("removes the shielding comment when the directive itself is removed", () => {
    const source = "// eslint-disable-next-line no-console\n// note\nconsole.log(1);\n";
    const result = removeComments(source, { removeDirectives: true });

    expect(result.code).toBe("console.log(1);\n");
  });

  it("does not shield comments below range or file directives", () => {
    const source = "// @ts-nocheck\n// gone\nconst x = 1;\n";
    const result = removeComments(source);

    expect(result.code).toBe("// @ts-nocheck\nconst x = 1;\n");
  });

  it("does not shield comments below range-scoped coverage pragmas", () => {
    const source = "/* c8 ignore start */\n// gone\nconst x = 1;\n/* c8 ignore stop */\n";
    const result = removeComments(source);

    expect(result.code).toBe("/* c8 ignore start */\nconst x = 1;\n/* c8 ignore stop */\n");
  });

  it("keeps the comment between a next-statement coverage pragma and its statement", () => {
    // ast-v8-to-istanbul applies the hint to the node right after it only.
    const source = "/* istanbul ignore next */\n// stays\nfunction f() {}\n";
    const result = removeComments(source);

    expect(result.code).toBe(source);
  });

  it("leaves every line a counted ignore-next pragma covers in place", () => {
    // The first comment keeps the hint without a target for
    // ast-v8-to-istanbul; the second goes, and its line stays one of the two
    // c8 ignores.
    const source = "/* c8 ignore next 2 */\n// stays\n// note\nconst x = 1;\n// gone\n";
    const result = removeComments(source);

    expect(result.code).toBe("/* c8 ignore next 2 */\n// stays\n\nconst x = 1;\n");
    expect(result.kept).toHaveLength(2);
  });

  it("leaves the line below a bare deno-coverage-ignore", () => {
    const source = "// deno-coverage-ignore\n// note\nconst x = 1;\n";

    expect(removeComments(source).code).toBe("// deno-coverage-ignore\n\nconst x = 1;\n");
  });

  it("leaves the line below formatter suppressions targeting the next node", () => {
    const source = "// oxfmt-ignore\n// note\nconst matrix = [1, 2, 3];\n";

    expect(removeComments(source).code).toBe("// oxfmt-ignore\n\nconst matrix = [1, 2, 3];\n");
  });

  it("does not shield below a trailing formatter suppression", () => {
    const oxfmt = "const a = [1, 2]; // oxfmt-ignore\n// gone\nconst b = 3;\n";
    expect(removeComments(oxfmt).code).toBe("const a = [1, 2]; // oxfmt-ignore\nconst b = 3;\n");

    const prettier = "const c = [4, 5]; // prettier-ignore\n// gone\nconst d = 6;\n";
    expect(removeComments(prettier).code).toBe("const c = [4, 5]; // prettier-ignore\nconst d = 6;\n");
  });

  it.each([
    ["// dprint-ignore", "const matrix = [1, 2, 3];"],
    ["// $FlowFixMe[incompatible-call]", "call(1);"],
    ["// nx-ignore-next-line", "import z from './z.js';"],
    ["// nosemgrep: rule-id", "danger();"],
    ["// stylelint-disable-next-line declaration-no-important", "important();"],
    ["/* stylelint-disable-next-line block-no-empty */", "const empty = css``;"],
    // stylelint disables the line after the comment's end line, so the
    // trailing form still targets the next line rather than its own.
    ["const a = 1; /* stylelint-disable-next-line */", "const b = 2;"],
  ])("leaves the line below %s", (directive, code) => {
    expect(removeComments(`${directive}\n// note\n${code}\n`).code).toBe(`${directive}\n\n${code}\n`);
  });

  it("keeps the comment below @deno-types, which deno_graph reads from the last comment before the import", () => {
    const source = '// @deno-types="./x.d.ts"\n// stays\nimport y from "./y.js";\n';

    expect(removeComments(source).code).toBe(source);
  });

  it("does not shield below stylelint-disable-line or the stylelint range commands", () => {
    const ownLine = "const a = 1; /* stylelint-disable-line */\n// gone\nconst b = 2;\n";
    expect(removeComments(ownLine).code).toBe("const a = 1; /* stylelint-disable-line */\nconst b = 2;\n");

    const range = "/* stylelint-disable */\n// gone\nconst c = 3;\n/* stylelint-enable */\n";
    expect(removeComments(range).code).toBe("/* stylelint-disable */\nconst c = 3;\n/* stylelint-enable */\n");
  });

  it("does not shield below trailing scanner suppressions that target their own line", () => {
    const semgrep = "danger(); // nosemgrep\n// gone\nsafe();\n";
    expect(removeComments(semgrep).code).toBe("danger(); // nosemgrep\nsafe();\n");

    const dprint = "const a = [1]; // dprint-ignore\n// gone\nconst b = 2;\n";
    expect(removeComments(dprint).code).toBe("const a = [1]; // dprint-ignore\nconst b = 2;\n");
  });

  it.each(["\u2028", "\r", "\u2029", "\r\n"])(
    "treats every JS line terminator as ending a suppression's line: %j",
    (lineBreak) => {
      // The suppression stands on its own line, and the line below it stays,
      // ended by its own line break.
      const source = ["// oxfmt-ignore", "// note", "const x = 1;", ""].join(lineBreak);

      expect(removeComments(source).code).toBe(["// oxfmt-ignore", "", "const x = 1;", ""].join(lineBreak));
    },
  );

  it("tidies lines on exotic line terminators the same way as on LF", () => {
    // Lone-CR / U+2028 / U+2029 sources get the same treatment as \n and
    // \r\n ones: a comment-only line vanishes with its terminator, and the
    // gap before a trailing comment is trimmed.
    expect(removeComments("// gone\rconst b = 2;\r").code).toBe("const b = 2;\r");
    expect(removeComments("const a = 1; // gone\rconst b = 2;\r").code).toBe("const a = 1;\rconst b = 2;\r");
    expect(removeComments("// gone\u2028const b = 2;\u2028").code).toBe("const b = 2;\u2028");
    expect(removeComments("// gone\u2029const b = 2;\u2029").code).toBe("const b = 2;\u2029");
  });

  it("keeps the comment below node:coverage ignore next but not below its range forms", () => {
    const nextForm = "/* node:coverage ignore next */\n// stays\nconst a = 1;\n";
    expect(removeComments(nextForm).code).toBe(nextForm);

    const rangeForm = "/* node:coverage disable */\n// gone\nconst b = 1;\n";
    expect(removeComments(rangeForm).code).toBe("/* node:coverage disable */\nconst b = 1;\n");
  });

  it("keeps mid-file coverage ignore-file pragmas, which stay live for istanbul and Vitest", () => {
    const source = "const a = 1;\n/* istanbul ignore file */\nconst b = 2;\n// v8 ignore file\n";
    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.kept.map((comment) => comment.directive)).toEqual(["istanbul-ignore-file", "v8-ignore-file"]);
  });

  it("keeps the comment below line-comment coverage hints, which Vitest's v8 provider honours", () => {
    const source = "// v8 ignore next\n// stays\nfunction f() {}\n";

    expect(removeComments(source).code).toBe(source);
  });

  it("removes a block @ts-ignore that neither tsc nor Flow reads, being on neither its first nor its last line", () => {
    const source = "/* note\n * @ts-ignore\n */\nconst x = 1;\n";
    const result = removeComments(source);

    expect(result.code).toBe("const x = 1;\n");
    expect(result.removed).toHaveLength(1);
  });

  it("keeps a block @ts-ignore that opens the comment, which Flow honours in TypeScript files", () => {
    const source = "/* @ts-ignore\n */\nconst x = 1;\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("keeps a byte-order mark when removing the first line", () => {
    const result = removeComments("\uFEFF// gone\nconst x = 1;\n");

    expect(result.code).toBe("\uFEFFconst x = 1;\n");
  });

  it("reports ranges that index into the given source, byte-order mark included", () => {
    // The string APIs agree with each other: removeComments sees the same
    // comments (positions, columns, directives) scanComments reports for the
    // very same string, so slicing the input with a reported range always
    // yields the comment text.
    const source = "\uFEFF// gone\nconst x = 1;\n";
    const result = removeComments(source);

    expect(result.removed).toEqual(scanComments(source));
    expect(result.removed[0]?.start).toBe(1);
    expect(source.slice(result.removed[0]?.start, result.removed[0]?.end)).toBe("// gone");
  });

  it("passes source-indexed comments to shouldRemove for a source with a byte-order mark", () => {
    const source = "\uFEFF// a\n// b\nconst x = 1;\n";
    const result = removeComments(source, {
      shouldRemove: (comment) => source.slice(comment.start, comment.end) === comment.text,
    });

    expect(result.skipped).toEqual([]);
    expect(result.code).toBe("\uFEFFconst x = 1;\n");
  });

  it("treats // @bun behind a byte-order mark as inert, matching scanComments", () => {
    // The string does not start with `// @bun` (its first character is the
    // mark), so the marker is no directive here, and Bun itself would not
    // treat such file bytes as pre-transpiled either. File scans see the
    // decoded, BOM-stripped text instead, where the marker does count.
    const source = "\uFEFF// @bun\nconst x = 1;\n";

    expect(scanComments(source)[0]?.directive).toBeUndefined();
    expect(removeComments(source).code).toBe("\uFEFFconst x = 1;\n");
  });

  it("survives a stress mix of comments and code", () => {
    const source = [
      "/* header */",
      "import ts from 'typescript'; // side note",
      "",
      "/** docs */",
      "export function f(/* arg docs */ a: number): number {",
      "  const url = 'http://example.com'; // keep the string",
      "  return a /* mid */ + 1; // done",
      "}",
      "",
    ].join("\n");

    const result = removeComments(source);

    expect(result.code).toBe(
      [
        "import ts from 'typescript';",
        "",
        "export function f(a: number): number {",
        "  const url = 'http://example.com';",
        "  return a + 1;",
        "}",
        "",
      ].join("\n"),
    );
    expect(result.removed).toHaveLength(7);
  });
});

describe("removeComments next-line shielding by whole lines", () => {
  it("keeps every comment of a comment-only line under @ts-expect-error", () => {
    // Removing both block comments would delete the physical line and move
    // the suppression onto the code below, silently masking its type error.
    const source = '// @ts-expect-error\n/* one */ /* two */\nconst x: number = "bad";\n';

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
    expect(result.kept.map((comment) => comment.text)).toEqual(["// @ts-expect-error", "/* one */", "/* two */"]);
  });

  it("keeps a multi-line block comment whose first line is shielded", () => {
    const source = "// @ts-expect-error\n/* multi\nline */\nconst x: number = null;\n// gone\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error\n/* multi\nline */\nconst x: number = null;\n");
  });

  it("still removes a comment on a shielded line that also holds code", () => {
    const source = "// @ts-expect-error\n/* gone */ const x: number = null;\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error\nconst x: number = null;\n");
  });

  it("still removes a comment when a kept comment holds the shielded line open", () => {
    const source = "// @ts-expect-error\n/*! legal */ /* gone */\nconst x: number = null;\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error\n/*! legal */\nconst x: number = null;\n");
    expect(result.removed.map((comment) => comment.text)).toEqual(["/* gone */"]);
  });

  it("chains shields through comments that were re-protected", () => {
    // tsc stops at the `@ts-ignore` on its way up from `broken()`: without
    // it, the skipped `@ts-expect-error` would take the diagnostic. So it
    // stays, and then keeps the line below it in turn.
    const source = "// @ts-expect-error\n// @ts-ignore\n// plain\nbroken();\n";

    const result = removeComments(source, {
      removeDirectives: true,
      shouldRemove: (comment) => comment.directive !== "@ts-expect-error",
    });

    expect(result.code).toBe("// @ts-expect-error\n// @ts-ignore\n\nbroken();\n");
    expect(result.kept.map((comment) => comment.text)).toEqual(["// @ts-ignore"]);
  });

  it("removes a suppression tsc does not stop at on its way up to one that stays", () => {
    // `foo();` already stops tsc in front of the trailing `@ts-ignore`.
    const source = "// @ts-expect-error\nfoo(); // @ts-ignore\nbroken();\n";

    const result = removeComments(source, {
      removeDirectives: true,
      shouldRemove: (comment) => comment.directive !== "@ts-expect-error",
    });

    expect(result.code).toBe("// @ts-expect-error\nfoo();\nbroken();\n");
  });

  it("does not treat prose like 'ignore next 3' in a directive reason as a counted shield", () => {
    const source = "// @ts-expect-error we ignore next 3 legacy calls\nconst x: number = null;\n// A\n// B\n// C\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-expect-error we ignore next 3 legacy calls\nconst x: number = null;\n");
    expect(result.removed.map((comment) => comment.text)).toEqual(["// A", "// B", "// C"]);
  });

  it("honours counted coverage pragmas with five or more digits", () => {
    const source = "/* c8 ignore next 10000 */\nconst a = 1;\n// A\n// B\nconst b = 2;\n";

    expect(removeComments(source).code).toBe("/* c8 ignore next 10000 */\nconst a = 1;\n\n\nconst b = 2;\n");
  });

  it("shields a line targeted by two directives sharing the line above it only once", () => {
    const source = "/* @ts-ignore */ /* @ts-expect-error */\nconst x = 1; // gone\n";

    const result = removeComments(source);

    expect(result.code).toBe("/* @ts-ignore */ /* @ts-expect-error */\nconst x = 1;\n");
    expect(result.kept.map((comment) => comment.text)).toEqual(["/* @ts-ignore */", "/* @ts-expect-error */"]);
    expect(result.removed.map((comment) => comment.text)).toEqual(["// gone"]);
  });

  it.each([
    [
      "// eslint-disable-next-line no-debugger\nfoo(/* a\n*/); debugger;\n",
      "// eslint-disable-next-line no-debugger\nfoo(\n); debugger;\n",
    ],
    [
      "// oxlint-disable-next-line no-debugger\nfoo([/* a\n*/]); debugger;\n",
      "// oxlint-disable-next-line no-debugger\nfoo([\n]); debugger;\n",
    ],
    [
      "// eslint-disable-next-line no-debugger\nconst x = 1 /* a\n*/; debugger;\n",
      "// eslint-disable-next-line no-debugger\nconst x = 1\n; debugger;\n",
    ],
    ["// @ts-expect-error\nfoo(/* a\n*/); bad();\n", "// @ts-expect-error\nfoo(\n); bad();\n"],
  ])(
    "leaves a line break where a multi-line comment's removal would pull code onto a shielded line: %j",
    (source, code) => {
      // Right after an opening bracket or before closing punctuation a removed
      // comment otherwise leaves no line break behind, so `debugger` (or
      // `bad()`) would join the line the directive covers and lose its report.
      expect(removeComments(source).code).toBe(code);
    },
  );

  it("leaves a line break where a multi-line comment's removal would pull a shielded line's code onto the one above", () => {
    const source = "/* eslint-disable-next-line no-debugger */ foo(/* a\n*/ debugger);\nbar();\n";

    expect(removeComments(source).code).toBe("/* eslint-disable-next-line no-debugger */ foo(\n debugger);\nbar();\n");
  });

  it("still removes a multi-line comment that trails a shielded line with nothing after it", () => {
    const source = "// @ts-expect-error -- legacy\nlegacy(); /* drop once\n   the API is gone */\nnext();\n";

    expect(removeComments(source).code).toBe("// @ts-expect-error -- legacy\nlegacy();\nnext();\n");
  });

  it("leaves a line break where a multi-line comment's removal would join another line to a line directive's own", () => {
    const joining = "foo(/* a\n*/ bar); // eslint-disable-line no-undef\n";
    const opening = "/* a\n*/ foo(); // eslint-disable-line no-undef\n";

    expect(removeComments(joining).code).toBe("foo(\n bar); // eslint-disable-line no-undef\n");
    expect(removeComments(joining.replaceAll("\n", "\r\n")).code).toBe(
      "foo(\r\n bar); // eslint-disable-line no-undef\r\n",
    );
    // With nothing in front of it, the comment's removal only moves the line up whole.
    expect(removeComments(opening).code).toBe("foo(); // eslint-disable-line no-undef\n");
  });

  it.each([
    ["const a = [/* note\n*/ secret()]; // nosemgrep\n", "const a = [\n secret()]; // nosemgrep\n"],
    ['const a = ["AKIA", /* note\n*/]; // gitleaks:allow\n', 'const a = ["AKIA",\n]; // gitleaks:allow\n'],
    ["foo(/* note\n*/ bar()); // NOSONAR\n", "foo(\n bar()); // NOSONAR\n"],
    [
      "foo(/* note\n*/ bar()); // lgtm[js/unused-local-variable]\n",
      "foo(\n bar()); // lgtm[js/unused-local-variable]\n",
    ],
    // c8 ignores the line holding an `ignore next` hint, wherever on it.
    [
      "function never() { return [/* note\n*/ 1]; /* c8 ignore next */\n}\n",
      "function never() { return [\n 1]; /* c8 ignore next */\n}\n",
    ],
  ])("keeps the line a suppression trailing code covers apart from the line above: %j", (source, code) => {
    // Semgrep reads `nosemgrep` on the line a finding starts on, CodeQL
    // `lgtm` up to the comment and the others the whole line, so code joined
    // onto that line would be suppressed too.
    expect(removeComments(source).code).toBe(code);
  });

  it("reads the line break a comment leaves off the comment, so tsc and the line-feed tools count it alike", () => {
    // A comment holding only a CR (or a U+2028) leaves one, which ends a line
    // to tsc and ESLint and none to Semgrep, as it did.
    expect(removeComments("foo(/* a\r*/ bar()); // nosemgrep\n").code).toBe("foo(\r bar()); // nosemgrep\n");
    expect(removeComments("foo(/* a\u2028*/ bar()); // nosemgrep\n").code).toBe("foo(\u2028 bar()); // nosemgrep\n");
    // One holding a line feed leaves a line feed.
    expect(removeComments("foo(/* a\u2028b\n*/ bar()); // nosemgrep\n").code).toBe("foo(\n bar()); // nosemgrep\n");
  });
});

describe("removeComments on the rows oxlint reads its line directives on", () => {
  // oxlint ends a row at a line feed alone: a lone CR, U+2028 or U+2029 —
  // a line break to tsc and ESLint — leaves the row open. Verified against
  // oxlint 1.90.
  it("leaves the comment-only row a next-line directive covers past a U+2028 in place", () => {
    const source = "/* eslint-disable-next-line no-debugger */\u2028foo();\n// note\ndebugger;\n";

    expect(removeComments(source).code).toBe("/* eslint-disable-next-line no-debugger */\u2028foo();\n\ndebugger;\n");
    // With nothing below it, the row goes with its comment.
    expect(removeComments("/* eslint-disable-next-line no-debugger */\u2028foo();\n// note").code).toBe(
      "/* eslint-disable-next-line no-debugger */\u2028foo();\n",
    );
  });

  it("leaves a comment's U+2028 where a line feed would split the row a next-line directive covers", () => {
    // Replaced by a line feed, the U+2028 inside the comment would end the row
    // in front of `debugger`.
    const source = "// oxlint-disable-next-line no-debugger\nfoo(); /* a\u2028b */ debugger;\n";

    expect(removeComments(source).code).toBe("// oxlint-disable-next-line no-debugger\nfoo();\u2028 debugger;\n");
  });

  it("keeps the lines in front of a line directive on its row, a comment's U+2028 between them", () => {
    const source = "foo(); /* a\u2028*/ bar(); // oxlint-disable-line no-undef\n";

    expect(removeComments(source).code).toBe("foo();\u2028 bar(); // oxlint-disable-line no-undef\n");
  });

  it("removes comments around a next-line directive on the file's last row as usual", () => {
    // With no line feed after it, the directive covers the rest of the file
    // whatever is removed.
    const source = "// eslint-disable-next-line no-debugger\rfoo();\r// gone\rdebugger;";

    expect(removeComments(source).code).toBe("// eslint-disable-next-line no-debugger\rfoo();\rdebugger;");
  });
});

describe("removeComments position-dependent directive protection", () => {
  it("keeps a leading comment whose removal would activate an inert @format pragma", () => {
    // The docblock is kept for its @license, and its @format is inert because
    // prettier's pragma mode only reads the file's FIRST comment. Deleting
    // `/* lead */` would promote the docblock to first comment and turn
    // --require-pragma formatting on for the whole file.
    const source = "/* lead */\n/**\n * @format\n * @license\n */\nconst x={a:1}\n";

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
    expect(result.removed).toEqual([]);
    expect(result.kept.map((comment) => comment.text)).toEqual(["/* lead */", "/**\n * @format\n * @license\n */"]);
  });

  it("keeps a leading comment whose removal would move // @bun to the file start", () => {
    // Bun treats a file as pre-transpiled only when it literally starts with
    // `// @bun`; deleting the lead line would move the kept legal comment to
    // byte zero and activate the marker.
    const source = "// lead\n// @bun @license\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
  });

  it("keeps a kept comment's directive name stable instead of trading nosemgrep for @format", () => {
    const source = "/* lead */\n/** @format nosemgrep */\ndanger();\n";

    expect(scanComments(source).map((comment) => comment.directive)).toEqual([undefined, "nosemgrep"]);

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
  });

  it("still removes leading comments that are not needed to keep the pragma inert", () => {
    // Keeping `/* ordinary */` is enough to hold the docblock away from the
    // first-comment position; the line before it can still go.
    const source = "// lead\n/* ordinary */\n/** @format @license */\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.code).toBe("/* ordinary */\n/** @format @license */\nconst x = 1;\n");
    expect(result.removed.map((comment) => comment.text)).toEqual(["// lead"]);
    expect(result.kept.map((comment) => comment.text)).toEqual(["/* ordinary */", "/** @format @license */"]);
  });

  it("applies the same protection when shouldRemove selects only the leading comment", () => {
    const source = "/* lead */\n/** @format @license */\nconst x = 1;\n";

    const result = removeComments(source, { shouldRemove: (comment) => comment.text === "/* lead */" });

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
    expect(result.skipped.map((comment) => comment.text)).toEqual(["/** @format @license */"]);
    expect(result.kept.map((comment) => comment.text)).toEqual(["/* lead */"]);
  });

  it("still removes ordinary comments behind an already active first-comment pragma", () => {
    const source = "/** @format */\n// gone\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.code).toBe("/** @format */\nconst x = 1;\n");
    expect(result.kept.map((comment) => comment.directive)).toEqual(["@format"]);
  });

  it("removes the pragma holder and its lead together when removeLegal consents", () => {
    const source = "/* lead */\n/** @format @license */\nconst x = 1;\n";

    const result = removeComments(source, { removeLegal: true });

    expect(result.code).toBe("const x = 1;\n");
    expect(result.removed).toHaveLength(2);
  });

  it("keeps a leading comment whose removal would activate a pragma masked by another directive", () => {
    // detectDirective names this docblock "eslint" before and after the
    // removal, so the canonical name alone cannot reveal that the inert
    // @format underneath just became the file's first comment.
    const source = "/* lead */\n/* eslint no-console: 0\n * @format\n * @license\n */\nconst x={a:1}\n";

    expect(scanComments(source).map((comment) => comment.directive)).toEqual([undefined, "eslint"]);

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
  });

  it("keeps a leading comment whose removal would move a masked // @bun to the file start", () => {
    // The type-coverage rule names the comment before the @bun rule runs;
    // the marker landing on byte zero must still be caught.
    const source = "// lead\n// @bun type-coverage:ignore-line\nconst x = 1;\n";

    expect(scanComments(source).map((comment) => comment.directive)).toEqual([undefined, "type-coverage:ignore-line"]);

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
  });

  it("applies the masked-pragma protection behind a shebang too", () => {
    const source = "#!/usr/bin/env node\n// lead\n/* eslint no-console: 0\n * @format\n */\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.code).toBe(source);
  });

  it("still removes comments behind a pragma that was already first and active", () => {
    const source = "/* eslint no-console: 0\n * @format\n */\n// gone\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.code).toBe("/* eslint no-console: 0\n * @format\n */\nconst x = 1;\n");
    expect(result.removed.map((comment) => comment.text)).toEqual(["// gone"]);
  });
});

describe("removeComments positional protection for the October 2026 tool sources", () => {
  it("keeps a leading comment whose removal would move // @bun to the line after a shebang", () => {
    // Bun reads its marker at the file start or right after a `#!` line.
    const source = "#!/usr/bin/env bun\n// lead\n// @bun @license\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.kept.map((comment) => comment.text)).toEqual(["// lead", "// @bun @license"]);
  });

  it("keeps a leading comment whose removal would make deno-coverage-ignore-file the first comment", () => {
    // Deno only honours the pragma as the file's first comment; the license
    // keeps the inert one from going with the lead comment.
    const source = "// lead\n// deno-coverage-ignore-file @license MIT\nconst x = 1;\n";

    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.kept.map((comment) => comment.text)).toEqual([
      "// lead",
      "// deno-coverage-ignore-file @license MIT",
    ]);
  });
});

describe("removeComments below tsc suppressions", () => {
  it("keeps the first comment line tsc cannot step over between a suppression and its code", () => {
    // tsc looks past blank and `//` lines for the line a suppression applies
    // to; a block-comment line stops it, so the suppression has no target.
    // Deleting that line would let it reach the assignment instead.
    const source = '// @ts-expect-error\n\n/* blocker */\nconst a: number = "x";\n';

    const result = removeComments(source);

    expect(result.changed).toBe(false);
  });

  it("removes the `//` lines tsc steps over, leaving the line Flow targets in place", () => {
    const source = "// @ts-ignore\n// note\n\n// gone\nfoo();\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-ignore\n\nfoo();\n");
  });

  it("treats a line tsc 7 does not step over as blocking, though tsc 6 would", () => {
    // tsc 7 skips only spaces and tabs before the `//` of a comment line.
    const source = "// @ts-ignore\n\n\u00a0// note\nfoo();\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("removes comments on a blocking line that a kept comment opens", () => {
    const source = "// @ts-ignore\n\n/*! legal */ /* gone */\nfoo();\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-ignore\n\n/*! legal */\nfoo();\n");
  });

  it("keeps the line each compiler stops at when the two stop at different lines", () => {
    // tsc 7 stops at the vertical-tab line, which tsc 6 trims away and steps
    // over before stopping at the block comment.
    const source = "// @ts-ignore\n\v\n/* stop */\nfoo();\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("still removes the `//` lines both compilers step over behind a whitespace-only blocking line", () => {
    const source = "// @ts-ignore\n\v\n// gone\nfoo();\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-ignore\n\v\nfoo();\n");
  });

  it("keeps a multi-line comment that starts on the suppression's line and blocks the next one", () => {
    const source = "/* @ts-ignore */ /* note\n   more */\nfoo();\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("removes blocking comments when no code follows the suppression at all", () => {
    const source = "// @ts-ignore\n\n/* gone */\n";

    const result = removeComments(source);

    expect(result.code).toBe("// @ts-ignore\n\n");
  });
});

describe("removeComments for directives that must stay the last comment before their target", () => {
  it("keeps the comment between @deno-types and its import, a trailing one included", () => {
    // deno_graph reads the directive from the import's last leading comment:
    // with another comment after it the directive is inert, and deleting
    // that comment would activate it.
    const apart = '// @deno-types="./x.d.ts"\n\n// note\nimport y from "./y.js";\n';
    const inline = '// @deno-types="./x.d.ts"\n/* note */ import y from "./y.js";\n';

    expect(removeComments(apart).changed).toBe(false);
    expect(removeComments(inline).changed).toBe(false);
  });

  it("keeps the comments between a GraphQL tag and its template", () => {
    const source = "const q = /* GraphQL */ /* note */ `query { a }`;\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("keeps the comments between ESLint's fallthrough and default-case comments and their target", () => {
    const source = [
      "switch (x) {",
      "  case 1:",
      "    a();",
      "    // falls through",
      "",
      "    // TODO: split",
      "  case 2:",
      "    b();",
      "    break;",
      "  // no default",
      "  // reviewed",
      "}",
      "",
    ].join("\n");

    expect(removeComments(source).changed).toBe(false);
  });

  it.each([
    [
      '// @deno-types="./x.d.ts"\n// one\n\n// two\nimport y from "./y.js";\n',
      '// @deno-types="./x.d.ts"\n\n// two\nimport y from "./y.js";\n',
    ],
    [
      '// @deno-types="./x.d.ts"\n/* one */ /* two */ import y from "./y.js";\n',
      '// @deno-types="./x.d.ts"\n/* two */ import y from "./y.js";\n',
    ],
    [
      "const q = /* GraphQL */ /* one */ /* two */ `query { a }`;\n",
      "const q = /* GraphQL */ /* two */ `query { a }`;\n",
    ],
    [
      "// ts-prune-ignore-next\n// one\n// two\nexport const a = 1;\n",
      "// ts-prune-ignore-next\n// two\nexport const a = 1;\n",
    ],
    [
      "switch (x) {\n  case 1:\n    a();\n    // falls through\n\n    // one\n    // two\n  case 2:\n    b();\n    break;\n  // no default\n  // one\n  // two\n}\n",
      "switch (x) {\n  case 1:\n    a();\n    // falls through\n\n    // two\n  case 2:\n    b();\n    break;\n  // no default\n  // two\n}\n",
    ],
  ])("keeps only the last of several comments there: %j", (source, expected) => {
    // One comment after the directive leaves it inert, and the tools read
    // the last one in front of the target.
    expect(removeComments(source).code).toBe(expected);
  });

  it("keeps the last comment between a JetBrains suppression and its statement", () => {
    // The IDE takes `noinspection` from the comment right in front of a
    // statement, past whitespace alone.
    const apart = "// noinspection JSUnusedLocalSymbols\n\n// one\n/* two */ foo();\n";
    const adjacent = "// noinspection JSUnusedLocalSymbols\nfoo(); // gone\n";

    expect(removeComments(apart).code).toBe("// noinspection JSUnusedLocalSymbols\n\n/* two */ foo();\n");
    expect(removeComments(adjacent).code).toBe("// noinspection JSUnusedLocalSymbols\nfoo();\n");
  });

  it("removes every comment below a JetBrains suppression for the whole file", () => {
    const source = "//file:noinspection JSUnusedGlobalSymbols\n// gone\nfoo();\n";

    expect(removeComments(source).code).toBe("//file:noinspection JSUnusedGlobalSymbols\nfoo();\n");
  });

  it("keeps the last comment between a language injection and its literal", () => {
    const inline = "const t = /* language=HTML */ /* one */ /* two */ `<b></b>`;\n";
    const above = "// language=HTML\n// note\nconst t = `<b></b>`; // gone\n";

    expect(removeComments(inline).code).toBe("const t = /* language=HTML */ /* two */ `<b></b>`;\n");
    expect(removeComments(above).code).toBe("// language=HTML\n// note\nconst t = `<b></b>`;\n");
  });

  it("removes ordinary comments after the target as usual", () => {
    const spaced = "const q = /* GraphQL */ `query { a }`; // gone\n";
    const tight = "const q = /* GraphQL */`query { a }`; // gone\n";

    expect(removeComments(spaced).code).toBe("const q = /* GraphQL */ `query { a }`;\n");
    expect(removeComments(tight).code).toBe("const q = /* GraphQL */`query { a }`;\n");
  });
});

describe("removeComments shields from directives that mention another tool's marker", () => {
  it("keeps the next-line shield of a directive whose text mentions a JSX pragma", () => {
    const source = "// nosemgrep: react-dangerously-set-inner-html -- @jsx h below\n// note\nrender();\n";

    expect(removeComments(source).code).toBe(
      "// nosemgrep: react-dangerously-set-inner-html -- @jsx h below\n\nrender();\n",
    );
  });

  it("shields what a directive another one names the comment for reaches", () => {
    // ESLint's no-fallthrough reads the last comment before `case 2`: with
    // `// explanation` gone, the cspell comment's words would let the case
    // fall through unreported.
    const source = [
      "switch (x) {",
      "  case 1:",
      "    work();",
      "    // cspell:ignore flibbertigibbet -- falls through",
      "    // explanation",
      "  case 2:",
      "    work();",
      "}",
      "",
    ].join("\n");
    // Outside a fall-through slot the words are prose, and the comment after them goes.
    const elsewhere = "// cspell:ignore flibbertigibbet -- falls through\n// explanation\nwork();\n";

    expect(removeComments(source).changed).toBe(false);
    expect(removeComments(elsewhere).code).toBe("// cspell:ignore flibbertigibbet -- falls through\nwork();\n");
  });

  it("shields the line below a nosemgrep that only non-alphanumerics precede on its line", () => {
    // Semgrep reads the line above a finding for such a nosemgrep, code and
    // all: `});` in front of it does not stop it.
    const opening = "// nosemgrep: secret-call\n// note\nsecret();\n";
    const lastLine = "/* reason\nnosemgrep */\n// note\nsecret();\n";
    const punctuation = "foo(() => {\n}); // nosemgrep\n// note\nsecret();\n";
    const prose = "// TODO nosemgrep\n// note\nsecret();\n";
    const firstLine = "/* nosemgrep\n   reason */\n// note\nsecret();\n";
    const trailing = "foo(); // nosemgrep\n// note\nsecret();\n";

    expect(removeComments(opening).code).toBe("// nosemgrep: secret-call\n\nsecret();\n");
    expect(removeComments(lastLine).code).toBe("/* reason\nnosemgrep */\n\nsecret();\n");
    expect(removeComments(punctuation).code).toBe("foo(() => {\n}); // nosemgrep\n\nsecret();\n");
    expect(removeComments(prose).code).toBe("// TODO nosemgrep\nsecret();\n");
    expect(removeComments(firstLine).code).toBe("/* nosemgrep\n   reason */\nsecret();\n");
    expect(removeComments(trailing).code).toBe("foo(); // nosemgrep\nsecret();\n");
  });

  it("reads a nosemgrep on the row it ends on, which runs past a lone CR or a U+2028", () => {
    // Semgrep ends a row at a line feed alone. Verified against Semgrep 1.184.
    const lineBelow = "foo(); // nosemgrep\r// gone\nbar();\n";
    const lastRow = "/* gone */ foo(); // nosemgrep";

    // The line the comment stood on is part of the suppression's row: it stays a line.
    expect(removeComments(lineBelow).code).toBe("foo(); // nosemgrep\n\rbar();\n");
    expect(removeComments(lastRow).code).toBe("foo(); // nosemgrep");
  });

  it("keeps what follows the rule ids of a nosemgrep on its row", () => {
    // Semgrep reads the ids up to the end of the row: a comment past a lone CR
    // is part of what it reads.
    const source = "foo(); // nosemgrep: rule-id\r// part of the ids\nbar(); // gone\n";
    const lastRow = "foo(); // nosemgrep: rule-id\r// part of the ids";

    expect(removeComments(source).code).toBe("foo(); // nosemgrep: rule-id\r// part of the ids\nbar();\n");
    expect(removeComments(lastRow).changed).toBe(false);
  });

  it("lets the comments in front of a nosemgrep go where the line it then reaches holds no code", () => {
    // With `/* x */` gone, Semgrep applies the marker to the line below too,
    // which stays a line without code.
    expect(removeComments("/* x */ // nosemgrep\n// note\nsecret();\n").code).toBe("// nosemgrep\n\nsecret();\n");
    expect(removeComments("/* a\nb */ // nosemgrep\n// note\nsecret();\n").code).toBe("// nosemgrep\n\nsecret();\n");
    expect(removeComments("/* x */ // nosemgrep\n\nsecret();\n").code).toBe("// nosemgrep\n\nsecret();\n");
  });

  it("keeps the comment in front of a nosemgrep that would otherwise reach the code below", () => {
    const source = "/* x */ // nosemgrep\nsecret();\n";
    // Only the comment that holds a letter or digit keeps the marker off the
    // start of its line.
    const several = "/* - */ /* x */ /* y */ // nosemgrep\nsecret();\n";

    expect(removeComments(source).changed).toBe(false);
    expect(removeComments(several).code).toBe("/* y */ // nosemgrep\nsecret();\n");
  });

  it("does not shield the line below a node:coverage range pragma", () => {
    const source = "/* node:coverage ignore start */\n// gone\nfoo();\n/* node:coverage ignore stop */\n";

    expect(removeComments(source).code).toBe(
      "/* node:coverage ignore start */\nfoo();\n/* node:coverage ignore stop */\n",
    );
  });
});

describe("removeComments gaps before code no last-comment directive reads", () => {
  it("removes fallthrough words outside a switch like any other comment", () => {
    const source = "// this helper falls through to the default handler\n// gone\nfoo();\n";

    expect(removeComments(source).code).toBe("foo();\n");
  });

  it("keeps the comments before a default clause or a case block's closing brace", () => {
    const beforeDefault = "switch (x) {\n  case 1:\n    a();\n  // falls through\n  // kept\n  default:\n    b();\n}\n";
    const beforeBrace =
      "switch (x) {\n  case 1: {\n    a();\n    // falls through\n    // kept\n  }\n  case 2:\n    b();\n}\n";

    expect(removeComments(beforeDefault).changed).toBe(false);
    expect(removeComments(beforeBrace).changed).toBe(false);
  });

  it("removes a no-default comment that does not close a switch like any other comment", () => {
    const source = "// no default\n// gone\nfoo();\n";

    expect(removeComments(source).code).toBe("foo();\n");
  });

  it("removes the comments after a last-comment directive with no code left to target", () => {
    const source = 'foo();\n// @deno-types="./x.d.ts"\n// gone\n';

    expect(removeComments(source).code).toBe('foo();\n// @deno-types="./x.d.ts"\n');
  });
});

describe("removeComments below a tsc suppression that shares its line with code", () => {
  it("keeps the first line tsc stops at below the line of the suppression and its code", () => {
    const source = '/* @ts-expect-error */ const b = 1;\n\n/* stop */\nconst a: number = "x";\n';

    expect(removeComments(source).changed).toBe(false);
  });

  it("looks past a block comment that opens on the suppression's line and closes below it", () => {
    // The comment's closing line already stops tsc, so the comment stays and
    // the block comment further down may go.
    const source = '/* @ts-expect-error */ const b = 1; /* note\n */\n\n/* gone */\nconst a: number = "x";\n';

    const result = removeComments(source);

    expect(result.code).toBe('/* @ts-expect-error */ const b = 1; /* note\n */\n\nconst a: number = "x";\n');
  });

  it("finds nothing to keep below a suppression on the last line", () => {
    const source = "/* gone */ foo(); // @ts-ignore";

    expect(removeComments(source).code).toBe("foo(); // @ts-ignore");
  });
});

describe("removeComments keeps the shields of directives that open a comment", () => {
  it("keeps the next-line shield of a suppression that mentions an earlier rule's marker", () => {
    // The gitleaks rule comes first in the table, but the comment opens with
    // detect-secrets' next-line pragma, which keeps its name and shield.
    const source = '// pragma: allowlist nextline secret (gitleaks:allow too)\n// note\nconst key = "x";\n';

    expect(removeComments(source).code).toBe(
      '// pragma: allowlist nextline secret (gitleaks:allow too)\n\nconst key = "x";\n',
    );
  });
});

describe("removeComments keeps what tools read in large real-world codebases", () => {
  const jestPragma = ["@jest", "environment"].join("-");

  it("keeps stripInternal's @internal markers, so the emitted declarations stay as narrow", () => {
    const source = "/** @internal */\nexport function track(): void {}\n// gone\nexport const x = 1;\n";

    expect(removeComments(source).code).toBe(
      "/** @internal */\nexport function track(): void {}\nexport const x = 1;\n",
    );
    expect(removeComments(source, { removeDirectives: true }).code).toBe(
      "export function track(): void {}\nexport const x = 1;\n",
    );
  });

  it("keeps a Jest docblock that picks a scoped-package environment", () => {
    const source = `/**\n * ${jestPragma} @edge-runtime/jest-environment\n */\n// gone\nimport { x } from "y";\n`;

    expect(removeComments(source).code).toBe(
      `/**\n * ${jestPragma} @edge-runtime/jest-environment\n */\nimport { x } from "y";\n`,
    );
  });

  it("keeps the comment in front of a kept Jest docblock that removing it would make the first", () => {
    // The docblock stays for its license tag; as the second comment Jest
    // ignores its pragma, so the comment holding it there stays too.
    const docblock = `/**\n * @license MIT\n * ${jestPragma} ./env.js\n */`;
    const source = `// lead\n${docblock}\ntest("x", () => {});\n`;
    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.kept.map((comment) => comment.text)).toEqual(["// lead", docblock]);
  });

  it("removes an inert Jest docblock that is not the first comment along with the rest", () => {
    const source = `// lead\n/** ${jestPragma} ./env.js */\ntest("x", () => {});\n`;

    expect(removeComments(source).code).toBe('test("x", () => {});\n');
  });

  it("leaves the line below a standalone ast-grep suppression in place", () => {
    const source = "x();\n// ast-grep-ignore: no-eval\n// why\neval(x);\n";

    expect(removeComments(source).code).toBe("x();\n// ast-grep-ignore: no-eval\n\neval(x);\n");
  });

  it("keeps the comment below an ast-grep suppression on the file's first line", () => {
    // With `// why` gone, the next node would start two lines down, and the
    // suppression would cover the whole file.
    const source = "// ast-grep-ignore: no-eval\n// why\n// gone\neval(x);\n";

    expect(removeComments(source).code).toBe("// ast-grep-ignore: no-eval\n// why\neval(x);\n");
  });

  it("leaves the line below an ast-grep block comment that code follows but nothing precedes", () => {
    // ast-grep only asks what precedes the comment on its line: nothing does,
    // so it suppresses the next line, not `foo()`. Dropping the line of
    // `// filler` would move `bar()` onto that line.
    const source = "/* ast-grep-ignore */ foo();\n// filler\nbar();\n";

    expect(removeComments(source).code).toBe("/* ast-grep-ignore */ foo();\n\nbar();\n");
  });

  it("shields nothing below an ast-grep suppression that trails code", () => {
    const source = "eval(x); // ast-grep-ignore: no-eval\n// gone\nfoo();\n";

    expect(removeComments(source).code).toBe("eval(x); // ast-grep-ignore: no-eval\nfoo();\n");
  });

  it("keeps the comments in front of an ast-grep suppression on its line, which make it trailing", () => {
    const standalone = "foo();\n/* note */ // ast-grep-ignore\neval(x); // gone\n";
    const trailing = "foo(\n  1,\n); /* note */ // ast-grep-ignore\n";

    expect(removeComments(standalone).code).toBe("foo();\n/* note */ // ast-grep-ignore\neval(x);\n");
    expect(removeComments(trailing).changed).toBe(false);
  });

  it("keeps the comment whose removal would move an ast-grep suppression into its file-wide position", () => {
    // On the first line, with nothing on the line below, it suppresses the whole file.
    const source = "// lead\n// ast-grep-ignore\n\neval(x);\n";
    const result = removeComments(source);

    expect(result.changed).toBe(false);
    expect(result.kept.map((comment) => comment.text)).toEqual(["// lead", "// ast-grep-ignore"]);
  });

  it("keeps the comment after an ast-grep suppression opening the file on the line it ends on", () => {
    // Deleting `/* stays */` would leave `foo()` two lines down: file-wide.
    const oneLine = "/* ast-grep-ignore */ /* stays */\n\nfoo(); // gone\n";
    const multiLine = "/* ast-grep-ignore\n */ /* stays */\nfoo(); // gone\n";
    // With nothing at all after it, ast-grep makes it file-wide too.
    const wholeFile = "/* ast-grep-ignore */ /* stays */";
    // Anywhere but on the first line, what follows it does not matter.
    const later = "x();\n/* ast-grep-ignore */ /* gone */\n\nfoo();\n";

    expect(removeComments(oneLine).code).toBe("/* ast-grep-ignore */ /* stays */\n\nfoo();\n");
    expect(removeComments(multiLine).code).toBe("/* ast-grep-ignore\n */ /* stays */\nfoo();\n");
    expect(removeComments(wholeFile).changed).toBe(false);
    expect(removeComments(later).code).toBe("x();\n/* ast-grep-ignore */\n\nfoo();\n");
  });

  it("removes the comment in front of an ast-grep suppression that stays a next-line one on the first line", () => {
    // With code right below, it suppresses that line before and after alike.
    const source = "// lead\n// ast-grep-ignore\neval(x);\n";

    expect(removeComments(source).code).toBe("// ast-grep-ignore\neval(x);\n");
  });

  it("keeps a comment that only mentions ast-grep-ignore, which suppresses up to ast-grep 0.45.2", () => {
    const source = "x();\n// TODO: drop the ast-grep-ignore below\neval(y);\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("reads the ast-grep suppression a comment carries whatever directive names it", () => {
    // `/* note */` is what the suppression trails; without it the suppression
    // would trail `foo(...)`, which starts two rows up.
    const eslint = "foo(\n  1,\n); /* note */ // eslint-disable-next-line no-eval -- ast-grep-ignore\neval(y);\n";
    const tsc = "foo(\n  1,\n); /* note */ /* ast-grep-ignore\n @ts-ignore */\neval(y);\n";

    expect(removeComments(eslint).changed).toBe(false);
    expect(removeComments(tsc).changed).toBe(false);
  });

  it("leaves the row below a suppression trailing a statement that starts rows up, as releases up to 0.43 read it", () => {
    // From 0.44.0 it suppresses `foo(...)`; up to 0.43 it suppresses the next row.
    const source = "foo(\n  1,\n); // ast-grep-ignore\n// note\neval(y);\n";

    expect(removeComments(source).code).toBe("foo(\n  1,\n); // ast-grep-ignore\n\neval(y);\n");
  });

  it("keeps the comments whose removal would join the rows an ast-grep suppression covers", () => {
    // Dropping `/* x\n */` would pull `hit(3)` onto the suppressed row below the comment,
    const below = "x();\n/* ast-grep-ignore */ hit(/* x\n */ 2);\nhit(3);\n";
    // and `hit(1)` onto the row of the node it trails (its own row up to 0.43).
    const trailed = "hit(/* x\n */ 1); /* y\n */ /* ast-grep-ignore */\nfoo();\n";
    const own = "x(); /* ast-grep-ignore */ y(/* x\n */ hit(1));\n";

    expect(removeComments(below).changed).toBe(false);
    expect(removeComments(trailed).changed).toBe(false);
    expect(removeComments(own).changed).toBe(false);
  });

  it("removes the comments in front of the last token before a trailing ast-grep suppression", () => {
    // They decide neither what it trails nor which rows it covers.
    const source = "foo(/* inline */ a); // ast-grep-ignore: no-eval\n";

    expect(removeComments(source).code).toBe("foo(a); // ast-grep-ignore: no-eval\n");
  });

  it("shields nothing below an ast-grep block comment spanning three rows, which covers its own second row", () => {
    const source = "x();\n/* ast-grep-ignore: no-eval\n   because of y\n */\n// gone\neval(y);\n";

    expect(removeComments(source).code).toBe("x();\n/* ast-grep-ignore: no-eval\n   because of y\n */\neval(y);\n");
  });

  it("counts ast-grep's rows by line feeds, which a lone CR or U+2028 does not end", () => {
    // `foo();` shares the comment's row, so the row it covers is the next one.
    const bareCr = "x();\n// ast-grep-ignore\rfoo();\n// note\neval(y);\n";
    const separator = "x();\n// ast-grep-ignore\u2028foo();\n// note\neval(y);\n";
    // `x();` shares the comment's row, so the comment trails it and covers no row below.
    const trailing = "x();\r// ast-grep-ignore\n// gone\neval(y);\n";

    expect(removeComments(bareCr).code).toBe("x();\n// ast-grep-ignore\rfoo();\n\neval(y);\n");
    expect(removeComments(separator).code).toBe("x();\n// ast-grep-ignore\u2028foo();\n\neval(y);\n");
    expect(removeComments(trailing).code).toBe("x();\r// ast-grep-ignore\neval(y);\n");
  });

  it("shields no row below an ast-grep suppression in JSX braces, which trails the brace", () => {
    const source = "x(\n  <div>\n    {/* ast-grep-ignore */}\n    {/* gone */}\n    <b />\n  </div>,\n);\n";

    expect(removeComments(source, { jsx: true }).code).toBe(
      "x(\n  <div>\n    {/* ast-grep-ignore */}\n    <b />\n  </div>,\n);\n",
    );
  });

  it("keeps copyright headers in their conventional wording", () => {
    const header = [
      "/*---------------------------------------------------------------------------------------------",
      " *  Copyright (c) Microsoft Corporation. All rights reserved.",
      " *  Licensed under the MIT License. See License.txt in the project root for license information.",
      " *--------------------------------------------------------------------------------------------*/",
    ].join("\n");
    const source = `${header}\n\n// gone\nexport const x = 1;\n`;

    expect(removeComments(source).code).toBe(`${header}\n\nexport const x = 1;\n`);
    expect(removeComments(source, { removeLegal: true }).code).toBe("export const x = 1;\n");
  });

  it("removes fall-through words in front of a block's closing brace outside a case", () => {
    const source = [
      "if (ready) {",
      "  run();",
      "  // Listed but not yet valid: fall through to wait and re-poll.",
      "  // Deliberately no early give-up here.",
      "} else {",
      "  wait();",
      "}",
      "",
    ].join("\n");

    expect(removeComments(source).code).toBe("if (ready) {\n  run();\n} else {\n  wait();\n}\n");
  });

  it("keeps what the keep predicate claims, like a directive, and reports it as kept", () => {
    const source = "// INJECT:nextConfigOutput\n// gone\nconst x = 1;\n";
    const result = removeComments(source, {
      removeDirectives: true,
      keep: (comment) => comment.text.startsWith("// INJECT"),
    });

    expect(result.code).toBe("// INJECT:nextConfigOutput\nconst x = 1;\n");
    expect(result.kept.map((comment) => comment.text)).toEqual(["// INJECT:nextConfigOutput"]);
  });
});

describe("removeComments in blocks that hold nothing but comments", () => {
  it("keeps the comment that keeps an empty catch block off no-empty's report", () => {
    const source = "try {\n  run();\n} catch {\n  // ignore\n}\n// gone\n";
    const result = removeComments(source);

    expect(result.code).toBe("try {\n  run();\n} catch {\n  // ignore\n}\n");
    expect(result.kept.map((comment) => comment.directive)).toEqual(["empty-block"]);
    expect(removeComments(source, { removeDirectives: true }).code).toBe("try {\n  run();\n} catch {\n}\n");
  });

  it("keeps the comments of empty function bodies, static blocks and switches", () => {
    const source = [
      "const noop = () => {",
      "  /* noop */",
      "};",
      "class C {",
      "  static {",
      "    // nothing to set up",
      "  }",
      "}",
      "switch (kind) {",
      "  // no kinds yet",
      "}",
      "",
    ].join("\n");

    expect(removeComments(source).changed).toBe(false);
  });

  it("removes the comments of blocks that hold code as usual", () => {
    const source = "if (a) {\n  // gone\n  run();\n}\n";

    expect(removeComments(source).code).toBe("if (a) {\n  run();\n}\n");
  });

  it("tells the comment of an empty function body from one in a body that holds code", () => {
    const source = "function f() {\n  // gone\n  return;\n}\nfunction g() {\n  // kept\n}\n";
    const result = removeComments(source);

    expect(result.code).toBe("function f() {\n  return;\n}\nfunction g() {\n  // kept\n}\n");
    expect(scanComments(result.code).map((comment) => comment.directive)).toEqual(["empty-block"]);
  });

  it("keeps a comment between `static` and the brace of an empty static block, which oxlint counts", () => {
    const source = "class C {\n  /* gone */ static /* kept */ {}\n}\n";
    const result = removeComments(source);

    expect(result.code).toBe("class C {\n  static /* kept */ {}\n}\n");
    expect(result.kept.map((comment) => comment.directive)).toEqual(["empty-block"]);
  });
});

describe("removeComments in files that hold no code", () => {
  it("keeps the `///` comments that keep no-empty-file from reporting the file", () => {
    const source = '"use strict";\n/// placeholder until the API lands\n// TODO: fill in\n';
    const result = removeComments(source);

    expect(result.code).toBe('"use strict";\n/// placeholder until the API lands\n');
    expect(result.kept.map((comment) => comment.directive)).toEqual(["empty-file"]);
  });

  it("removes every comment of an empty file without one, which the rules report either way", () => {
    expect(removeComments("// TODO: fill in\n/* later */\n").code).toBe("");
  });

  it("removes `///` comments like any other once the file holds code", () => {
    expect(removeComments("/// note\nexport const x = 1;\n").code).toBe("export const x = 1;\n");
  });
});

// Verified against Vitest 5.1's v8 and istanbul providers (ast-v8-to-istanbul
// 1.0.7, @vitest/istanbul-lib-instrument 2.1.0), c8 and monocart-coverage-reports.
describe("removeComments around the coverage hints Vitest's providers read", () => {
  it("keeps the comments between a next-node hint and its node, which leave ast-v8-to-istanbul's hint without a target", () => {
    const sameLine = "/* v8 ignore next */ /* see #12 */ export function f() {}\n";
    const trailing = "/* v8 ignore next */ // why\nb();\n";
    const below = "/* istanbul ignore if */\n\n// rare, see #12\nif (x) {\n  f();\n}\n";

    expect(removeComments(sameLine).code).toBe(sameLine);
    expect(removeComments(trailing).code).toBe(trailing);
    expect(removeComments(below).kept.map((comment) => comment.text)).toEqual([
      "/* istanbul ignore if */",
      "// rare, see #12",
    ]);
  });

  it("keeps the first of several comments there, on the hint's own line where one stands on it", () => {
    // Any comment after the hint leaves ast-v8-to-istanbul's without a target;
    // one on the hint's line also keeps monocart from counting the line below.
    expect(removeComments("/* v8 ignore next */\n// one\n// two\nfoo();\n").code).toBe(
      "/* v8 ignore next */\n// one\nfoo();\n",
    );
    expect(removeComments("/* v8 ignore next */ /* one */ /* two */\n// three\nfoo();\n").code).toBe(
      "/* v8 ignore next */ /* one */\n\nfoo();\n",
    );
  });

  it("keeps none where a comment that stays already stands there", () => {
    const below = "/* c8 ignore next */\n// eslint-disable-next-line no-console\n// gone\nconsole.log(1);\n";
    const sameLine = "/* c8 ignore next */ /* eslint-disable-line */\n// gone\na();\n";

    expect(removeComments(below).code).toBe(
      "/* c8 ignore next */\n// eslint-disable-next-line no-console\n\nconsole.log(1);\n",
    );
    expect(removeComments(sameLine).code).toBe("/* c8 ignore next */ /* eslint-disable-line */\n\na();\n");
  });

  it("keeps the one on the hint's line even where a comment stays below it", () => {
    const source = "/* c8 ignore next */ /* note */\n// eslint-disable-next-line no-console\nconsole.log(1);\n";

    expect(removeComments(source).changed).toBe(false);
  });

  it("still removes the comments past the start of the node, and those after a hint no code follows", () => {
    const inside = "/* c8 ignore else */\nif (x) {\n  f(); // gone\n} else {\n  g();\n}\n";

    expect(removeComments(inside).code).toBe("/* c8 ignore else */\nif (x) {\n  f();\n} else {\n  g();\n}\n");
    expect(removeComments("f();\n/* v8 ignore next */\n\n// gone\n").code).toBe("f();\n/* v8 ignore next */\n\n");
  });

  it("does not shield the gap after a file hint, which applies wherever it stands", () => {
    expect(removeComments("/* v8 ignore file */\n\n// gone\nf();\n").code).toBe("/* v8 ignore file */\n\nf();\n");
  });

  it("holds no line below the hints that apply to a node, which no tool counts lines for", () => {
    // istanbul and ast-v8-to-istanbul alone read the `istanbul` hints and the
    // `if` and `else` forms, and apply them to a node wherever its line is.
    const inBlock = "/* istanbul ignore if */ if (!scope) {\n  // never happens\n  return;\n}\n";
    const elseForm = "/* v8 ignore else */ if (x) {\n  // note\n  a();\n} else {\n  b();\n}\n";
    const trailing = "/* istanbul ignore next */ // why\n// gone\nfoo();\n";

    expect(removeComments(inBlock).code).toBe("/* istanbul ignore if */ if (!scope) {\n  return;\n}\n");
    expect(removeComments(elseForm).code).toBe("/* v8 ignore else */ if (x) {\n  a();\n} else {\n  b();\n}\n");
    expect(removeComments(trailing).code).toBe("/* istanbul ignore next */ // why\nfoo();\n");
    // With a count, ast-v8-to-istanbul 1.1 counts the lines below an istanbul hint too.
    expect(removeComments("/* istanbul ignore next 2 */\nf();\n// gone\ng();\n").code).toBe(
      "/* istanbul ignore next 2 */\nf();\n\ng();\n",
    );
    // c8 and monocart count the line below an `ignore next` of theirs.
    expect(removeComments("/* v8 ignore next */ if (x) {\n  // note\n  a();\n}\n").code).toBe(
      "/* v8 ignore next */ if (x) {\n\n  a();\n}\n",
    );
  });

  it("counts the lines monocart reads from digits glued to `next`", () => {
    const source = "// v8 ignore next3\nf();\n// note\ng();\n// gone\nh();\n";

    expect(removeComments(source).code).toBe("// v8 ignore next3\nf();\n\ng();\nh();\n");
  });

  it("keeps a comment mentioning import.meta.vitest, which makes Vitest run an includeSource file", () => {
    const inSource = ["import", "meta", "vitest"].join(".");
    const source = `// tests run through ${inSource}\nexport const a = 1;\n`;

    expect(removeComments(source).kept.map((comment) => comment.directive)).toEqual([inSource]);
  });
});

// Verified against TypeScript's organizeImports (tsc 6, and tsc 7's port by
// reading its source), prettier-plugin-organize-imports and dprint's
// TypeScript plugin; see also remove.organize.test.ts.
describe("removeComments between groups of imports", () => {
  const b = 'import { b } from "./b";';
  const a = 'import { a } from "./a";';

  it("removes the comment line that holds two groups apart, leaving an empty line in its place", () => {
    const source = [
      'import { readFile } from "node:fs/promises";',
      "// local modules",
      'import { parse } from "./parse.js";',
      "",
      "export const run = () => parse(readFile); // gone",
      "",
    ].join("\n");
    const result = removeComments(source);

    expect(result.code).toBe(source.replace("// local modules\n", "\n").replace(" // gone", ""));
    expect(result.removed.map((comment) => comment.text)).toEqual(["// local modules", "// gone"]);
    expect(result.kept).toEqual([]);
  });

  it("adds no empty line where a blank line still holds the groups apart", () => {
    expect(removeComments(`${b}\n\n// note\n${a}\n`).code).toBe(`${b}\n\n${a}\n`);
    expect(removeComments(`${b}\n// note\n\n${a}\n`).code).toBe(`${b}\n\n${a}\n`);
  });

  it("leaves one empty line for all the comments between two groups", () => {
    for (const between of ["// one\n// two\n", "/* one */ /* two */\n", "/* one\n   two */\n", "// note\n/* x\n */ "]) {
      expect(removeComments(`${b}\n${between}${a}\n`).code).toBe(`${b}\n\n${a}\n`);
    }
  });

  it("leaves an empty line where only dprint counts the line breaks inside a comment", () => {
    // organizeImports then starts a group there too, which keeps the order of
    // the one group it sorted, while dprint would sort its two groups as one.
    for (const source of [`${b}\n/* note\n */ ${a}\n`, `${b} /* note\n */\n${a}\n`, `${b} /* x\n */ // y\n${a}\n`]) {
      expect(removeComments(source).code).toBe(`${b}\n\n${a}\n`);
    }
  });

  it("ends both line breaks around the empty line in a line feed, with the file's CRLF where it has one", () => {
    expect(removeComments(`${b}\r\n// note\r\n${a}\r\n`).code).toBe(`${b}\r\n\r\n${a}\r\n`);
    expect(removeComments(`${b}\r// note\n${a}\n`).code).toBe(`${b}\r\n\n${a}\n`);
    expect(removeComments(`${b}\n// note\r${a}\n`).code).toBe(`${b}\n\n${a}\n`);
  });

  it("leaves the empty line beside a comment that stays on a declaration's line", () => {
    expect(removeComments(`${b}\n// note\n/*! k */ ${a}\n`).code).toBe(`${b}\n\n/*! k */ ${a}\n`);
    expect(removeComments(`${b} /*! k */\n// note\n${a}\n`).code).toBe(`${b} /*! k */\n\n${a}\n`);
  });

  it("removes a multi-line comment a line break takes the place of, where organizeImports then starts a group", () => {
    expect(removeComments(`${b} /* note\n more */ /*! legal */\n${a}\n`).code).toBe(`${b}\n /*! legal */\n${a}\n`);
  });

  it("still removes the comments that share a line with the declarations", () => {
    expect(removeComments(`${b} // note\n/* x */ ${a}\n`).code).toBe(`${b}\n${a}\n`);
  });

  it("leaves an empty line between `export … from`s, in ambient modules and past other statements", () => {
    expect(removeComments('export * from "./b";\n// note\nexport * from "./a";\n').code).toBe(
      'export * from "./b";\n\nexport * from "./a";\n',
    );
    expect(removeComments(`declare module "m" {\n  ${b}\n  // note\n  ${a}\n}\n`).code).toBe(
      `declare module "m" {\n  ${b}\n\n  ${a}\n}\n`,
    );
    expect(removeComments(`${b}\nf();\n// note\n${a}\n`).code).toBe(`${b}\nf();\n\n${a}\n`);
  });

  it("lets a kept directive hold the gap, so no empty line goes in", () => {
    const source = `${b}\n// note\n// eslint-disable-next-line import/no-cycle\n${a}\n`;

    expect(removeComments(source).code).toBe(`${b}\n// eslint-disable-next-line import/no-cycle\n${a}\n`);
  });

  it("leaves an empty line in place of a directive holding the gap when directives go", () => {
    const source = `${b}\n// eslint-disable-next-line import/no-cycle\n${a}\n`;

    expect(removeComments(source, { removeDirectives: true }).code).toBe(`${b}\n\n${a}\n`);
  });

  it("removes a comment that an empty line follows, though Biome starts a chunk only there", () => {
    // No empty line can take the place of the comment for Biome, whose chunks
    // join; organizeImports and dprint keep their groups apart at the empty line.
    const source = [
      'import { z } from "./z";',
      "// local modules",
      "",
      'import { a } from "./a";',
      "",
      "export const all = [a, z];",
      "",
    ].join("\n");

    expect(removeComments(source).code).toBe(source.replace("// local modules\n", ""));
  });
});

// Checked against the real eslint-plugin-import 2.32.0, eslint-plugin-import-x
// 4.17.1, eslint-plugin-import-lite 0.6.0 and oxlint 1.91.0: 1.19.0's removal
// put the code right below the import, which their newline-after-import
// reported as missing its empty line.
describe("removeComments between the imports and the code after them", () => {
  const a = 'import { a } from "./a";';

  it("removes the comment line right below the imports, leaving an empty line in its place", () => {
    const source = [
      'import { readFile } from "node:fs/promises";',
      'import { parse } from "./parse.js";',
      "// read the config the way the CLI does, per the review",
      "export const load = (path: string) => parse(readFile(path)); // gone",
      "",
    ].join("\n");
    const result = removeComments(source);

    expect(result.code).toBe(
      source.replace("// read the config the way the CLI does, per the review\n", "\n").replace(" // gone", ""),
    );
    expect(result.removed).toHaveLength(2);
    expect(result.kept).toEqual([]);
  });

  it("leaves an empty line below the comments trailing the imports, which eslint-plugin-import-x measures from", () => {
    // Checked against eslint-plugin-import-x 4.18.1: the directive trailing
    // the import ends on the second line, so the code has to start on the
    // fourth. Over 14,487 generated sources 1.22.0's removal added a report
    // in 114, and this one adds none.
    const source = `${a} /* eslint-disable no-undef\n */\n// note\nf(a);\n`;

    expect(removeComments(source).code).toBe(`${a} /* eslint-disable no-undef\n */\n\nf(a);\n`);
    expect(removeComments(`const x = require("x"); /*! legal\n */\n// note\nf(x);\n`).code).toBe(
      `const x = require("x"); /*! legal\n */\n\nf(x);\n`,
    );
  });

  it("leaves an empty line below an `export` that ends the comments trailing the import", () => {
    // Checked against eslint-plugin-import-x 4.18.1, which stops at the
    // `export` in front of a decorated class: the notice ends on the second
    // line, and the decorator has to start on the fourth. 1.23.0 read the
    // note as trailing the import too, and brought the decorator up to the
    // third line.
    expect(removeComments(`${a} /*! legal\n */ export /* note\n */\n@d class C {}\n`).code).toBe(
      `${a} /*! legal\n */ export\n\n@d class C {}\n`,
    );
    expect(removeComments(`${a} /*! legal\n */ export default /* note\n */\n@d class C {}\n`).code).toBe(
      `${a} /*! legal\n */ export default\n\n@d class C {}\n`,
    );
  });

  it("leaves an empty line in front of a `;` that opens the next statement's line", () => {
    // Checked against eslint-plugin-import-x 4.20.1: from 4.19.0 on the rule
    // leaves such a `;` to the statement after it and measures from the token
    // in front of it, so the comment lines between the two count. Over 17,049
    // generated sources 1.24.0's removal added a report in 101, and this one
    // adds none.
    const bare = 'import { a } from "./a"';

    expect(removeComments(`${bare}\n// note\n;[a].forEach(f);\n`).code).toBe(`${bare}\n\n;[a].forEach(f);\n`);
    expect(removeComments(`${bare} // why\n// one\n/* two */ ;[a].forEach(f);\n`).code).toBe(
      `${bare}\n\n;[a].forEach(f);\n`,
    );
    expect(removeComments(`${bare}\n/* note\n */ ;[a].forEach(f);\n`).code).toBe(`${bare}\n\n;[a].forEach(f);\n`);
    expect(removeComments(`const x = require("x")\n/* note\n   more */\n;(function () {})();\n`).code).toBe(
      `const x = require("x")\n\n;(function () {})();\n`,
    );
    expect(removeComments(`${bare}\n// note\n;@d export class C {}\n`).code).toBe(`${bare}\n\n;@d export class C {}\n`);
  });

  it("leaves an empty line in front of a `;` that ends a statement nested in the one holding the require", () => {
    // The rule takes the last token of the whole statement, whichever
    // statement in it the `;` ends. Checked against eslint-plugin-import-x
    // 4.20.1.
    expect(removeComments(`if (c) require("x")\n// note\n;[1].forEach(f)\n`).code).toBe(
      `if (c) require("x")\n\n;[1].forEach(f)\n`,
    );
    expect(removeComments(`l: require("x") // why\n/* note */\n;(function () {})()\n`).code).toBe(
      `l: require("x")\n\n;(function () {})()\n`,
    );
  });

  it("removes the comments after a require that no `;` ends", () => {
    expect(removeComments(`const x = require("x") // why\nf(x) // note\n`).code).toBe(`const x = require("x")\nf(x)\n`);
    expect(removeComments(`require("x")\n// note\nf()\n`).code).toBe(`require("x")\n\nf()\n`);
    expect(removeComments(`let { a, b } = require("x")\n\n// note\nfunction f() {}\n`).code).toBe(
      `let { a, b } = require("x")\n\nfunction f() {}\n`,
    );
  });

  it("leaves none in front of a `;` the rule gives to the import", () => {
    const bare = 'import { a } from "./a"';

    // The statement starts below the `;`, which ends the import then.
    expect(removeComments(`${bare}\n// note\n; // why\n[a].forEach(f);\n`).code).toBe(`${bare}\n;\n[a].forEach(f);\n`);
    // One line down was not enough before either.
    expect(removeComments(`${bare} // note\n;[a].forEach(f);\n`).code).toBe(`${bare}\n;[a].forEach(f);\n`);
  });

  it("adds no empty line where a blank line stays", () => {
    expect(removeComments(`${a}\n\n// note\nf(a);\n`).code).toBe(`${a}\n\nf(a);\n`);
    expect(removeComments(`${a}\n// note\n\nf(a);\n`).code).toBe(`${a}\n\nf(a);\n`);
  });

  it("leaves one empty line for all the comments after the import", () => {
    for (const between of ["\n// one\n// two\n", "\n/* one */ /* two */\n", " // trailing\n// note\n"]) {
      expect(removeComments(`${a}${between}f(a);\n`).code).toBe(`${a}\n\nf(a);\n`);
    }
  });

  it("leaves an empty line in place of a multi-line comment whose own line breaks the rules count", () => {
    expect(removeComments(`${a}\n/**\n * The parser.\n */ export const p = a;\n`).code).toBe(
      `${a}\n\nexport const p = a;\n`,
    );
    expect(removeComments(`${a} /* note\n */\nf(a);\n`).code).toBe(`${a}\n\nf(a);\n`);
  });

  it("leaves an empty line after a require and an `import x = …`, and in front of a decorated class", () => {
    expect(removeComments('const fs = require("node:fs");\n// note\nfs.readFileSync("a");\n').code).toBe(
      'const fs = require("node:fs");\n\nfs.readFileSync("a");\n',
    );
    expect(removeComments('import fs = require("node:fs");\n// note\nfs.readFileSync("a");\n').code).toBe(
      'import fs = require("node:fs");\n\nfs.readFileSync("a");\n',
    );
    expect(removeComments(`${a}\n// note\n@sealed\nexport class C {}\n`).code).toBe(
      `${a}\n\n@sealed\nexport class C {}\n`,
    );
  });

  it("measures a class from its first decorator, past an `export` in front of it", () => {
    // `export` holds the decorator two lines down without the comment.
    expect(removeComments(`${a}\n// gone\nexport\n@sealed class C {}\n`).code).toBe(
      `${a}\nexport\n@sealed class C {}\n`,
    );
    expect(removeComments(`${a} export\n// note\n@sealed class C {}\n`).code).toBe(
      `${a} export\n\n@sealed class C {}\n`,
    );
  });

  it("leaves an empty line that only eslint-plugin-import's line breaks set apart, after a lone CR or U+2028", () => {
    expect(removeComments(`${a}\r// note\rf(a);\r`).code).toBe(`${a}\r\n\nf(a);\r`);
    expect(removeComments(`${a}\u2028// note\u2029f(a);\n`).code).toBe(`${a}\u2028\n\nf(a);\n`);
  });

  it("leaves an empty line after the imports of an ambient module or a namespace", () => {
    expect(removeComments(`declare module "m" {\n  ${a}\n  // note\n  export const x: typeof a;\n}\n`).code).toBe(
      `declare module "m" {\n  ${a}\n\n  export const x: typeof a;\n}\n`,
    );
    expect(removeComments("namespace N {\n  import n = M.n;\n  // note\n  export const y = n;\n}\n").code).toBe(
      "namespace N {\n  import n = M.n;\n\n  export const y = n;\n}\n",
    );
  });

  it("leaves an empty line in each gap where groups of imports and the code after them would touch", () => {
    const b = 'import { b } from "./b";';

    expect(removeComments(`${b}\n// local\n${a}\n// the code\nf(a, b);\n`).code).toBe(`${b}\n\n${a}\n\nf(a, b);\n`);
  });

  it("removes the comments after an `export import`, between imports and at the end of the file as before", () => {
    expect(removeComments("export import n = N.m;\n// gone\nf(n);\n").code).toBe("export import n = N.m;\nf(n);\n");
    expect(removeComments("import n = N.m;\n// gone\nimport o = N.o;\n\nf(n, o);\n").code).toBe(
      "import n = N.m;\nimport o = N.o;\n\nf(n, o);\n",
    );
    expect(removeComments('const x = require("x");\n// gone\nconst y = require("y");\n\nf(x, y);\n').code).toBe(
      'const x = require("x");\nconst y = require("y");\n\nf(x, y);\n',
    );
    expect(removeComments(`${a}\n// gone\n`).code).toBe(`${a}\n`);
  });

  it("leaves the line break of a multi-line comment in the gap, so each linter counts what it counted", () => {
    // The comment's lone CR stays: eslint-plugin-import still finds its
    // empty line, and oxlint, which counts line feeds, finds none as before.
    const source = `${a} /* note\r more */ /*! legal */\nf(a);\n`;

    expect(removeComments(source).code).toBe(`${a}\r /*! legal */\nf(a);\n`);
  });

  it("lets a kept directive hold the line, so no empty line goes in", () => {
    const source = `${a}\n// note\n// eslint-disable-next-line no-console\nconsole.log(a);\n`;

    expect(removeComments(source).code).toBe(`${a}\n// eslint-disable-next-line no-console\nconsole.log(a);\n`);
  });

  it("leaves an empty line in place of a directive holding the line when directives go", () => {
    const source = `${a}\n// eslint-disable-next-line no-console\nconsole.log(a);\n`;

    expect(removeComments(source, { removeDirectives: true }).code).toBe(`${a}\n\nconsole.log(a);\n`);
  });
});

// Checked against the real Rspack 1.7.12, 2.0.8 and 2.3.1: 1.16.0's removal
// renamed the chunks these comments name and bundled the URL the ignore key
// leaves alone.
describe("removeComments around the magic comments Rspack reads", () => {
  it("keeps the rspack-prefixed ones and the webpack keys Rspack finds past other text", () => {
    const source = [
      'import(/* rspackChunkName: "settings" */ /* lazy */ "./settings");',
      'new URL(/* rspackIgnore: true */ "./logo.svg", import.meta.url);',
      'import(/* load later; webpackChunkName: "chart" */ "./chart");',
      'import(/* "webpackChunkName": "table" */ "./table");',
      "",
    ].join("\n");

    const result = removeComments(source);

    expect(result.code).toBe(source.replace(" /* lazy */", ""));
    expect(result.kept.map((comment) => comment.directive)).toEqual(Array(4).fill("rspack-magic-comment"));
  });
});
