import { describe, it, expect } from "vitest";
import { kindOf } from "../test/comments.js";
import {
  activePositionalDirectives,
  bunMarkerOffset,
  carriesAstGrepSuppression,
  detectDirective,
  directiveNames,
  isLegalComment,
} from "./directives.js";

describe("detectDirective", () => {
  it.each([
    ["// @ts-ignore", "@ts-ignore"],
    ["// @ts-expect-error reason", "@ts-expect-error"],
    ["// @ts-nocheck", "@ts-nocheck"],
    ["// @ts-check", "@ts-check"],
    ["//@ts-ignore no space", "@ts-ignore"],
    ["///@ts-ignore triple-slash form", "@ts-ignore"],
    ["/// @ts-expect-error triple-slash form", "@ts-expect-error"],
  ])("detects TypeScript compiler directives: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("treats commented-out directives with extra slashes as ordinary comments", () => {
    expect(detectDirective("line", "// / @ts-ignore")).toBeUndefined();
    expect(detectDirective("line", "/// eslint-disable-next-line no-console")).toBeUndefined();
    expect(detectDirective("line", "///# sourceMappingURL=x.map")).toBeUndefined();
  });

  it("matches the slashes and blanks either tsc skips before a suppression", () => {
    // tsc 6 allows one extra slash and any whitespace before the `@`; tsc 7
    // (the Go port) any number of extra slashes, but only spaces and tabs.
    expect(detectDirective("line", "//// @ts-ignore")).toBe("@ts-ignore");
    expect(detectDirective("line", "////////@ts-expect-error")).toBe("@ts-expect-error");
    expect(detectDirective("line", "//\u00a0@ts-ignore")).toBe("@ts-ignore");
    expect(detectDirective("line", "///\u00a0@ts-ignore")).toBe("@ts-ignore");
    expect(detectDirective("line", "//// \u00a0@ts-ignore")).toBeUndefined();
  });

  it.each([
    ["// eslint-disable-next-line no-console", "eslint-disable-next-line"],
    ["// eslint-disable-line", "eslint-disable-line"],
    ["// eslint-enable", "eslint-enable"],
    ["// oxlint-disable-next-line", "oxlint-disable-next-line"],
    ["// biome-ignore lint: reason", "biome-ignore"],
    ["// deno-lint-ignore no-explicit-any", "deno-lint-ignore"],
    ["// prettier-ignore", "prettier-ignore"],
    ["// oxfmt-ignore", "oxfmt-ignore"],
    ["// tslint:disable-next-line:no-any", "tslint:disable-next-line"],
    ["// jshint ignore:line", "jshint"],
    ["// jscs:disable requireCurlyBraces", "jscs:disable"],
    ["// jscs:enable", "jscs:enable"],
    ["// jscs: enable", "jscs:enable"],
    ["// jscs:ignore requireCurlyBraces", "jscs:ignore"],
  ])("detects linter directives: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("detects block-form jshint option comments", () => {
    expect(detectDirective("block", "/* jshint esversion: 6 */")).toBe("jshint");
    expect(detectDirective("block", "/* jshint ignore:start */")).toBe("jshint");
    expect(detectDirective("block", "/* jshint -W034 */")).toBe("jshint");
  });

  it("follows label-plus-options directives onto later lines", () => {
    expect(detectDirective("block", "/* jshint\n   esversion: 6\n*/")).toBe("jshint");
    expect(detectDirective("block", '/* eslint\n   quotes: ["error", "double"]\n*/')).toBe("eslint");
    expect(detectDirective("block", "/* globals\n   window, document\n*/")).toBe("globals");
    // The label still has to open the comment.
    expect(detectDirective("block", "/* notes\n   jshint esversion: 6\n*/")).toBeUndefined();
  });

  it("splits joined directives on every JS line terminator", () => {
    expect(detectDirective("block", "/* jshint\r * esversion: 6\r */")).toBe("jshint");
    expect(detectDirective("block", "/* jshint\u2028 * esversion: 6\u2028 */")).toBe("jshint");
    expect(detectDirective("block", "/* jshint\u2029 * esversion: 6\u2029 */")).toBe("jshint");
  });

  it("keeps bare or prose mentions of the legacy tools ordinary", () => {
    expect(detectDirective("line", "// jshint")).toBeUndefined();
    expect(detectDirective("line", "// jshint is no longer used here")).toBeUndefined();
    expect(detectDirective("line", "// jscs:configuration notes")).toBeUndefined();
    expect(detectDirective("line", "// oxfmt-ignores nothing")).toBeUndefined();
  });

  it("rejects hyphenated lookalikes of the formatter suppressions", () => {
    expect(detectDirective("line", "// oxfmt-ignore-more")).toBeUndefined();
    expect(detectDirective("line", "// prettier-ignore-more")).toBeUndefined();
    // Range ignores exist in prettier's Markdown printer only; in JavaScript
    // and TypeScript isPrettierIgnoreComment compares the whole trimmed
    // comment with `prettier-ignore`, so these are ordinary comments.
    expect(detectDirective("line", "// prettier-ignore-start")).toBeUndefined();
    expect(detectDirective("line", "// prettier-ignore-end")).toBeUndefined();
  });

  it("requires formatter suppressions to be the whole comment, like their parsers", () => {
    expect(detectDirective("line", "// oxfmt-ignore is obsolete")).toBeUndefined();
    expect(detectDirective("line", "// prettier-ignore because it is hand-aligned")).toBeUndefined();
    expect(detectDirective("block", "/* oxfmt-ignore\nprose */")).toBeUndefined();
    expect(detectDirective("block", "/* prettier-ignore\nprose */")).toBeUndefined();
    expect(detectDirective("block", "/* oxfmt-ignore */")).toBe("oxfmt-ignore");
  });

  it("detects block-form eslint directives", () => {
    expect(detectDirective("block", "/* eslint-disable no-console */")).toBe("eslint-disable");
    expect(detectDirective("block", '/* eslint eqeqeq: "error" */')).toBe("eslint");
    expect(detectDirective("block", "/* global describe, it */")).toBe("global");
    expect(detectDirective("block", "/* globals window */")).toBe("globals");
    expect(detectDirective("block", "/* exported helper */")).toBe("exported");
  });

  it("does not treat eslint config or global forms as directives in line comments", () => {
    expect(detectDirective("line", "// eslint is a nice tool")).toBeUndefined();
    expect(detectDirective("line", "// global state is bad")).toBeUndefined();
  });

  it.each([
    ["/* istanbul ignore next */", "istanbul-ignore-next"],
    ["/* istanbul ignore file */", "istanbul-ignore-file"],
    ["/* c8 ignore start */", "c8-ignore-start"],
    ["/* c8 ignore next */", "c8-ignore-next"],
    ["/* v8 ignore next 3 */", "v8-ignore-next"],
    ["/* node:coverage disable */", "node:coverage-disable"],
    ["/* node:coverage ignore next */", "node:coverage-ignore"],
  ])("detects coverage directives with their mode: %s", (text, expected) => {
    expect(detectDirective("block", text)).toBe(expected);
  });

  it("detects coverage pragmas in line comments too, like Vitest's v8 provider", () => {
    // The c8 CLI and Node core only parse block comments, but
    // ast-v8-to-istanbul (Vitest coverage) strips `//` as well, so a line
    // comment can be an active hint and has to stay protected.
    expect(detectDirective("line", "// c8 ignore next")).toBe("c8-ignore-next");
    expect(detectDirective("line", "// v8 ignore next")).toBe("v8-ignore-next");
    expect(detectDirective("line", "// node:coverage ignore next")).toBe("node:coverage-ignore");
    expect(detectDirective("line", "// istanbul ignore next")).toBe("istanbul-ignore-next");
  });

  it("matches @ts suppression directives by prefix, like the compiler", () => {
    expect(detectDirective("line", "// @ts-ignoreTODO fix later")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* note\n@ts-expect-errorfoo */")).toBe("@ts-expect-error");
  });

  it("keeps the compiler's case rules: suppressions are case-sensitive, check pragmas are not", () => {
    expect(detectDirective("line", "// @ts-IGNORE")).toBeUndefined();
    expect(detectDirective("line", "// @TS-NOCHECK")).toBe("@ts-nocheck");
    expect(detectDirective("line", "// @ts-nocheckfoo")).toBeUndefined();
    expect(detectDirective("line", "// @ts-nocheck extra words")).toBe("@ts-nocheck");
  });

  it("ends check pragma names where either tsc's pragma parser does", () => {
    // tsc 6 reads the name as `[^\s:]+`, so a hyphen or dot extends it into an
    // unknown pragma while `:` starts the argument text; tsc 7 reads it as a
    // run of letters and hyphens, so a dot, digit or underscore ends it.
    expect(detectDirective("line", "// @ts-nocheck:reason")).toBe("@ts-nocheck");
    expect(detectDirective("line", "// @ts-check\tstrict")).toBe("@ts-check");
    expect(detectDirective("line", "// @ts-nocheck-foo")).toBeUndefined();
    expect(detectDirective("line", "// @ts-nocheck.")).toBe("@ts-nocheck");
    expect(detectDirective("line", "// @ts-nocheck1")).toBe("@ts-nocheck");
    expect(detectDirective("line", "// @ts-check_strict")).toBe("@ts-check");
    // Before the `@`, tsc 7 skips only spaces and tabs.
    expect(detectDirective("line", "//\u00a0@ts-nocheck.")).toBeUndefined();
  });

  it("honours block @ts directives on the block's last line, like TypeScript", () => {
    expect(detectDirective("block", "/* @ts-ignore */")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* note\n@ts-expect-error */")).toBe("@ts-expect-error");
    expect(detectDirective("block", "/* note\n * @ts-ignore */")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* note\n  * @ts-ignore */")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* note\r@ts-ignore */")).toBe("@ts-ignore");
  });

  it("honours @ts directives that open a comment too, as Flow does in TypeScript files", () => {
    // Flow strips spaces, tabs, line breaks and stars from the front of the
    // comment value and needs an identifier boundary after the name.
    expect(detectDirective("block", "/* @ts-ignore\nnote */")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* @ts-ignore\n */")).toBe("@ts-ignore");
    expect(detectDirective("block", "/*\n * @ts-expect-error: legacy\n */")).toBe("@ts-expect-error");
    expect(detectDirective("line", "// * @ts-ignore")).toBe("@ts-ignore");
    expect(detectDirective("block", "/* @ts-ignoreTODO\nnote */")).toBeUndefined();
  });

  it("treats a block @ts directive on neither its first nor its last line as ordinary", () => {
    // tsc slices the literal last line of the comment and Flow reads the start
    // of its value; anywhere else the directive is inert, so the comment must
    // stay removable.
    expect(detectDirective("block", "/* note\n@ts-ignore\n */")).toBeUndefined();
    expect(detectDirective("block", "/* note\n * @ts-expect-error\n\t*/")).toBeUndefined();
    expect(detectDirective("block", "/* note\u2028@ts-ignore\u2028*/")).toBeUndefined();
  });

  it("rejects marker runs broken by whitespace, matching tsc's block regex", () => {
    // tsc allows whitespace, then one run of `/`/`*`, then whitespace before
    // the directive; `/ * @ts-ignore */` interleaves them and is inert.
    expect(detectDirective("block", "/* / * @ts-ignore */")).toBeUndefined();
    expect(detectDirective("block", "/*@ts-ignore*/")).toBe("@ts-ignore");
    expect(detectDirective("block", "/** @ts-expect-error */")).toBe("@ts-expect-error");
  });

  it("keeps block-form check pragmas ordinary, since TypeScript ignores them", () => {
    expect(detectDirective("block", "/* @ts-nocheck */")).toBeUndefined();
    expect(detectDirective("block", "/* @ts-check */")).toBeUndefined();
  });

  it("treats leading stars in line comments as content, not markers", () => {
    expect(detectDirective("line", "// * eslint-disable-next-line no-console")).toBeUndefined();
    expect(detectDirective("line", "// * prettier-ignore")).toBeUndefined();
  });

  // The pragma names are assembled at runtime so vitest's own docblock-environment
  // detection does not pick them up from this test file's source.
  const jestPragma = ["@jest", "environment"].join("-");
  const vitestPragma = ["@vitest", "environment"].join("-");

  it.each([
    ['/* webpackChunkName: "chunk" */', "webpack-magic-comment"],
    ['/* rspackChunkName: "chunk" */', "rspack-magic-comment"],
    ["/* turbopackIgnore: true */", "turbopack-magic-comment"],
    ["/* turbopackOptional: true */", "turbopack-magic-comment"],
    ["/* @vite-ignore */", "@vite-ignore"],
    ["/* #__PURE__ */", "#__PURE__"],
    ["/* @__NO_SIDE_EFFECTS__ */", "@__NO_SIDE_EFFECTS__"],
    ["/* @jsxImportSource preact */", "@jsxImportSource"],
    [`/** ${jestPragma} jsdom */`, jestPragma],
    [`/** ${vitestPragma} happy-dom */`, vitestPragma],
  ])("detects bundler and tooling pragmas: %s", (text, expected) => {
    expect(detectDirective("block", text)).toBe(expected);
  });

  it("detects triple-slash references only for line comments", () => {
    expect(detectDirective("line", '/// <reference path="./a.d.ts" />')).toBe("triple-slash-reference");
    expect(detectDirective("line", '/// <amd-module name="m" />')).toBe("triple-slash-amd-module");
    expect(detectDirective("line", "/// just a heavy comment")).toBeUndefined();
  });

  it("requires the tag shape either tsc parses", () => {
    expect(detectDirective("line", '/// <REFERENCE types="node" />')).toBe("triple-slash-reference");
    expect(detectDirective("line", '///<reference lib="dom"/>')).toBe("triple-slash-reference");
    // tsc 6 needs whitespace after the name and a closing `/>`; tsc 7 needs
    // neither, and rejects a bare tag with an error instead of ignoring it.
    expect(detectDirective("line", '/// <reference types="node">')).toBe("triple-slash-reference");
    expect(detectDirective("line", '///\t<reference path="./a.d.ts"')).toBe("triple-slash-reference");
    expect(detectDirective("line", "/// <reference>")).toBe("triple-slash-reference");
    expect(detectDirective("line", "/// <reference/>")).toBe("triple-slash-reference");
    expect(detectDirective("line", '/// <references path="./a.d.ts" />')).toBeUndefined();
    expect(detectDirective("line", '/// <reference-x path="./a.d.ts" />')).toBeUndefined();
    expect(detectDirective("line", "/// see <reference>")).toBeUndefined();
  });

  it("drops AMD directives that lack the argument tsc requires", () => {
    expect(detectDirective("line", '/// <amd-dependency path="./legacy" />')).toBe("triple-slash-amd-dependency");
    expect(detectDirective("line", '/// <amd-dependency name="legacy" />')).toBeUndefined();
    expect(detectDirective("line", "/// <amd-module />")).toBeUndefined();
    expect(detectDirective("line", "/// <amd-module name=unquoted />")).toBeUndefined();
  });

  it("detects editor folding regions", () => {
    expect(detectDirective("line", "//#region helpers")).toBe("#region");
    expect(detectDirective("line", "// #endregion")).toBe("#endregion");
  });

  it("detects source map pragmas", () => {
    expect(detectDirective("line", "//# sourceMappingURL=index.js.map")).toBe("sourceMappingURL");
    expect(detectDirective("line", "//@ sourceMappingURL=legacy.js.map")).toBe("sourceMappingURL");
    expect(detectDirective("line", "//# sourceURL=eval.js")).toBe("sourceURL");
    expect(detectDirective("block", "/*# sourceMappingURL=styles.css.map */")).toBe("sourceMappingURL");
  });

  it("looks past jsdoc stars for the first content line", () => {
    expect(detectDirective("block", `/**\n * ${jestPragma} jsdom\n */`)).toBe(jestPragma);
  });

  it("finds docblock pragmas on later lines too", () => {
    expect(detectDirective("block", "/** docs first\n * @jsxImportSource preact\n */")).toBe("@jsxImportSource");
    expect(detectDirective("block", `/** docs first\n * ${vitestPragma} jsdom\n */`)).toBe(vitestPragma);
  });

  it("detects JSX pragmas in line comments and mid-text too, like Babel, esbuild and Bun", () => {
    expect(detectDirective("line", "// @jsx h")).toBe("@jsx");
    expect(detectDirective("line", "//@jsxFrag Fragment")).toBe("@jsxFrag");
    expect(detectDirective("line", "// TODO: switch to @jsxImportSource preact")).toBe("@jsxImportSource");
    // Every reader needs whitespace and an argument after the name, and only
    // block comments are matched case-insensitively.
    expect(detectDirective("line", "// @jsx")).toBeUndefined();
    expect(detectDirective("line", "// @jsx:h")).toBeUndefined();
    expect(detectDirective("line", "// @JSX h")).toBeUndefined();
  });

  it("matches JSX pragma names in any case in block comments, like tsc and deno_graph", () => {
    expect(detectDirective("block", "/** @JSX h */")).toBe("@jsx");
    expect(detectDirective("block", "/* @jsxfrag Fragment */")).toBe("@jsxFrag");
    expect(detectDirective("block", "/** @jsxImportSourceTypes npm:@types/react */")).toBe("@jsxImportSourceTypes");
    expect(detectDirective("block", "/** @jsxRuntime */")).toBeUndefined();
  });

  it("detects test-environment pragmas the way Vitest matches them", () => {
    // Vitest runs a bare regex over the file (also accepting the @jest-
    // spellings), so line comments, later lines, mid-text hits and the
    // -options form are all live. A tag without a value is inert.
    expect(detectDirective("line", `// ${jestPragma} jsdom`)).toBe(jestPragma);
    expect(detectDirective("line", `// ${vitestPragma} happy-dom`)).toBe(vitestPragma);
    expect(detectDirective("line", `// see ${vitestPragma} jsdom`)).toBe(vitestPragma);
    expect(detectDirective("block", `/** ${vitestPragma}-options {"url": "https://example.com"} */`)).toBe(
      `${vitestPragma}-options`,
    );
    expect(detectDirective("line", `// ${vitestPragma}`)).toBeUndefined();
    expect(detectDirective("line", `// ${vitestPragma}-options`)).toBeUndefined();
  });

  it("detects Vitest module tags right after the comment marker", () => {
    const tag = ["@module", "tag"].join("-");
    expect(detectDirective("line", `// ${tag} slow`)).toBe("@module-tag");
    expect(detectDirective("block", `/* ${tag} integration/db */`)).toBe("@module-tag");
    expect(detectDirective("line", `// see ${tag} slow`)).toBeUndefined();
    expect(detectDirective("line", `// ${tag}`)).toBeUndefined();
  });

  it("detects prettier pragma-mode pragmas only in docblocks", () => {
    expect(detectDirective("block", "/** @format */")).toBe("@format");
    expect(detectDirective("block", "/**\n * @prettier\n */")).toBe("@prettier");
    expect(detectDirective("block", "/** @noformat */")).toBe("@noformat");
    expect(detectDirective("block", "/** @noprettier */")).toBe("@noprettier");
    // jest-docblock keys run through `-`/`_`, so this is a different pragma.
    expect(detectDirective("block", "/** @prettier-plugin notes */")).toBeUndefined();
    expect(detectDirective("line", "// @format")).toBeUndefined();
  });

  it("reads prettier pragmas the way jest-docblock does", () => {
    // A `/*` comment is a docblock too, the key runs to the next blank, and
    // only spaces may precede the gutter star and the `@`.
    expect(detectDirective("block", "/* @format */")).toBe("@format");
    expect(detectDirective("block", "/**@format*/")).toBe("@format");
    expect(detectDirective("block", "/**\r\n * @noformat\r\n */")).toBe("@noformat");
    expect(detectDirective("block", "/** @format, */")).toBeUndefined();
    expect(detectDirective("block", "/** @format:reason */")).toBeUndefined();
    expect(detectDirective("block", "/** @FORMAT */")).toBeUndefined();
    expect(detectDirective("block", "/** foo @format */")).toBeUndefined();
    expect(detectDirective("block", "/**\n\t* @format\n */")).toBeUndefined();
    expect(detectDirective("block", "/**\n ** @format\n */")).toBeUndefined();
    expect(detectDirective("block", "/**\n *\t@format\n */")).toBeUndefined();
    // A U+2028 line terminator inside the comment defeats jest-docblock's
    // extraction regex altogether.
    expect(detectDirective("block", "/** @format  */")).toBeUndefined();
    // `@noformat` on the pragma's own line is part of its value, not a key.
    expect(detectDirective("block", "/** @format @noformat */")).toBe("@format");
  });

  it("detects JSDoc type casts the way prettier's isTypeCastComment does", () => {
    expect(detectDirective("block", "/** @type {string} */")).toBe("@type");
    expect(detectDirective("block", "/**@type{string}*/")).toBe("@type");
    expect(detectDirective("block", "/** @satisfies {Record<string, string>} */")).toBe("@satisfies");
    expect(detectDirective("block", "/**\n * @type {{\n *   width: number,\n * }}\n */")).toBe("@type");
    // The tag may sit anywhere in the docblock; the word boundary after it is
    // all prettier checks.
    expect(detectDirective("block", "/** see @type above */")).toBe("@type");
    expect(detectDirective("block", "/** @type-param T */")).toBe("@type");
    // `/*` comments are not docblocks, and other tags are not casts.
    expect(detectDirective("block", "/* @type {string} */")).toBeUndefined();
    expect(detectDirective("block", "/** @typedef {Foo} Bar */")).toBeUndefined();
    expect(detectDirective("block", "/** @typefoo Foo */")).toBeUndefined();
    expect(detectDirective("block", "/** @Type {string} */")).toBeUndefined();
    expect(detectDirective("line", "// @type {string}")).toBeUndefined();
  });

  it.each([
    ["// rome-ignore lint(correctness/noUnusedVariables): not used yet", "rome-ignore"],
    ["// rome-ignore format: hand aligned", "rome-ignore"],
    ["// ROME_IGNORE lint: legacy casing", "rome-ignore"],
    ["/* rome-ignore parse: why */", "rome-ignore"],
  ])("detects Rome suppressions: %s", (text, expected) => {
    expect(detectDirective(kindOf(text), text)).toBe(expected);
  });

  it("requires Rome's mandatory colon and known categories", () => {
    // Without the colon Rome reports MissingColon and the suppression is inert.
    expect(detectDirective("line", "// rome-ignore format explanation")).toBeUndefined();
    expect(detectDirective("line", "// rome-ignore banana: reason")).toBeUndefined();
  });

  it.each([
    ["/* stylelint-disable */", "stylelint-disable"],
    ["/*stylelint-disable*/", "stylelint-disable"],
    ["/* stylelint-disable selector-max-id, declaration-no-important */", "stylelint-disable"],
    ["/* stylelint-disable foo -- Reason for disabling the foo rule. */", "stylelint-disable"],
    ["/* stylelint-disable-line */", "stylelint-disable-line"],
    ["/* stylelint-disable-next-line declaration-no-important */", "stylelint-disable-next-line"],
    ["/* stylelint-enable selector-max-id */", "stylelint-enable"],
    ["/*\n  stylelint-disable foo,\n  bar\n*/", "stylelint-disable"],
    ["/*\tstylelint-disable\tfoo\t*/", "stylelint-disable"],
  ])("detects stylelint configuration comments: %s", (text, expected) => {
    expect(detectDirective("block", text)).toBe(expected);
  });

  it("detects stylelint commands in line comments, as postcss-scss and postcss-less feed them", () => {
    expect(detectDirective("line", "// stylelint-disable-next-line declaration-no-important")).toBe(
      "stylelint-disable-next-line",
    );
    expect(detectDirective("line", "//stylelint-disable-line")).toBe("stylelint-disable-line");
    expect(detectDirective("line", "// stylelint-enable")).toBe("stylelint-enable");
    // A SassDoc `///` comment puts a slash in front of the first token.
    expect(detectDirective("line", "/// stylelint-disable")).toBeUndefined();
  });

  it("requires stylelint's command to be the exact first token of the comment body", () => {
    // stylelint splits the trimmed comment text at the first whitespace and
    // compares that token (minus the `stylelint` marker) with its command
    // list verbatim: glued rule lists, suffixes, prose before the marker and
    // a different case all leave the comment ordinary.
    expect(detectDirective("block", "/* stylelint-disable,foo */")).toBeUndefined();
    expect(detectDirective("block", "/* stylelint-disable-lineee */")).toBeUndefined();
    expect(detectDirective("block", "/* stylelint-disable- */")).toBeUndefined();
    expect(detectDirective("block", "/* stylelint-disable-next */")).toBeUndefined();
    expect(detectDirective("block", "/* stylelint-enable-foo */")).toBeUndefined();
    expect(detectDirective("block", "/* note stylelint-disable */")).toBeUndefined();
    expect(detectDirective("block", "/* STYLELINT-DISABLE */")).toBeUndefined();
    expect(detectDirective("line", "// see stylelint-disable above")).toBeUndefined();
  });

  it("detects JSLint directives only when they hug the comment marker", () => {
    expect(detectDirective("block", "/*jslint devel, browser*/")).toBe("jslint");
    expect(detectDirective("line", "//jslint devel")).toBe("jslint");
    expect(detectDirective("block", "/*property a, b*/")).toBe("property");
    expect(detectDirective("block", "/* jslint devel */")).toBeUndefined();
    expect(detectDirective("block", "/*jslint*/")).toBeUndefined();
    expect(detectDirective("block", "/*JSLINT devel*/")).toBeUndefined();
    expect(detectDirective("block", "/*jslint-disable*/")).toBe("jslint-disable");
    expect(detectDirective("block", "/*jslint-enable*/")).toBe("jslint-enable");
    expect(detectDirective("line", "//jslint-ignore-line")).toBe("jslint-ignore-line");
    expect(detectDirective("line", "//jslint-quiet")).toBe("jslint-quiet");
    expect(detectDirective("line", "// jslint-quiet")).toBeUndefined();
  });

  it.each([
    ['// @deno-types="npm:@types/express"', "@deno-types"],
    ["// @deno-types=./mod.d.ts", "@deno-types"],
    ['// @ts-types="npm:@types/lodash"', "@ts-types"],
    ['// @TS-Types="case-insensitive"', "@ts-types"],
    ["// @ts-self-types='./mod.d.ts'", "@ts-self-types"],
  ])("detects Deno type directives: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("requires the Deno type directives' assignment shape", () => {
    expect(detectDirective("line", "// @deno-types")).toBeUndefined();
    // The newer names require a quoted specifier, unlike @deno-types.
    expect(detectDirective("line", "// @ts-types=bare")).toBeUndefined();
    expect(detectDirective("line", "// the @deno-types directive is neat")).toBeUndefined();
  });

  it("detects dprint pragmas the way dprint bounds them", () => {
    expect(detectDirective("line", "// dprint-ignore")).toBe("dprint-ignore");
    expect(detectDirective("line", "// dprint-ignore because it is hand-aligned")).toBe("dprint-ignore");
    expect(detectDirective("line", "// keep (dprint-ignore) as is")).toBe("dprint-ignore");
    expect(detectDirective("line", "// dprint-ignore-file")).toBe("dprint-ignore-file");
    // The TS plugin has no start/end pair, but the bounded substring check
    // still fires on the hyphenated form, exactly like dprint itself.
    expect(detectDirective("line", "// dprint-ignore-start")).toBe("dprint-ignore");
    // A JSDoc star defeats dprint's whitespace-only skip for the file form,
    // but the node-level substring search still finds it.
    expect(detectDirective("block", "/** dprint-ignore-file */")).toBe("dprint-ignore");
    expect(detectDirective("line", "// dprint-ignored")).toBeUndefined();
  });

  it("bounds dprint's node pragma by the byte in front of it and the character behind, at its first mention", () => {
    // Checked against dprint 0.65.0 with its TypeScript plugin 0.101.0: the
    // byte before the marker is no letter or digit when it ends a character
    // outside ASCII, and only the first place the marker stands counts.
    expect(detectDirective("line", "// \u00e9dprint-ignore")).toBe("dprint-ignore");
    expect(detectDirective("line", "// \u4e2ddprint-ignore")).toBe("dprint-ignore");
    expect(detectDirective("line", "// _dprint-ignore")).toBe("dprint-ignore");
    expect(detectDirective("line", "//dprint-ignore")).toBe("dprint-ignore");
    expect(detectDirective("block", "/* \u00e9deno-fmt-ignore */")).toBe("deno-fmt-ignore");
    expect(detectDirective("line", "// xdprint-ignore")).toBeUndefined();
    expect(detectDirective("line", "// 1dprint-ignore")).toBeUndefined();
    expect(detectDirective("line", "// dprint-ignore\u00e9")).toBeUndefined();
    expect(detectDirective("line", "// xdprint-ignore, then dprint-ignore")).toBeUndefined();
    expect(detectDirective("line", "// dprint-ignores nothing, dprint-ignore does")).toBeUndefined();
    // Each tool looks for its own marker.
    expect(detectDirective("line", "// xdprint-ignore deno-fmt-ignore")).toBe("deno-fmt-ignore");
    expect(directiveNames("line", "// dprint-ignore deno-fmt-ignore")).toEqual(["dprint-ignore", "deno-fmt-ignore"]);
    // The marker the comment opens with names it.
    expect(directiveNames("line", "// deno-fmt-ignore dprint-ignore")).toEqual(["deno-fmt-ignore", "dprint-ignore"]);
    expect(detectDirective("line", "// deno-fmt-ignore dprint-ignore")).toBe("deno-fmt-ignore");
  });

  it("detects the organize-imports opt-out only in its literal form", () => {
    expect(detectDirective("line", "// organize-imports-ignore")).toBe("organize-imports-ignore");
    expect(detectDirective("line", "// note // organize-imports-ignore")).toBe("organize-imports-ignore");
    // The plugin greps for the literal `// organize-imports-ignore`.
    expect(detectDirective("line", "//organize-imports-ignore")).toBeUndefined();
    expect(detectDirective("block", "/* organize-imports-ignore */")).toBeUndefined();
  });

  it("detects js-beautify directive comments in their exact shape", () => {
    expect(detectDirective("block", "/* beautify ignore:start */")).toBe("beautify");
    expect(detectDirective("block", "/* beautify preserve:end */")).toBe("beautify");
    expect(detectDirective("block", "/*beautify ignore:start*/")).toBeUndefined();
    expect(detectDirective("block", "/* beautify foo:bar */")).toBeUndefined();
  });

  it.each([
    ["/* @__KEY__ */", "@__KEY__"],
    ["/* @__MANGLE_PROP__ */", "@__MANGLE_PROP__"],
    ["//@__PURE__", "@__PURE__"],
    ["/* hello @__NOINLINE__ because reasons */", "@__NOINLINE__"],
  ])("detects terser annotations as substrings like terser: %s", (text, expected) => {
    expect(detectDirective(kindOf(text), text)).toBe(expected);
  });

  it("keeps lowercase or single-underscore lookalikes of terser annotations ordinary", () => {
    expect(detectDirective("line", "// @__pure__")).toBeUndefined();
    expect(detectDirective("line", "// @_PURE_")).toBeUndefined();
  });

  it.each([
    ["// type-coverage:ignore-line", "type-coverage:ignore-line"],
    ["// type-coverage:ignore-next-line", "type-coverage:ignore-next-line"],
    ["// ts-prune-ignore-next", "ts-prune-ignore-next"],
  ])("detects TS ecosystem ignores: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("detects Stryker directives with their exact spacing and mandatory mutator list", () => {
    expect(detectDirective("line", "// Stryker disable all")).toBe("stryker-disable");
    expect(detectDirective("line", "// Stryker disable next-line all: reason")).toBe("stryker-disable-next-line");
    expect(detectDirective("line", "// Stryker restore booleans, strings")).toBe("stryker-restore");
    expect(detectDirective("line", "//Stryker disable all")).toBe("stryker-disable");
    expect(detectDirective("block", "/* Stryker restore all */")).toBe("stryker-restore");
    // Two spaces, lowercase, or a missing mutator list defeat the
    // instrumenter's /^\s?Stryker .../ regex.
    expect(detectDirective("line", "//  Stryker disable all")).toBeUndefined();
    expect(detectDirective("line", "// stryker disable all")).toBeUndefined();
    expect(detectDirective("line", "// Stryker disable")).toBeUndefined();
  });

  it("detects typescript-strict-plugin pragmas the way its CLI and IDE plugin find them", () => {
    expect(detectDirective("line", "// @ts-strict-ignore")).toBe("@ts-strict-ignore");
    expect(detectDirective("line", "// @ts-strict")).toBe("@ts-strict");
    // The CLI splits lines on spaces, so the token matches anywhere.
    expect(detectDirective("line", "// legacy file @ts-strict-ignore")).toBe("@ts-strict-ignore");
    // The IDE plugin's TODO-comment scan is case-insensitive and only needs a
    // character other than a letter or digit after the tag — which finds
    // `@ts-strict` at the front of `@ts-strict-ignored`.
    expect(detectDirective("line", "// @ts-strict-ignore: legacy")).toBe("@ts-strict-ignore");
    expect(detectDirective("block", "/*\n * @TS-STRICT-IGNORE\n */")).toBe("@ts-strict-ignore");
    expect(detectDirective("line", "// @ts-strict-ignored")).toBe("@ts-strict");
    expect(detectDirective("line", "// @ts-strictly")).toBeUndefined();
    expect(detectDirective("line", "// see @ts-strict-ignore: later")).toBeUndefined();
  });

  it("detects Flow pragmas and suppressions", () => {
    expect(detectDirective("line", "// @flow")).toBe("@flow");
    expect(detectDirective("line", "// @flow strict")).toBe("@flow");
    expect(detectDirective("block", "/**\n * @flow strict-local\n */")).toBe("@flow");
    expect(detectDirective("line", "// @noflow")).toBe("@noflow");
    expect(detectDirective("line", "// @flowfoo")).toBeUndefined();
    // prettier's babel parser tests /@(?:no)?flow\b/ over the leading
    // comments, so an address or a hyphenated suffix keeps the pragma live.
    expect(detectDirective("line", "// by someone@flow.example :)")).toBe("@flow");
    expect(detectDirective("line", "// @flow-strict")).toBe("@flow");
    expect(detectDirective("line", "// $FlowFixMe[incompatible-call] reason")).toBe("$FlowFixMe");
    expect(detectDirective("line", "//$FlowExpectedError[prop-missing]")).toBe("$FlowExpectedError");
    expect(detectDirective("line", "// $FlowIssue")).toBe("$FlowIssue");
    expect(detectDirective("line", "// see $FlowFixMe above")).toBeUndefined();
    expect(detectDirective("line", "// flowlint sketchy-null:off")).toBe("flowlint");
    expect(detectDirective("line", "// flowlint-next-line untyped-import:error")).toBe("flowlint-next-line");
    expect(detectDirective("line", "// flowlint is picky")).toBeUndefined();
  });

  it("requires webpack-style magic comments in line comments to put the colon right after the key", () => {
    // webpack's gate regex is /webpack[A-Z][A-Za-z]+:/ — a space before the
    // colon (or a JSDoc star, which breaks the object-literal eval) keeps the
    // comment inert. Rspack reads such block comments, but no line comment.
    expect(detectDirective("line", '// webpackChunkName : "chunk"')).toBeUndefined();
    expect(detectDirective("line", '// * webpackChunkName: "chunk"')).toBeUndefined();
    expect(detectDirective("block", "/** turbopackIgnore: true */")).toBeUndefined();
  });

  it("detects the Bun pragma only as the literal line prefix", () => {
    expect(detectDirective("line", "// @bun")).toBe("@bun");
    expect(detectDirective("line", "// @bun @bytecode")).toBe("@bun");
    expect(detectDirective("line", "//@bun")).toBeUndefined();
    expect(detectDirective("block", "/* @bun */")).toBeUndefined();
  });

  it("detects fast-refresh pragmas", () => {
    expect(detectDirective("line", "// @refresh reset")).toBe("@refresh-reset");
    expect(detectDirective("block", "/* @refresh reset */")).toBe("@refresh-reset");
    // react-refresh greps the whole comment for the substring.
    expect(detectDirective("line", "// please @refresh reset here")).toBe("@refresh-reset");
    // solid-refresh requires its pragma to be the entire comment.
    expect(detectDirective("line", "// @refresh skip")).toBe("@refresh-skip");
    expect(detectDirective("line", "// @refresh reload")).toBe("@refresh-reload");
    expect(detectDirective("line", "// @refresh skip extra")).toBeUndefined();
  });

  it.each([
    ["// nx-ignore-next-line", "nx-ignore-next-line"],
    ["// million-ignore", "million-ignore"],
    ["// @million skip", "@million-skip"],
    ["// @million jsx-skip", "@million-jsx-skip"],
    ["// @unocss-include", "@unocss-include"],
    ["// @unocss-ignore", "@unocss-ignore"],
    ["// @unocss-skip-start", "@unocss-skip-start"],
    ["// @unocss-skip-end", "@unocss-skip-end"],
    ["// @next-codemod-error missing await", "@next-codemod-error"],
    ["// @next-codemod-ignore", "@next-codemod-ignore"],
  ])("detects framework tooling markers: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("detects embedded-language tag comments as whole comments", () => {
    expect(detectDirective("block", "/* GraphQL */")).toBe("GraphQL");
    // graphql-tag-pluck trims and lowercases, so line comments count too.
    expect(detectDirective("line", "// graphql")).toBe("GraphQL");
    expect(detectDirective("block", "/* GraphQL query */")).toBeUndefined();
    expect(detectDirective("block", "/* HTML */")).toBe("HTML");
    expect(detectDirective("block", "/* html */")).toBeUndefined();
    expect(detectDirective("line", "// HTML")).toBeUndefined();
  });

  it("detects NOSONAR as a case-insensitive comment prefix", () => {
    expect(detectDirective("line", "// NOSONAR")).toBe("NOSONAR");
    expect(detectDirective("line", "// nosonar because reasons")).toBe("NOSONAR");
    expect(detectDirective("block", "/** NOSONAR */")).toBe("NOSONAR");
    expect(detectDirective("line", "// fix NOSONAR")).toBeUndefined();
  });

  it("detects semgrep suppressions", () => {
    expect(detectDirective("line", "// nosemgrep")).toBe("nosemgrep");
    expect(detectDirective("line", "// nosemgrep: rule-id-1, rule-id-2")).toBe("nosemgrep");
    expect(detectDirective("line", "// nosem")).toBe("nosemgrep");
    expect(detectDirective("line", "// suppressed via nosemgrep")).toBe("nosemgrep");
    expect(detectDirective("line", "// nosemantic analysis")).toBeUndefined();
  });

  it("detects CodeQL and LGTM suppressions in single-line comments only", () => {
    expect(detectDirective("line", "// lgtm[js/sql-injection]")).toBe("lgtm");
    expect(detectDirective("line", "// LGTM [js/xss]")).toBe("lgtm");
    expect(detectDirective("line", "// lgtm")).toBe("lgtm");
    expect(detectDirective("line", "// fixed; lgtm")).toBe("lgtm");
    expect(detectDirective("line", "// looks good, lgtm!")).toBeUndefined();
    expect(detectDirective("block", "/* note\nlgtm[js/xss] */")).toBeUndefined();
    expect(detectDirective("line", "// codeql[js/redundant-operation]")).toBe("codeql");
    expect(detectDirective("line", "// codeql")).toBeUndefined();
  });

  it.each([
    ["// skipcq: JS-0002, JS-0003", "skipcq"],
    ["// legacy API skipcq", "skipcq"],
    ["// deepcode ignore Ssrf: test helper", "deepcode-ignore"],
    ["// file deepcode ignore HardcodedPassword: fixture", "deepcode-ignore"],
    ["// no-dd-sa", "no-dd-sa"],
    ["// no-dd-sa:javascript-code-style/one-liner", "no-dd-sa"],
    ["// datadog-disable ruleset/rule", "datadog-disable"],
    ["// test secret gitleaks:allow", "gitleaks:allow"],
    ["// trufflehog:ignore", "trufflehog:ignore"],
    ["// pragma: allowlist secret", "pragma-allowlist-secret"],
    ["// pragma: whitelist secret", "pragma-allowlist-secret"],
    ["// pragma: allowlist nextline secret", "pragma-allowlist-nextline-secret"],
    ["// pragma: allowlist-secret", "pragma-allowlist-secret"],
  ])("detects security scanner suppressions: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("keeps docblock stars in front of datadog markers inert, like the analyzer", () => {
    expect(detectDirective("block", "/* no-dd-sa */")).toBe("no-dd-sa");
    expect(detectDirective("block", "/** no-dd-sa */")).toBeUndefined();
  });

  it.each([
    ["// cspell:disable", "cspell:disable"],
    ["// cSpell:ignore façade naïve", "cspell:ignore"],
    ["// spell-checker: disable-next-line", "cspell:disable-next-line"],
    ["// spellchecker:enable", "cspell:enable"],
    ["// spell:words foo bar", "cspell:words"],
    ["// cspell::ignore x", "cspell:ignore"],
    ["// cspell:ignoreRegExp /x+/g", "cspell:ignoreregexp"],
    ["// cspell:dictionaries typescript", "cspell:dictionaries"],
    ["// LocalWords: teh alot", "LocalWords"],
  ])("detects cspell in-document directives: %s", (text, expected) => {
    expect(detectDirective("line", text)).toBe(expected);
  });

  it("keeps cspell-less prose ordinary", () => {
    expect(detectDirective("line", "// cspell: check this wording")).toBeUndefined();
    expect(detectDirective("line", "// misspelled words here")).toBeUndefined();
    expect(detectDirective("line", "// localwords: not the marker")).toBeUndefined();
  });

  it("detects codespell ignores only after a punctuation boundary", () => {
    expect(detectDirective("line", "// codespell:ignore")).toBe("codespell:ignore");
    expect(detectDirective("line", "// codespell:ignore alot,teh")).toBe("codespell:ignore");
    expect(detectDirective("line", "// x; codespell:ignore teh")).toBe("codespell:ignore");
    expect(detectDirective("line", "// codespell:ignore-next-line")).toBe("codespell:ignore-next-line");
    expect(detectDirective("line", "// prose codespell:ignore")).toBeUndefined();
  });

  it("detects JetBrains suppressions and injections", () => {
    expect(detectDirective("line", "// noinspection JSUnusedGlobalSymbols")).toBe("noinspection");
    expect(detectDirective("line", "//noinspection SpellCheckingInspection,JSUnresolvedReference")).toBe(
      "noinspection",
    );
    expect(detectDirective("block", "/* noinspection JSUnusedLocalSymbols */")).toBeUndefined();
    expect(detectDirective("line", "// noinspection")).toBeUndefined();
    expect(detectDirective("line", '// <editor-fold desc="Setup">')).toBe("editor-fold");
    expect(detectDirective("line", "// </editor-fold>")).toBe("editor-fold-end");
    expect(detectDirective("line", "// language=SQL")).toBe("language-injection");
    expect(detectDirective("line", "//language=RegExp prefix=a suffix=b")).toBe("language-injection");
    expect(detectDirective("line", "// the language= setting")).toBeUndefined();
  });

  it("detects ReSharper suppressions as line comments", () => {
    expect(detectDirective("line", "// ReSharper disable once InconsistentNaming")).toBe("resharper-disable");
    expect(detectDirective("line", "// ReSharper restore All")).toBe("resharper-restore");
    expect(detectDirective("block", "/* ReSharper disable Foo */")).toBeUndefined();
    expect(detectDirective("line", "// resharper disable Foo")).toBeUndefined();
  });

  it("returns undefined for ordinary comments", () => {
    expect(detectDirective("line", "// TODO: fix this")).toBeUndefined();
    expect(detectDirective("block", "/* explanation of the algorithm */")).toBeUndefined();
    expect(detectDirective("block", "/** documented API */")).toBeUndefined();
    expect(detectDirective("line", "//")).toBeUndefined();
  });

  it("does not report a directive mentioned mid-sentence", () => {
    expect(detectDirective("line", "// remove the @ts-ignore above")).toBeUndefined();
    expect(detectDirective("block", "/* docs mention eslint-disable here */")).toBeUndefined();
  });

  it("requires the magic-comment key form for turbopack, like webpack", () => {
    expect(detectDirective("block", "/* turbopack */")).toBeUndefined();
    expect(detectDirective("line", "// turbopack is fast")).toBeUndefined();
  });
});

