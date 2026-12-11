import { extract } from "../src/extract.js";
import type { GraphDocument, WorkflowGraph } from "../src/schema.js";
import { instance } from "@viz-js/viz";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIXTURES_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
);

export const FIXTURES = [
  "sequence",
  "branch",
  "ternary",
  "short-circuit",
  "loops",
  "parallel",
  "try-catch",
  "early-exit",
  "helpers",
  "child-workflow",
  "tagged-host",
  "template-names",
  "opaque",
  "declared-helpers",
  "bound-names",
  "host-tags",
  "host-pattern",
  "example",
] as const;

export type Fixture = (typeof FIXTURES)[number];

let all: GraphDocument | undefined;

/** Extract every fixture in one ts-morph project (fast), then cache it. */
export function extractAll(): GraphDocument {
  all ??= extract({
    files: FIXTURES.map((name) => path.join(FIXTURES_DIR, `${name}.ts`)),
    root: FIXTURES_DIR,
  });
  return all;
}

/** The document for a single fixture file. */
export function fixture(name: Fixture): GraphDocument {
  const document = extractAll();
  const file = `${name}.ts`;
  return {
    ...document,
    workflows: document.workflows.filter((w) => w.file === file),
    diagnostics: document.diagnostics.filter((d) => d.span?.file === file),
  };
}

export function workflow(name: Fixture, index = 0): WorkflowGraph {
  const found = fixture(name).workflows[index];
  if (!found) {
    throw new Error(`no workflow ${String(index)} in ${name}`);
  }
  return found;
}

let viz: Awaited<ReturnType<typeof instance>> | undefined;

/** Lay out DOT with Graphviz compiled to WebAssembly; throws on bad input. */
export async function layoutDot(dot: string): Promise<void> {
  viz ??= await instance();
  viz.renderString(dot, { format: "svg" });
}

/** The system `dot` binary, if Graphviz is installed. */
export const DOT_BINARY: string | undefined = (() => {
  try {
    return (
      execFileSync("which", ["dot"], { encoding: "utf8" }).trim() || undefined
    );
  } catch {
    return undefined;
  }
})();

export function runDotBinary(dot: string): void {
  if (!DOT_BINARY) {
    throw new Error("dot is not installed");
  }
  execFileSync(DOT_BINARY, ["-Tsvg"], {
    input: dot,
    stdio: ["pipe", "ignore", "pipe"],
  });
}

let mermaidParse: ((text: string) => Promise<unknown>) | undefined;

/**
 * Parse Mermaid with the official `mermaid` package. Mermaid sanitizes
 * labels with DOMPurify, which needs a DOM, so a jsdom window is installed
 * as a global before mermaid is first imported.
 */
export async function parseMermaid(text: string): Promise<unknown> {
  if (!mermaidParse) {
    const { JSDOM } = await import("jsdom");
    const { window } = new JSDOM("<!doctype html><html><body></body></html>");
    Object.assign(globalThis, { window, document: window.document });
    const { default: mermaid } = await import("mermaid");
    mermaidParse = (t) => mermaid.parse(t);
  }
  return mermaidParse(text);
}