describe("isLegalComment", () => {
  it.each([
    "/*! preserved banner */",
    "//! rust-style banner",
    "/* @license MIT */",
    "/**\n * @preserve\n */",
    "// @copyright 2026 someone",
    "// SPDX-License-Identifier: MIT",
    "/* SPDX-FileCopyrightText: 2026 someone <someone@example.com> */",
    "// spdx-license-identifier: Apache-2.0",
  ])("recognises %s", (text) => {
    expect(isLegalComment(text)).toBe(true);
  });

  it("does not treat prose mentioning SPDX as legal", () => {
    expect(isLegalComment("// add an SPDX-License-Identifier here later")).toBe(false);
  });

  it("returns false for ordinary comments", () => {
    expect(isLegalComment("// just a note")).toBe(false);
    expect(isLegalComment("/* block */")).toBe(false);
  });
});

describe("detectDirective tool-faithful boundaries", () => {
  it("matches @vite-ignore the way Vite's regex and Rolldown's comment kinds read it", () => {
    // Vite's importAnalysis searches the import call's source for
    // /\/\*\s*@vite-ignore\s*\*\//, so the block comment counts inside
    // another comment too.
    expect(detectDirective("block", "/* @vite-ignore */")).toBe("@vite-ignore");
    expect(detectDirective("block", "/*@vite-ignore*/")).toBe("@vite-ignore");
    expect(detectDirective("block", "/* see /* @vite-ignore */")).toBe("@vite-ignore");
    expect(detectDirective("line", "// see /* @vite-ignore */")).toBe("@vite-ignore");
    // Rolldown leaves the import unbundled for any comment that oxc's
    // `is_vite` accepts: `@vite` after ASCII whitespace, in line comments
    // too, whatever follows — verified against rolldown 1.2.
    expect(detectDirective("line", "// @vite-ignore")).toBe("@vite-ignore");
    expect(detectDirective("block", "/* @vite-ignore reason */")).toBe("@vite-ignore");
    expect(detectDirective("block", "/*\t@vite-ignore-more */")).toBe("@vite-ignore");
    // A JSDoc or legal opener, or other whitespace, defeats that reading.
    expect(detectDirective("block", "/** @vite-ignore */")).toBeUndefined();
    expect(detectDirective("block", "/*! @vite-ignore */")).toBeUndefined();
    expect(detectDirective("line", "//\u00A0@vite-ignore")).toBeUndefined();
    // Package names that open a comment stay prose.
    expect(detectDirective("line", "// @vitejs/plugin-react needs this")).toBeUndefined();
    expect(detectDirective("line", "// @vitest/coverage-v8 reads the pragmas")).toBeUndefined();
  });

  it("matches CodeQL and LGTM suppressions in single-line comments of either kind", () => {
    // The JavaScript AlertSuppression query reads every comment whose text
    // holds no line feed.
    expect(detectDirective("line", "// codeql[js/xss]")).toBe("codeql");
    expect(detectDirective("line", "// lgtm[js/xss]")).toBe("lgtm");
    expect(detectDirective("block", "/* codeql[js/xss] */")).toBe("codeql");
    expect(detectDirective("block", "/* lgtm[js/xss] */")).toBe("lgtm");
    expect(detectDirective("block", "/*lgtm*/")).toBe("lgtm");
    expect(detectDirective("block", "/* codeql[js/xss]\n */")).toBeUndefined();
    expect(detectDirective("block", "/** lgtm */")).toBeUndefined();
  });

  it("keeps stylelint commands ordinary behind a JSDoc star, which postcss keeps as content", () => {
    // postcss stores `* stylelint-disable` as the text of a `/**` block (or
    // of a star-prefixed line), so the first token is `*` and stylelint sees
    // no command — verified against stylelint 17.15. Plain leading
    // whitespace, newlines included, is trimmed away and stays harmless.
    expect(detectDirective("block", "/** stylelint-disable */")).toBeUndefined();
    expect(detectDirective("block", "/*\n * stylelint-disable\n */")).toBeUndefined();
    expect(detectDirective("block", "/*\n  stylelint-disable\n*/")).toBe("stylelint-disable");
  });

  it("mirrors stylelint's marker stripping: the first `stylelint` in the token is cut, wherever it sits", () => {
    // isConfigurationComment runs `token.replace('stylelint', '')` and
    // compares the remainder, so a token without the marker — or with it in
    // the middle or at the end — is a live command to stylelint too, while a
    // doubled marker is not.
    expect(detectDirective("block", "/* -disable */")).toBe("stylelint-disable");
    expect(detectDirective("block", "/* -disablestylelint */")).toBe("stylelint-disable");
    expect(detectDirective("block", "/* -disstylelintable */")).toBe("stylelint-disable");
    expect(detectDirective("line", "// -enable")).toBe("stylelint-enable");
    expect(detectDirective("block", "/* stylelintstylelint-disable */")).toBeUndefined();
  });

  it("keeps prettier/oxfmt suppressions ordinary when a JSDoc star precedes them", () => {
    // prettier and oxfmt compare the literal trimmed comment value, so the
    // second star of `/**` (or a stray `*`) defeats the suppression —
    // verified against prettier 3.8.
    expect(detectDirective("block", "/** prettier-ignore */")).toBeUndefined();
    expect(detectDirective("block", "/* * prettier-ignore */")).toBeUndefined();
    expect(detectDirective("block", "/** oxfmt-ignore */")).toBeUndefined();
    expect(detectDirective("block", "/* prettier-ignore */")).toBe("prettier-ignore");
    expect(detectDirective("block", "/* oxfmt-ignore */")).toBe("oxfmt-ignore");
  });
});

describe("detectDirective placement", () => {
  const midFile = { header: false, firstComment: false, fileStart: false };
  const header = { header: true, firstComment: false, fileStart: false };

  it("defaults to treating every position as active", () => {
    expect(detectDirective("line", "// @ts-nocheck")).toBe("@ts-nocheck");
    expect(detectDirective("block", "/** @format */")).toBe("@format");
    expect(detectDirective("line", "// @bun")).toBe("@bun");
  });

  it("suppresses header-only directives outside the header", () => {
    expect(detectDirective("line", "// @ts-nocheck", midFile)).toBeUndefined();
    expect(detectDirective("line", "// deno-lint-ignore-file", midFile)).toBeUndefined();
    expect(detectDirective("line", '/// <reference path="./a.d.ts" />', midFile)).toBeUndefined();
  });

  it("keeps scanning after a positionally dead candidate", () => {
    expect(detectDirective("line", "// deno-lint-ignore-file nosemgrep", midFile)).toBe("nosemgrep");
  });

  it("requires the first comment for prettier pragmas and byte zero for @bun", () => {
    expect(detectDirective("block", "/** @format */", header)).toBeUndefined();
    expect(detectDirective("line", "// @bun", header)).toBeUndefined();
    expect(detectDirective("block", "/** @format */", { ...header, firstComment: true })).toBe("@format");
    expect(detectDirective("line", "// @bun", { ...header, firstComment: true, fileStart: true })).toBe("@bun");
  });
});

describe("directiveNames", () => {
  const nowhere = { header: false, firstComment: false, fileStart: false };

  it("lists every directive the comment carries, the one detectDirective reports first", () => {
    const cspell = "// cspell:ignore flibbertigibbet -- falls through";

    expect(directiveNames("line", cspell)).toEqual(["cspell:ignore", "fallthrough"]);
    expect(directiveNames("line", "// @ts-expect-error -- nosemgrep")).toEqual(["@ts-expect-error", "nosemgrep"]);
    expect(directiveNames("line", "// note: @ts-strict-ignore and gitleaks:allow")).toEqual([
      "@ts-strict-ignore",
      "gitleaks:allow",
    ]);
    expect(directiveNames("line", "// note")).toEqual([]);
  });

  it("leaves out the directives the placement makes inert", () => {
    const cspell = "// cspell:ignore flibbertigibbet -- falls through";

    expect(directiveNames("line", cspell, { ...nowhere, fallthroughSlot: true })).toEqual([
      "cspell:ignore",
      "fallthrough",
    ]);
    expect(directiveNames("line", cspell, { ...nowhere, fallthroughSlot: false })).toEqual(["cspell:ignore"]);
    expect(directiveNames("line", "// @ts-nocheck nosemgrep", nowhere)).toEqual(["nosemgrep"]);
  });

  it("names a comment in an empty block or file only when nothing else does", () => {
    expect(directiveNames("line", "// nothing yet", { ...nowhere, emptyBlock: true })).toEqual(["empty-block"]);
    expect(directiveNames("line", "/// note", { ...nowhere, emptyFile: true })).toEqual(["empty-file"]);
    expect(directiveNames("line", "// nosemgrep", { ...nowhere, emptyBlock: true })).toEqual(["nosemgrep"]);
  });
});

describe("activePositionalDirectives", () => {
  const first = { header: true, firstComment: true, fileStart: true };

  it("lists every prettier pragma the docblock carries", () => {
    const docblock = "/**\n * @format\n * @prettier\n * @noformat\n */";

    expect(activePositionalDirectives("block", docblock, first)).toEqual(["@format", "@noformat", "@prettier"]);
    expect(activePositionalDirectives("block", docblock, { ...first, firstComment: false })).toEqual([]);
  });

  it("includes Deno's coverage file pragma, which only counts as the first comment", () => {
    const comment = "// deno-coverage-ignore-file";

    expect(activePositionalDirectives("line", comment, first)).toEqual(["deno-coverage-ignore-file"]);
    expect(activePositionalDirectives("line", comment, { ...first, firstComment: false })).toEqual([]);
  });
});

describe("bunMarkerOffset", () => {
  it("is the start of the text, or the start of the line after a shebang", () => {
    expect(bunMarkerOffset("// @bun\n")).toBe(0);
    expect(bunMarkerOffset("#!/usr/bin/env bun\n// @bun\n")).toBe(19);
    expect(bunMarkerOffset("#!/usr/bin/env bun\r\n// @bun\n")).toBe(20);
    expect(bunMarkerOffset("#!/usr/bin/env bun")).toBe(-1);
  });
});

// Each rule below was re-derived from the tool's current source (October
// 2026); the comments name the tool whose behaviour each case pins down.
describe("detectDirective against the current tool sources", () => {
  it("reads eslint- and oxlint- commands the way ESLint 10 and oxlint parse them", () => {
    // oxlint takes all four commands from `//` comments too.
    expect(detectDirective("line", "// eslint-disable")).toBe("eslint-disable");
    expect(detectDirective("line", "// oxlint-enable no-debugger")).toBe("oxlint-enable");
    expect(detectDirective("block", "/* eslint-disable -- reason */")).toBe("eslint-disable");
    expect(detectDirective("block", "/*\n  eslint-disable no-console\n*/")).toBe("eslint-disable");
    // A JSDoc star in front of the label, or a glued suffix, defeats both.
    expect(detectDirective("block", "/** eslint-disable */")).toBeUndefined();
    expect(detectDirective("block", "/*\n * oxlint-disable\n */")).toBeUndefined();
    expect(detectDirective("block", "/* eslint-disable-foo */")).toBeUndefined();
    expect(detectDirective("block", "/* eslint-disable:no-console */")).toBeUndefined();
    expect(detectDirective("line", "// eslint-enable-next-line")).toBeUndefined();
    expect(detectDirective("line", "// eslint-env node")).toBeUndefined();
    expect(detectDirective("block", "/* eslint-env node */")).toBe("eslint-env");
    expect(detectDirective("block", "/* eslint-environment */")).toBeUndefined();
    expect(detectDirective("block", "/** eslint no-console: 0 */")).toBeUndefined();
    expect(detectDirective("block", "/** global foo */")).toBeUndefined();
  });

  it("detects ESLint's configuration comments with nothing after the label, which it lists all the same", () => {
    expect(detectDirective("block", "/* eslint */")).toBe("eslint");
    expect(detectDirective("block", "/*eslint*/")).toBe("eslint");
    expect(detectDirective("block", "/* eslint -- nothing to configure yet */")).toBe("eslint");
    expect(detectDirective("block", "/* global */")).toBe("global");
    expect(detectDirective("block", "/* globals\n */")).toBe("globals");
    expect(detectDirective("block", "/* exported -- reason */")).toBe("exported");
    expect(detectDirective("block", "/* eslint-env */")).toBe("eslint-env");
    // The label still ends at whitespace or the end of the comment.
    expect(detectDirective("block", "/* globals: foo */")).toBeUndefined();
    expect(detectDirective("block", "/* eslintrc */")).toBeUndefined();
    expect(detectDirective("block", "/* exported_ */")).toBeUndefined();
    expect(detectDirective("line", "// eslint")).toBeUndefined();
    expect(detectDirective("line", "// global")).toBeUndefined();
  });

  it("lets U+0085 stand around the label as whitespace, as oxlint's Rust trimming does", () => {
    expect(detectDirective("block", "/* eslint-disable\u0085no-console */")).toBe("eslint-disable");
    expect(detectDirective("line", "//\u0085oxlint-disable-next-line")).toBe("oxlint-disable-next-line");
    expect(detectDirective("line", "// \u0085 eslint-disable-line")).toBe("eslint-disable-line");
    // Bun's linter reads ESLint's other labels the same way in its oxlint mode.
    expect(detectDirective("block", "/* global\u0085foo */")).toBe("global");
    expect(detectDirective("block", "/*\u0085eslint-env node */")).toBe("eslint-env");
    // U+FEFF, which `\s` and ESLint's trimming cover, counts too.
    expect(detectDirective("block", "/* ﻿eslint-disable */")).toBe("eslint-disable");
    expect(detectDirective("block", "/* eslint-disable\u0086 */")).toBeUndefined();
  });

  it("trims a whole line of U+0085 in front of the label, as oxlint trims the whole value", () => {
    // oxlint runs `trim_start` over the comment value before it looks for the
    // label, so the next-line character may fill the lines in front of it.
    expect(detectDirective("block", "/*\u0085\n eslint-disable no-debugger */")).toBe("eslint-disable");
    expect(detectDirective("block", "/*\n\u0085\n  oxlint-disable-next-line */")).toBe("oxlint-disable-next-line");
    expect(detectDirective("block", "/*\u0085\n * eslint-disable */")).toBeUndefined();
    expect(detectDirective("block", "/*\u0086\n eslint-disable */")).toBeUndefined();
  });

  it("reads oxfmt's suppressions trimmed of Rust's whitespace, U+0085 included", () => {
    // oxfmt's is_suppression_marker compares `body.trim()`, and honours
    // `prettier-ignore` as well — verified against oxfmt 0.75.
    expect(detectDirective("line", "// oxfmt-ignore\u0085")).toBe("oxfmt-ignore");
    expect(detectDirective("block", "/*\u0085prettier-ignore\u0085*/")).toBe("prettier-ignore");
    expect(detectDirective("block", "/*\n\u0085oxfmt-ignore\n*/")).toBe("oxfmt-ignore");
    expect(detectDirective("block", "/*\u0085* prettier-ignore */")).toBeUndefined();
    expect(detectDirective("line", "// oxfmt-ignore\u0085x")).toBeUndefined();
  });

  it("reads a no-default comment trimmed of U+0085, as oxlint's default-case and tsgolint do", () => {
    const slot = { header: false, firstComment: false, fileStart: false, noDefaultSlot: true };

    expect(detectDirective("line", "// no default\u0085", slot)).toBe("no-default");
    expect(detectDirective("block", "/*\u0085No Default */", slot)).toBe("no-default");
    expect(detectDirective("line", "// no\u0085default", slot)).toBeUndefined();
  });

  it("finds eslint-env inside any comment, as eslintrc mode's scan of the file text does", () => {
    expect(detectDirective("line", "// see /* eslint-env mocha */ for tests")).toBe("eslint-env");
    expect(detectDirective("line", "// /*eslint-env mocha*/")).toBe("eslint-env");
    expect(detectDirective("block", "/* a /* eslint-env mocha */")).toBe("eslint-env");
    expect(detectDirective("block", "/** /* eslint-env mocha */")).toBe("eslint-env");
    // The scan needs `/*`, optional whitespace and whitespace after the label.
    expect(detectDirective("line", "// eslint-env mocha")).toBeUndefined();
    expect(detectDirective("block", "/** eslint-env mocha */")).toBeUndefined();
    expect(detectDirective("block", "/*\n * eslint-env mocha\n */")).toBeUndefined();
    expect(detectDirective("line", "// /* eslint-envy */")).toBeUndefined();
  });

  it("detects the react-hooks suppressions React Compiler searches every comment for", () => {
    expect(detectDirective("block", "/** eslint-disable-next-line react-hooks/exhaustive-deps */")).toBe(
      "eslint-disable-next-line",
    );
    expect(detectDirective("line", "// TODO eslint-disable react-hooks/rules-of-hooks")).toBe("eslint-disable");
    expect(detectDirective("block", "/** eslint-disable react-hooks/exhaustive-deps, no-console */")).toBe(
      "eslint-disable",
    );
    // One literal space, then the rule: other text or a tab in between is no
    // suppression to the compiler.
    expect(detectDirective("block", "/** eslint-disable no-console, react-hooks/exhaustive-deps */")).toBeUndefined();
    expect(detectDirective("block", "/** eslint-disable-next-line\treact-hooks/rules-of-hooks */")).toBeUndefined();
    expect(detectDirective("line", "// we used eslint-disable for react-hooks/exhaustive-deps")).toBeUndefined();
    // An eslint-enable never ends the compiler's range.
    expect(detectDirective("block", "/* see eslint-enable react-hooks/exhaustive-deps */")).toBeUndefined();
    expect(detectDirective("block", "/** eslint-disable no-console */")).toBeUndefined();
    expect(detectDirective("line", "// TODO $FlowFixMe[react-rule-hook]")).toBe("$FlowFixMe");
    expect(detectDirective("line", "// see $FlowFixMeProps[react-rule-hook]")).toBe("$FlowFixMe");
    expect(detectDirective("block", "/** $FlowExpectedError[react-rule-unsafe-ref] */")).toBe("$FlowExpectedError");
    expect(detectDirective("line", "// TODO $FlowIssue[react-rule-hook]")).toBe("$FlowIssue");
  });

  it("lets any letter or digit follow $FlowFixMe, as oxc's port of React Compiler does", () => {
    // oxc-transform-react skips the word characters after `FlowFixMe` with
    // `char::is_alphanumeric`, which takes non-ASCII letters too — verified
    // against oxc-transform-react 0.156.
    expect(detectDirective("line", "// note: $FlowFixMeé[react-rule-hook]")).toBe("$FlowFixMe");
    expect(detectDirective("line", "// note: $FlowFixMe_x\u0663[react-rule-hook]")).toBe("$FlowFixMe");
    expect(detectDirective("line", "// note: $FlowFixMe-x[react-rule-hook]")).toBeUndefined();
  });

  it("detects ESLint's fallthrough and default-case comments", () => {
    expect(detectDirective("line", "// falls through")).toBe("fallthrough");
    expect(detectDirective("block", "/* fall through */")).toBe("fallthrough");
    expect(detectDirective("line", "// FALLTHROUGH: same handler")).toBe("fallthrough");
    expect(detectDirective("line", "// intentional fallsthrough")).toBe("fallthrough");
    expect(detectDirective("line", "// intentional fall-through")).toBeUndefined();
    expect(detectDirective("block", "/*\n * falls\n * through\n */")).toBeUndefined();
    expect(detectDirective("line", "// no default")).toBe("no-default");
    expect(detectDirective("block", "/* No Default */")).toBe("no-default");
    expect(detectDirective("line", "// no default case")).toBeUndefined();
    expect(detectDirective("block", "/** no default */")).toBeUndefined();
    // A tool's own directive that mentions the words keeps its name.
    expect(detectDirective("line", "// biome-ignore lint/suspicious/noFallthroughSwitchClause: fallthrough")).toBe(
      "biome-ignore",
    );
  });

  it("matches the legacy TSLint and JSCS shapes", () => {
    expect(detectDirective("block", "/* tslint:disable */")).toBe("tslint:disable");
    expect(detectDirective("line", "// tslint:enable-line")).toBe("tslint:enable-line");
    expect(detectDirective("line", "// tslint:disablefoo")).toBeUndefined();
    expect(detectDirective("line", "// tslint:foo")).toBeUndefined();
    expect(detectDirective("block", "/** tslint:disable */")).toBeUndefined();
    expect(detectDirective("line", "// jscs : enable")).toBe("jscs:enable");
    expect(detectDirective("block", "/** jscs:disable */")).toBeUndefined();
    expect(detectDirective("line", "//global foo")).toBe("global");
  });

  it("reads Biome suppressions from every line of a comment", () => {
    expect(detectDirective("block", "/* legacy code:\n * biome-ignore lint/style/noVar: kept\n */")).toBe(
      "biome-ignore",
    );
    expect(detectDirective("line", "// biome-ignore-start lint: generated")).toBe("biome-ignore-start");
    expect(detectDirective("line", "// biome-ignore-end lint: generated")).toBe("biome-ignore-end");
    expect(detectDirective("line", "// biome-ignore-all lint: generated")).toBe("biome-ignore-all");
    expect(
      detectDirective("line", "// biome-ignore-all lint: generated", {
        header: false,
        firstComment: false,
        fileStart: false,
      }),
    ).toBeUndefined();
    expect(detectDirective("line", "// mention of biome-ignore")).toBeUndefined();
  });

  describe("with Biome's keyword in another spelling", () => {
    // Biome takes the keyword in any case, and with `_` for its `-`, and then
    // looks the name of the suppression's kind up in the whole comment.
    // Checked against the formatter and the linter of Biome 2.6.9 and 2.6.11,
    // over 10,800 and 10,480 comments: each reads a suppression from every
    // comment named here, and from no comment left unnamed.
    it.each([
      ["// BIOME-IGNORE format: as biome-ignore does", "biome-ignore"],
      ["// Biome_Ignore lint: see biome-ignore", "biome-ignore"],
      ["/* see biome-ignore\n * bIoMe_iGnOrE format: aligned\n */", "biome-ignore"],
      ["// BIOME-IGNORE-ALL format: biome-ignore-all", "biome-ignore-all"],
      ["// biome_ignore-all lint: generated, see biome-ignore-all", "biome-ignore-all"],
      ["// BIOME-IGNORE-START lint: biome-ignore-start", "biome-ignore-start"],
      ["// biome_ignore-END lint: biome-ignore-end", "biome-ignore-end"],
      // The suffixes come off in order, each in capitals and then in small
      // letters, and the last one names the kind.
      ["// BIOME-IGNORE-ALL-all-START-end lint: biome-ignore-end", "biome-ignore-end"],
      ["// BIOME_IGNORE-all-START lint: biome-ignore-start", "biome-ignore-start"],
      // A suffix in another case is the start of the categories, which Biome
      // reports as it reports any it cannot parse.
      ["// BIOME-IGNORE-All lint: biome-ignore", "biome-ignore"],
    ])("names %j for the kind Biome reads", (comment, name) => {
      expect(detectDirective(comment.startsWith("//") ? "line" : "block", comment)).toBe(name);
    });

    it.each([
      // The comment has to spell the kind's own name out.
      "// BIOME-IGNORE format: aligned",
      "// biome_ignore format: aligned",
      "// BIOME-IGNORE format: aligned, BIOME-IGNORE",
      "// BIOME-IGNORE-ALL format: see biome-ignore",
      "// BIOME-IGNORE-START lint: biome-ignore-all",
      // The keyword has to open a line.
      "// see BIOME-IGNORE format: biome-ignore",
      "// biome ignore format: biome-ignore",
      "/* note BIOME-IGNORE format: aligned\n * see biome-ignore */",
    ])("leaves %j an ordinary comment", (comment) => {
      expect(detectDirective(comment.startsWith("//") ? "line" : "block", comment)).toBeUndefined();
    });

    it("names the range a line opens where it takes more than one suffix off", () => {
      // Behind the file's first token a file-wide suppression is misplaced,
      // and the start of a range is not.
      const behindCode = { header: false, firstComment: false, fileStart: false };

      expect(detectDirective("line", "// biome-ignore-all-start lint: biome-ignore-start", behindCode)).toBe(
        "biome-ignore-start",
      );
      expect(detectDirective("line", "// biome-ignore-all-start lint: generated", behindCode)).toBeUndefined();
      expect(detectDirective("line", "// BIOME-IGNORE-ALL lint: biome-ignore-all", behindCode)).toBeUndefined();
    });
  });

  describe("behind the parentheses that open the file, where Biome's formatter reads a file-wide suppression", () => {
    const pastParens = { header: false, firstComment: true, fileStart: false, pastOpeningParens: true };

    it.each([
      "// biome-ignore-all format: generated",
      "/* biome-ignore-all format: generated */",
      "/**\n * biome-ignore-all format: generated\n */",
      "/* note\n biome-ignore-all format: generated */",
      "// biome-ignore-all lint format: generated",
      "// biome-ignore-all format lint/suspicious/noDebugger: generated",
      "// biome-ignore-all lint(a b) format(c): generated",
      "// biome-ignore-all format(a:b): generated",
      "// biome-ignore-allformat:generated",
      "// biome-ignore-all\tlint\tformat : generated",
      // In another spelling, where the comment names the kind as well.
      "// BIOME_IGNORE-ALL format: as biome-ignore-all does",
    ])("names %j, which names the format category", (comment) => {
      expect(detectDirective(comment.startsWith("//") ? "line" : "block", comment, pastParens)).toBe(
        "biome-ignore-all",
      );
    });

    it.each([
      // The linter rejects a file-wide suppression there, and reads the tree as written.
      "// biome-ignore-all lint: generated",
      "// biome-ignore-all lint/suspicious/noDebugger: generated",
      // No suppression to Biome: no colon, no reason, no category of that name.
      "// biome-ignore-all format",
      "// biome-ignore-all format:",
      "// biome-ignore-all format: \u0085",
      "// biome-ignore-all formats: generated",
      "// biome-ignore-all: format",
      // A value needs a category in front of it, and a closing parenthesis.
      "// biome-ignore-all (a) format: generated",
      "// biome-ignore-all format(a: generated",
      // No release takes a whitespace character outside ASCII for a separator.
      "// biome-ignore-all lint\u00a0format: generated",
      "// biome-ignore-all format\u0085: generated",
      // The last suffix names the kind: the start of a range, which the formatter does not read.
      "// biome-ignore-all-start format: generated",
      "// BIOME-IGNORE-ALL format: generated",
    ])("leaves %j an ordinary comment", (comment) => {
      expect(detectDirective("line", comment, pastParens)).toBeUndefined();
    });

    it("names a suppression of one node wherever it stands", () => {
      expect(detectDirective("line", "// biome-ignore format: aligned", pastParens)).toBe("biome-ignore");
    });
  });

  it("accepts Rome's category paths", () => {
    expect(detectDirective("line", "// rome-ignore lint/suspicious/noDebugger: reason")).toBe("rome-ignore");
    expect(detectDirective("line", "// rome-ignore lint/correctness format: reason")).toBe("rome-ignore");
    expect(detectDirective("line", "// rome-ignore organizeImports: hand-ordered")).toBe("rome-ignore");
    expect(detectDirective("line", "// rome-ignore parse/noSuperWithoutExtends: why")).toBe("rome-ignore");
  });

  it("matches Deno's lint and coverage comments by their first token", () => {
    // deno_lint reads `deno-lint-ignore` from block comments too (JSX
    // children), the file form only from line comments.
    expect(detectDirective("block", "/* deno-lint-ignore react-no-danger */")).toBe("deno-lint-ignore");
    expect(detectDirective("block", "/** deno-lint-ignore no-explicit-any */")).toBeUndefined();
    expect(detectDirective("line", "// deno-lint-ignore-foo")).toBeUndefined();
    expect(detectDirective("line", "// deno-lint-ignore-file no-explicit-any")).toBe("deno-lint-ignore-file");
    expect(detectDirective("block", "/* deno-lint-ignore-file */")).toBeUndefined();
    // Every coverage directive is a line comment.
    expect(detectDirective("line", "// deno-coverage-ignore-start")).toBe("deno-coverage-ignore-start");
    expect(detectDirective("line", "// deno-coverage-ignore-stop -- reason")).toBe("deno-coverage-ignore-stop");
    expect(detectDirective("line", "// deno-coverage-ignore-file")).toBe("deno-coverage-ignore-file");
    expect(detectDirective("block", "/* deno-coverage-ignore */")).toBeUndefined();
    expect(detectDirective("line", "// deno-coverage-ignorefoo")).toBeUndefined();
  });

  it("reads deno fmt's comments with dprint's bounded substring and file-start checks", () => {
    expect(detectDirective("line", "// TODO deno-fmt-ignore")).toBe("deno-fmt-ignore");
    expect(detectDirective("block", "/** deno-fmt-ignore */")).toBe("deno-fmt-ignore");
    expect(detectDirective("line", "// deno-fmt-ignored")).toBeUndefined();
    expect(detectDirective("line", "//deno-fmt-ignore-file")).toBe("deno-fmt-ignore-file");
    // Only spaces may precede the file pragma in a line comment, and a star
    // defeats it in a block one; the node pragma inside still counts.
    expect(detectDirective("line", "//\tdeno-fmt-ignore-file")).toBe("deno-fmt-ignore");
    expect(detectDirective("line", "//\tdprint-ignore-file")).toBe("dprint-ignore");
    expect(detectDirective("block", "/*\n  dprint-ignore-file\n*/")).toBe("dprint-ignore-file");
    expect(detectDirective("block", "/*\n * dprint-ignore-file\n */")).toBe("dprint-ignore");
  });

  it("keeps a JSDoc star in front of Deno's type directives inert", () => {
    expect(detectDirective("block", '/* @deno-types="./x.d.ts" */')).toBe("@deno-types");
    expect(detectDirective("block", '/** @deno-types="./x.d.ts" */')).toBeUndefined();
    // deno_graph accepts either quote on either side.
    expect(detectDirective("line", "// @ts-types=\"./x.d.ts'")).toBe("@ts-types");
  });

  it("detects the import-sorting opt-outs", () => {
    expect(detectDirective("line", "// sort-imports-ignore")).toBe("sort-imports-ignore");
    expect(detectDirective("block", "/*\n  sort-imports-ignore\n*/")).toBe("sort-imports-ignore");
    expect(detectDirective("line", "// sort-imports-ignored")).toBe("sort-imports-ignore");
    expect(detectDirective("block", "/** sort-imports-ignore */")).toBeUndefined();
    expect(detectDirective("line", "// please sort-imports-ignore")).toBeUndefined();
    expect(detectDirective("line", "// legacy // tslint:disable:ordered-imports")).toBe("organize-imports-ignore");
  });

  it("accepts any single whitespace character in the comment ending a js-beautify range", () => {
    expect(detectDirective("block", "/*\tbeautify\tignore:end\t*/")).toBe("beautify");
    expect(detectDirective("block", "/*\nbeautify ignore:end\n*/")).toBe("beautify");
    expect(detectDirective("block", "/*\tbeautify\tignore:start\t*/")).toBeUndefined();
  });

  it("finds ast-v8-to-istanbul's ignore ranges after any text", () => {
    expect(detectDirective("line", "// TODO: v8 ignore start")).toBe("v8-ignore-start");
    expect(detectDirective("block", "/* see c8 ignore stop */")).toBe("c8-ignore-stop");
    expect(detectDirective("line", "// legacy istanbul ignore start -- whole block")).toBe("istanbul-ignore-start");
    expect(detectDirective("line", "// legacy node:coverage ignore stop")).toBe("node:coverage-ignore-stop");
    expect(detectDirective("line", "// prose v8 ignore startup")).toBeUndefined();
  });

  it("finds the hints with a count that ast-v8-to-istanbul 1.1 reads after any text", () => {
    expect(detectDirective("line", "// see v8 ignore next 2")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* legacy: istanbul ignore next 3 -- why */")).toBe("istanbul-ignore-next");
    expect(detectDirective("line", "// TODO node:coverage ignore next 1")).toBe("node:coverage-ignore");
    expect(detectDirective("block", "/* a\n * b c8 ignore\tnext  10 */")).toBe("c8-ignore-next");
    // Nothing has to stand in front of the tool's name, and a lone CR ends no line.
    expect(detectDirective("line", "// env8 ignore next 2")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* see v8 ignore\rnext 2 */")).toBe("v8-ignore-next");
    // Without a count, or with one a word character follows, the words are prose.
    expect(detectDirective("line", "// see v8 ignore next")).toBeUndefined();
    expect(detectDirective("line", "// see v8 ignore next 2x")).toBeUndefined();
    expect(detectDirective("line", "// we ignore next 3 legacy calls")).toBeUndefined();
    // So are they across lines.
    expect(detectDirective("block", "/* see v8 ignore next\n2 */")).toBeUndefined();
    expect(detectDirective("block", "/* see v8 ignore\r\nnext 2 */")).toBeUndefined();
  });

  it("names node:coverage ranges apart from Node's counted next-line pragma", () => {
    expect(detectDirective("block", "/* node:coverage ignore start */")).toBe("node:coverage-ignore-start");
    expect(detectDirective("line", "// node:coverage ignore stop")).toBe("node:coverage-ignore-stop");
    expect(detectDirective("block", "/* node:coverage ignore next 3 */")).toBe("node:coverage-ignore");
    expect(detectDirective("block", "/* node:coverage enable */")).toBe("node:coverage-enable");
    // Node, c8 and monocart want `ignore next` after the tool, and
    // ast-v8-to-istanbul a mode it knows, so no tool reads this one.
    expect(detectDirective("block", "/* node:coverage ignore startx */")).toBeUndefined();
  });

  it("names a comment after the directive that opens it, before any marker it mentions later", () => {
    expect(detectDirective("line", "// $FlowFixMe[incompatible-call] see the @ts-strict-ignore note")).toBe(
      "$FlowFixMe",
    );
    expect(detectDirective("block", "/* c8 ignore next 2 -- not a dprint-ignore case */")).toBe("c8-ignore-next");
    expect(detectDirective("line", "// pragma: allowlist nextline secret (gitleaks:allow too)")).toBe(
      "pragma-allowlist-nextline-secret",
    );
    expect(detectDirective("line", "// lgtm[js/unused-local-variable] -- @jsx h")).toBe("lgtm");
    // Without a directive at the start, the first marker found later names it.
    expect(detectDirective("line", "// TODO: nosemgrep until the rule is fixed")).toBe("nosemgrep");
    // Among markers found later, the table order decides.
    expect(detectDirective("line", "// note: @ts-strict-ignore and gitleaks:allow")).toBe("@ts-strict-ignore");
  });

  it("detects ESLint's switch-clause comments only in front of the tokens their rules read them before", () => {
    const unknownToken = { header: false, firstComment: false, fileStart: false };
    const at = (nextToken: string) => ({ ...unknownToken, nextToken });

    expect(detectDirective("line", "// falls through", at("case"))).toBe("fallthrough");
    expect(detectDirective("line", "// falls through", at("default"))).toBe("fallthrough");
    expect(detectDirective("line", "// falls through", at("}"))).toBe("fallthrough");
    expect(detectDirective("line", "// falls through", at("foo"))).toBeUndefined();
    expect(detectDirective("line", "// falls through", at(""))).toBeUndefined();
    expect(detectDirective("line", "// falls through", unknownToken)).toBe("fallthrough");
    expect(detectDirective("line", "// no default", at("}"))).toBe("no-default");
    expect(detectDirective("line", "// no default", at("case"))).toBeUndefined();
  });

  it("keeps a directive's own name when it mentions a marker matched anywhere in the text", () => {
    // The rules that match anywhere come after every anchored rule, so the
    // anchored directive keeps its name (and next-line directives their
    // shield).
    expect(
      detectDirective(
        "line",
        "// biome-ignore lint/correctness/useExhaustiveDependencies: eslint-disable react-hooks/exhaustive-deps is not enough",
      ),
    ).toBe("biome-ignore");
    expect(detectDirective("line", "// nosemgrep: react-dangerously-set-inner-html -- @jsx h below")).toBe("nosemgrep");
    expect(detectDirective("line", "// $FlowFixMe[incompatible-type] istanbul ignore start")).toBe("$FlowFixMe");
    expect(detectDirective("line", "// skipcq: JS-0002 -- c8 ignore stop")).toBe("skipcq");
    expect(detectDirective("line", "// nosemgrep: rule -- $FlowFixMe[react-rule-hook]")).toBe("nosemgrep");
  });

  it("lets a Stryker mutator list open with blanks or a comma", () => {
    expect(detectDirective("line", "// Stryker disable  all")).toBe("stryker-disable");
    expect(detectDirective("line", "// Stryker disable next-line ,StringLiteral")).toBe("stryker-disable-next-line");
  });

  it("reads magic comments the way webpack and Turbopack do", () => {
    expect(detectDirective("line", '// * webpackChunkName: "x"')).toBeUndefined();
    expect(detectDirective("block", "/* webpackIgnore : true */")).toBe("turbopack-magic-comment");
    expect(detectDirective("line", "// turbopackOptional : true")).toBe("turbopack-magic-comment");
    expect(detectDirective("block", '/* webpackExports : ["a"] */')).toBe("turbopack-magic-comment");
    expect(detectDirective("line", '// webpackChunkName : "x"')).toBeUndefined();
  });

  it("compares Million's and solid-refresh's annotations with the whole trimmed comment value", () => {
    expect(detectDirective("block", "/** @million skip */")).toBeUndefined();
    expect(detectDirective("block", "/* @refresh jsx-skip */")).toBe("@refresh-jsx-skip");
    expect(detectDirective("block", "/** @refresh skip */")).toBeUndefined();
    expect(detectDirective("block", "/** GraphQL */")).toBeUndefined();
  });

  it("detects UnoCSS's language-server include marker", () => {
    expect(detectDirective("line", "// @unocss-ide-include")).toBe("@unocss-ide-include");
  });

  it("matches sourceMappingURL in any case with blanks around the =, like deno_graph", () => {
    expect(detectDirective("line", "//# SOURCEMAPPINGURL = x.map")).toBe("sourceMappingURL");
    expect(detectDirective("line", "//@ sourceURL =eval.js")).toBe("sourceURL");
  });

  it("finds Vitest module tags after any // or * of the comment", () => {
    const tag = ["@module", "tag"].join("-");
    expect(detectDirective("line", `/// ${tag} slow`)).toBe("@module-tag");
    expect(detectDirective("line", `// a * ${tag} slow`)).toBe("@module-tag");
    expect(detectDirective("block", `/**\n * ${tag} db\n */`)).toBe("@module-tag");
    expect(detectDirective("line", `// ${tag} /`)).toBeUndefined();
  });

  it("drops only one leading star before NOSONAR, like SonarJS", () => {
    expect(detectDirective("line", "//*NOSONAR")).toBe("NOSONAR");
    expect(detectDirective("block", "/*\n * NOSONAR\n */")).toBeUndefined();
    expect(detectDirective("block", "/***NOSONAR*/")).toBeUndefined();
  });

  it("lets any whitespace separate codespell's tag from the punctuation before it", () => {
    expect(detectDirective("line", "// x;   codespell:ignore teh")).toBe("codespell:ignore");
    expect(detectDirective("line", "// codespell:ignore-next-line-later")).toBe("codespell:ignore-next-line");
    expect(detectDirective("line", "// codespell:ignores")).toBeUndefined();
    expect(detectDirective("line", "// codespell:ignore-foo")).toBeUndefined();
  });

  it("detects JetBrains file-level suppressions", () => {
    expect(detectDirective("line", "//file:noinspection SpellCheckingInspection")).toBe("noinspection");
    expect(detectDirective("line", "// file:noinspection SpellCheckingInspection")).toBeUndefined();
  });

  it("detects the folding regions VS Code and IntelliJ recognise", () => {
    expect(detectDirective("line", "// region Setup")).toBe("#region");
    expect(detectDirective("line", "//endregion")).toBe("#endregion");
    expect(detectDirective("line", "///#region")).toBe("#region");
    expect(detectDirective("block", "/* #region helpers */")).toBe("#region");
    expect(detectDirective("line", "// regional settings")).toBeUndefined();
    expect(detectDirective("line", "// the region below")).toBeUndefined();
  });
});

// Markers found in the comments of large real-world codebases (VS Code,
// TypeScript, Next.js, Vue, MUI) that the removal used to delete although a
// tool reads them.
describe("detectDirective for markers real codebases rely on", () => {
  const jestPragma = ["@jest", "environment"].join("-");
  const vitestPragma = ["@vitest", "environment"].join("-");
  const midFile = { header: false, firstComment: false, fileStart: false };
  const first = { header: true, firstComment: true, fileStart: true };

  it("detects tsc's stripInternal marker as the bare substring tsc checks", () => {
    expect(detectDirective("block", "/** @internal */")).toBe("@internal");
    expect(detectDirective("block", "/**\n * Exported for tests.\n * @internal\n */")).toBe("@internal");
    expect(detectDirective("line", "// @internal")).toBe("@internal");
    expect(detectDirective("block", "/** @internal - required to exclude zod types from the build */")).toBe(
      "@internal",
    );
    // hasInternalAnnotation is `comment.includes("@internal")`, nothing more.
    expect(detectDirective("block", "/* see @internalApi */")).toBe("@internal");
    expect(detectDirective("line", "// internal helper")).toBeUndefined();
  });

  it("detects ast-grep suppressions wherever a release reads the marker", () => {
    expect(detectDirective("line", "// ast-grep-ignore")).toBe("ast-grep-ignore");
    expect(detectDirective("line", "// ast-grep-ignore: no-typeof-window-require-tsx")).toBe("ast-grep-ignore");
    expect(detectDirective("line", "//ast-grep-ignore: a, b")).toBe("ast-grep-ignore");
    expect(detectDirective("block", "/* ast-grep-ignore: rule-id */")).toBe("ast-grep-ignore");
    expect(detectDirective("block", "/** ast-grep-ignore */")).toBe("ast-grep-ignore");
    expect(detectDirective("line", "// 1. ast-grep-ignore")).toBe("ast-grep-ignore");
    // 0.45.3 and later read these as prose; up to 0.45.2 any comment holding
    // the marker suppresses.
    expect(detectDirective("line", "// note: ast-grep-ignore is prose here")).toBe("ast-grep-ignore");
    expect(detectDirective("line", "// é ast-grep-ignore")).toBe("ast-grep-ignore");
    // The comparison is case-sensitive.
    expect(detectDirective("line", "// AST-GREP-IGNORE")).toBeUndefined();
  });

  it("names a comment opening with another directive after it, while it still carries the suppression", () => {
    const text = "// eslint-disable-next-line no-eval -- ast-grep-ignore";

    expect(detectDirective("line", text)).toBe("eslint-disable-next-line");
    expect(detectDirective("block", "/* ast-grep-ignore\n @ts-ignore */")).toBe("@ts-ignore");
    expect(carriesAstGrepSuppression(text)).toBe(true);
    expect(carriesAstGrepSuppression("// ast-grep is a linter")).toBe(false);
  });

  it("reads Jest's docblock pragmas with any value, in the file's first comment only", () => {
    const scoped = `/**\n * ${jestPragma} @edge-runtime/jest-environment\n */`;
    const path = `/** ${jestPragma} ./test/environment.js */`;
    const options = `/**\n * ${jestPragma}-options {"url": "https://example.com"}\n */`;

    expect(detectDirective("block", scoped, first)).toBe(jestPragma);
    expect(detectDirective("block", path, first)).toBe(jestPragma);
    expect(detectDirective("block", options, first)).toBe(`${jestPragma}-options`);
    // Jest reads no other comment, and Vitest's `[\w-]+` value misses these.
    expect(detectDirective("block", scoped, midFile)).toBeUndefined();
    expect(detectDirective("block", path, midFile)).toBeUndefined();
    expect(detectDirective("line", `// ${jestPragma} @edge-runtime/jest-environment`, first)).toBeUndefined();
    // Vitest's own reading is unaffected: a plain value counts anywhere.
    expect(detectDirective("block", `/** ${jestPragma} jsdom */`, midFile)).toBe(jestPragma);
    expect(detectDirective("block", `/** ${vitestPragma} jsdom */`, midFile)).toBe(vitestPragma);
    // Jest knows no @vitest- keys.
    expect(detectDirective("block", `/** ${vitestPragma} @scope/env */`, first)).toBeUndefined();
  });

  it("lets the switch slots decide ESLint's switch comments, over the coarse next token", () => {
    expect(detectDirective("line", "// falls through", { ...midFile, fallthroughSlot: true })).toBe("fallthrough");
    expect(detectDirective("line", "// falls through", { ...midFile, fallthroughSlot: false, nextToken: "}" })).toBe(
      undefined,
    );
    expect(detectDirective("line", "// no default", { ...midFile, noDefaultSlot: true })).toBe("no-default");
    expect(detectDirective("line", "// no default", { ...midFile, noDefaultSlot: false, nextToken: "}" })).toBe(
      undefined,
    );
    // A slot for the other comment says nothing about this one.
    expect(detectDirective("line", "// falls through", { ...midFile, noDefaultSlot: true, nextToken: "}" })).toBe(
      "fallthrough",
    );
  });

  it("names a comment inside an empty block for the empty-block rules that count it as content", () => {
    const inEmptyBlock = { ...midFile, emptyBlock: true };

    expect(detectDirective("line", "// ignore", inEmptyBlock)).toBe("empty-block");
    expect(detectDirective("block", "/* empty */", inEmptyBlock)).toBe("empty-block");
    // A directive keeps its own name there, and a dead one gives way.
    expect(detectDirective("line", "// eslint-disable-line no-empty", inEmptyBlock)).toBe("eslint-disable-line");
    expect(detectDirective("line", "// note: nosemgrep", inEmptyBlock)).toBe("nosemgrep");
    expect(detectDirective("line", "// @ts-nocheck", inEmptyBlock)).toBe("empty-block");
    // Elsewhere, or with the placement unknown, it is an ordinary comment.
    expect(detectDirective("line", "// ignore", { ...midFile, emptyBlock: false })).toBeUndefined();
    expect(detectDirective("line", "// ignore", midFile)).toBeUndefined();
    expect(detectDirective("line", "// ignore")).toBeUndefined();
  });

  it("names a `///` comment of a file without code for the no-empty-file rules", () => {
    const inEmptyFile = { ...midFile, emptyFile: true };

    expect(detectDirective("line", "/// note", inEmptyFile)).toBe("empty-file");
    expect(detectDirective("line", "//// four slashes", inEmptyFile)).toBe("empty-file");
    // A triple-slash directive past the file's header still counts to them.
    expect(detectDirective("line", '/// <reference types="node" />', inEmptyFile)).toBe("empty-file");
    expect(detectDirective("line", "/// @ts-ignore", inEmptyFile)).toBe("@ts-ignore");
    // Only a line comment whose value opens with `/` counts.
    expect(detectDirective("line", "// note", inEmptyFile)).toBeUndefined();
    expect(detectDirective("line", "// /note", inEmptyFile)).toBeUndefined();
    expect(detectDirective("block", "/*/ note */", inEmptyFile)).toBeUndefined();
    expect(detectDirective("line", "/// note", midFile)).toBeUndefined();
    expect(detectDirective("line", "/// note", { ...midFile, emptyBlock: true, emptyFile: true })).toBe("empty-block");
  });
});

describe("activePositionalDirectives for the docblock and first-line markers", () => {
  const jestPragma = ["@jest", "environment"].join("-");
  const vitestPragma = ["@vitest", "environment"].join("-");
  const first = { header: true, firstComment: true, fileStart: true };

  it("includes Jest's docblock pragmas, which only count in the first comment", () => {
    const docblock = `/** ${jestPragma} @edge-runtime/jest-environment */`;

    expect(activePositionalDirectives("block", docblock, first)).toEqual([jestPragma]);
    expect(activePositionalDirectives("block", docblock, { ...first, firstComment: false })).toEqual([]);
    // Vitest reads its pragma anywhere, so it never depends on the position.
    expect(activePositionalDirectives("line", `// ${vitestPragma} jsdom`, first)).toEqual([]);
  });

  it("marks an ast-grep suppression in the file-wide position as file-wide", () => {
    expect(activePositionalDirectives("line", "// ast-grep-ignore", { ...first, fileWide: true })).toEqual([
      "ast-grep-ignore:file",
    ]);
    expect(activePositionalDirectives("line", "// ast-grep-ignore", { ...first, fileWide: false })).toEqual([]);
    expect(activePositionalDirectives("line", "// ast-grep-ignore", first)).toEqual([]);
  });
});

describe("isLegalComment beyond the bundler conventions", () => {
  it.each([
    "/*---------------------------------------------------------------------------------------------\n *  Copyright (c) Microsoft Corporation. All rights reserved.\n *  Licensed under the MIT License. See License.txt in the project root for license information.\n *--------------------------------------------------------------------------------------------*/",
    "/*\n * Copyright 2011 Mozilla Foundation and contributors\n * Licensed under the New BSD license. See LICENSE or:\n * http://opensource.org/licenses/BSD-3-Clause\n */",
    "// Copyright Joyent, Inc. and other Node contributors.",
    "// Copyright (C) 2008 Microsoft Corporation",
    "/* © 2024 Example Corp */",
    '// Licensed under the Apache License, Version 2.0 (the "License");',
    "/* Permission is hereby granted, free of charge, to any person obtaining a copy */",
    "// All rights reserved.",
    "/* Redistribution and use in source and binary forms, with or without modification, are permitted */",
    "/* This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. */",
    "/* This program is free software: see the GNU General Public License for more details. */",
  ])("recognises the conventional notice %s", (text) => {
    expect(isLegalComment(text)).toBe(true);
  });

  it("keeps the comments terser keeps: `!` after any stars, and @lic… tags", () => {
    expect(isLegalComment("/**! banner */")).toBe(true);
    expect(isLegalComment("//*! banner")).toBe(true);
    expect(isLegalComment("/* @licence MIT */")).toBe(true);
    expect(isLegalComment("/* @preserveDefaults */")).toBe(true);
    expect(isLegalComment("/// ! not a banner")).toBe(false);
  });

  it("does not treat prose mentioning copyright or licenses as legal", () => {
    expect(isLegalComment("// update the copyright year on release")).toBe(false);
    expect(isLegalComment("// Copyright headers are checked by the hygiene task")).toBe(false);
    expect(isLegalComment("// the license field must be set")).toBe(false);
    expect(isLegalComment("// (c) is the third option")).toBe(false);
  });
});

// Re-derived from Vitest 5.1 and the coverage tools it runs or that read the
// same hints — ast-v8-to-istanbul 1.0.7, @vitest/istanbul-lib-instrument
// 2.1.0, swc-plugin-coverage-instrument, c8 (v8-to-istanbul 9.3), Node's test
// runner and monocart-coverage-reports 3.2 — and checked against the real
// tools (November 2026).
describe("detectDirective for Vitest and the coverage tools", () => {
  const jestPragma = ["@jest", "environment"].join("-");
  const vitestPragma = ["@vitest", "environment"].join("-");
  const midFile = { header: false, firstComment: false, fileStart: false };

  it("follows Vitest's environment pragma onto a later line of a block comment", () => {
    // Vitest's `\s+` runs over line breaks, but not past a JSDoc star.
    expect(detectDirective("block", `/* ${vitestPragma}\n   jsdom */`, midFile)).toBe(vitestPragma);
    expect(detectDirective("block", `/* ${jestPragma}\n   node */`, midFile)).toBe(jestPragma);
    expect(detectDirective("block", `/*\n * ${vitestPragma}\n * jsdom\n */`, midFile)).toBeUndefined();
    // `[\w-]+` up to a word boundary: the value needs a word character.
    expect(detectDirective("line", `// ${vitestPragma} --`, midFile)).toBeUndefined();
    expect(detectDirective("line", `// ${vitestPragma} -x`, midFile)).toBe(vitestPragma);
  });

  it("reads Vitest's environment options from whatever the whitespace after the tag reaches", () => {
    const options = `${vitestPragma}-options`;

    expect(detectDirective("block", `/* ${options}\n  {"url": "https://x.test/"} */`, midFile)).toBe(options);
    // Vitest parses `* {"url": …}` as JSON here and fails the run.
    expect(detectDirective("block", `/**\n * ${options}\n * {"url": "https://x.test/"}\n */`, midFile)).toBe(options);
    // Only the first match is read, so a bare one hides any later options.
    expect(detectDirective("block", `/* ${options} */`, midFile)).toBe(options);
    expect(detectDirective("block", `/* ${options}*/`, midFile)).toBeUndefined();
  });

  it("detects the import.meta.vitest mention that makes Vitest run an includeSource file", () => {
    const inSource = ["import", "meta", "vitest"].join(".");

    expect(detectDirective("line", `// tests for this module run through ${inSource}`)).toBe(inSource);
    expect(detectDirective("block", `/** @see ${inSource}.each */`)).toBe(inSource);
    // Vitest's check is a case-sensitive `includes`.
    expect(detectDirective("line", "// Import.Meta.Vitest")).toBeUndefined();
    expect(detectDirective("line", "// import.meta.vite")).toBeUndefined();
  });

  it("reads next-node hints the way ast-v8-to-istanbul cuts the comment", () => {
    // `/**` or `/*` goes, then a `//`; line breaks may stand between the words.
    expect(detectDirective("block", "/** v8 ignore next */")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/** istanbul ignore if */")).toBe("istanbul-ignore-if");
    expect(detectDirective("block", "/*// v8 ignore next */")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* v8\n   ignore next */")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* istanbul\n   ignore else */")).toBe("istanbul-ignore-else");
    expect(detectDirective("block", "/* node:coverage ignore if */")).toBe("node:coverage-ignore-if");
    expect(detectDirective("line", "// node:coverage ignore file")).toBe("node:coverage-ignore-file");
    // A JSDoc star in front, a third star, a glued mode or an unknown one
    // leave the hint unread, by every tool.
    expect(detectDirective("block", "/*\n * v8 ignore next\n */")).toBeUndefined();
    expect(detectDirective("block", "/*** v8 ignore next */")).toBeUndefined();
    expect(detectDirective("line", "// istanbul ignore nextLine")).toBeUndefined();
    expect(detectDirective("line", "// v8 ignore foo")).toBeUndefined();
    expect(detectDirective("line", "// c8 ignore")).toBeUndefined();
  });

  it("lets U+0085 stand around istanbul's words, as the swc port's Rust whitespace does", () => {
    expect(detectDirective("block", "/*\u0085istanbul ignore next */")).toBe("istanbul-ignore-next");
    expect(detectDirective("line", "// istanbul\u0085ignore\u0085else")).toBe("istanbul-ignore-else");
    // No Rust tool reads the v8 spelling.
    expect(detectDirective("block", "/* v8\u0085ignore next */")).toBeUndefined();
  });

  it("reads hints the way monocart-coverage-reports takes the mode as a prefix", () => {
    expect(detectDirective("line", "// v8 ignore nextLine")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* v8 ignorenext */")).toBe("v8-ignore-next");
    expect(detectDirective("line", "// c8 ignore stopwatch")).toBe("c8-ignore-stop");
    expect(detectDirective("line", "// node:coverage disabled")).toBe("node:coverage-disable");
    expect(detectDirective("line", "// node:coverageignore next")).toBe("node:coverage-ignore");
    // It wants one space between the tool and `ignore`.
    expect(detectDirective("line", "// v8  ignore nextLine")).toBeUndefined();
  });

  it("finds the block comments c8 and Node search every line for, inside other comments too", () => {
    expect(detectDirective("line", "// see /* c8 ignore next */")).toBe("c8-ignore-next");
    expect(detectDirective("line", "// /* v8 ignore next 2 */")).toBe("v8-ignore-next");
    expect(detectDirective("block", "/* see /* node:coverage disable */")).toBe("node:coverage-disable");
    expect(detectDirective("line", "// see /* node:coverage ignore next */")).toBe("node:coverage-ignore");
    // c8 spells the spaces out.
    expect(detectDirective("line", "// see /* c8  ignore next */")).toBeUndefined();
  });

  it("finds range hints on lines split at line feeds alone, and Vitest's istanbul ones without a boundary", () => {
    expect(detectDirective("line", "// prose istanbul ignore startup")).toBe("istanbul-ignore-start");
    expect(detectDirective("block", "/* note: istanbul ignore stopwatch */")).toBe("istanbul-ignore-stop");
    expect(detectDirective("block", "/* note: v8 ignore\u2028start */")).toBe("v8-ignore-start");
    expect(detectDirective("block", "/* note: c8 ignore\rstop */")).toBe("c8-ignore-stop");
    expect(detectDirective("block", "/* note: v8 ignore\r\nstart */")).toBeUndefined();
    expect(detectDirective("block", "/* note: v8 ignore\nstart */")).toBeUndefined();
  });
});

// Re-derived from Rspack 2.3.1 (its magic_comment.rs), webpack 5.112.2 and
// Turbopack's parse_directives, and checked against the real Rspack 1.0.0,
// 1.7.12, 2.0.8, 2.1.0 and 2.3.1, webpack 5.112.2 and Next.js 16.4.4's
// Turbopack (November 2026). The sources of Rspack 2.3.3, webpack 5.113.0
// and Next.js 16.4.6 read the comments the same way.
describe("detectDirective for the bundlers' magic comments", () => {
  it("reads the rspack prefix, quoted keys and keys after prose or a JSDoc star, as Rspack 2.1 does", () => {
    expect(detectDirective("block", "/* rspackIgnore: true */")).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* note: rspackChunkName: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", "/* 'rspackChunkName' : \"x\" */")).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/**\n * rspackChunkName: "x"\n */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* $rspackChunkName: "x" */')).toBe("rspack-magic-comment");
  });

  it("wants no word character, by Rust's Unicode \\w, in front of an rspack or a quoted key", () => {
    expect(detectDirective("block", '/* xrspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* _rspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* \u00e9rspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* \u0301rspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* \u0660rspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* \u200drspackChunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* x"rspackChunkName": "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* "rspackChunkName\': "x" */')).toBeUndefined();
  });

  it("reads webpack keys wherever Rspack 1.x or 2.0 finds them", () => {
    // 1.x: glued to other words, behind prose or a JSDoc star, with any
    // whitespace before the colon; 2.0: quoted.
    expect(detectDirective("block", '/* xwebpackChunkName: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* see webpackChunkName: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/** webpackChunkName: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* webpackChunkName\n: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* webpackChunkName\u0085: "x" */')).toBe("rspack-magic-comment");
    expect(detectDirective("block", '/* "webpackChunkName": "x" */')).toBe("rspack-magic-comment");
    // A comment webpack reads keeps webpack's name.
    expect(detectDirective("block", '/* webpackChunkName: "x" */')).toBe("webpack-magic-comment");
  });

  it("leaves line comments and keys without a capital after the prefix to the others", () => {
    expect(detectDirective("line", '// rspackChunkName: "x"')).toBeUndefined();
    expect(detectDirective("line", '// see webpackChunkName: "x"')).toBeUndefined();
    expect(detectDirective("block", '/* rspackchunkName: "x" */')).toBeUndefined();
    expect(detectDirective("block", '/* webpackChunk1Name: "x" */')).toBeUndefined();
    expect(detectDirective("block", "/* rspack: fast */")).toBeUndefined();
  });

  it("trims Turbopack's comments of Rust's whitespace and splits them at the first colon", () => {
    expect(detectDirective("block", "/*\u0085turbopackIgnore: true */")).toBe("turbopack-magic-comment");
    expect(detectDirective("line", "// turbopackOptional\u0085: true")).toBe("turbopack-magic-comment");
    expect(detectDirective("block", "/* turbopackIgnore\n: true */")).toBe("turbopack-magic-comment");
    expect(detectDirective("block", "/* turbopackIgnore x: true */")).toBeUndefined();
    expect(detectDirective("block", "/* note: turbopackIgnore: true */")).toBeUndefined();
  });
});
