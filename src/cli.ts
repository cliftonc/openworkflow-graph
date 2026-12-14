#!/usr/bin/env node
import { diffToMarkdown, diffWorkflows, type GraphDiff } from "./diff.js";
import { extract, opaqueCount, opaqueNameCount } from "./extract.js";
import { toDot } from "./render/dot.js";
import { toMermaid } from "./render/mermaid.js";
import type { Diagnostic, GraphDocument, GraphNode } from "./schema.js";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const USAGE = `Usage: openworkflow-graph extract <files...> [options]
       openworkflow-graph diff <before.json> <after.json> [options]

Extract flow graphs from OpenWorkflow workflow definitions, or compare two
extracted documents and say whether the change is safe for parked runs.

Options:
  --format <json|dot|mermaid>  Output format (default: json)
  --out <file>                 Write to a file instead of stdout
  --tsconfig <path>            tsconfig.json for compiler options and module resolution
  --root <dir>                 Make paths in the output relative to this (default: cwd)
  --workflow <name>            Only include this workflow (repeatable)
  --collapse                   Render helper subgraphs as single nodes
  --max-opaque <n>             Fail if more than n opaque nodes are found
  --max-opaque-names <n>       Fail if more than n steps have an opaque name
  -h, --help                   Show this help

Diff options:
  --format <text|json|markdown>  Output format (default: text)
  --park-kind <kind>           A step kind at which runs park (repeatable;
                               default: sleep, waitForSignal)
  --workflow <name>            Only compare this workflow (repeatable)

Exit codes: 0 success, 1 extraction errors, a --max-opaque* limit exceeded or
a diff that fails, 2 usage error.
`;

const DIFF_FORMATS = ["text", "json", "markdown"] as const;
type DiffFormat = (typeof DIFF_FORMATS)[number];

function readDocument(file: string): GraphDocument {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as GraphDocument;
  if (!Array.isArray(parsed.workflows)) {
    throw new Error(`${file}: not an openworkflow-graph document`);
  }
  return parsed;
}

/** `diff <before.json> <after.json>`: pair workflows by name and compare each. */
function diffMain(
  files: string[],
  values: {
    format?: string;
    "park-kind"?: string[];
    workflow?: string[];
    out?: string;
  },
): number {
  const [beforeFile, afterFile] = files;
  if (files.length !== 2 || !beforeFile || !afterFile) {
    console.error(USAGE);
    return 2;
  }
  const format = values.format ?? "text";
  if (!DIFF_FORMATS.includes(format as DiffFormat)) {
    console.error(`unknown diff format: ${format}\n\n${USAGE}`);
    return 2;
  }
  let before: GraphDocument;
  let after: GraphDocument;
  try {
    before = readDocument(beforeFile);
    after = readDocument(afterFile);
  } catch (error) {
    console.error(`error: ${(error as Error).message}`);
    return 1;
  }
  const only = values.workflow ? new Set(values.workflow) : undefined;
  const wanted = (name: string | null) =>
    !only || (name !== null && only.has(name));
  const parkKinds = values["park-kind"];
  const results: GraphDiff[] = [];
  const reports: string[] = [];
  for (const next of after.workflows.filter((w) => wanted(w.name))) {
    const previous = before.workflows.find((w) => w.name === next.name);
    if (!previous) {
      reports.push(`${next.name ?? "(unnamed)"}: new workflow`);
      continue;
    }
    const diff = diffWorkflows(previous, next, parkKinds ? { parkKinds } : {});
    results.push(diff);
    if (format === "markdown") {
      reports.push(diffToMarkdown(diff, previous, next));
    } else if (format === "text") {
      reports.push(
        [
          `${diff.workflow ?? "(unnamed)"}: ${diff.verdict}`,
          ...diff.changes.map((c) => `  ${c.severity}: ${c.message}`),
        ].join("\n"),
      );
    }
  }
  for (const gone of before.workflows.filter(
    (w) => wanted(w.name) && !after.workflows.some((n) => n.name === w.name),
  )) {
    reports.push(`${gone.name ?? "(unnamed)"}: workflow removed`);
  }
  const output =
    format === "json"
      ? `${JSON.stringify(results, null, 2)}\n`
      : `${reports.join("\n")}\n`;
  if (values.out) {
    writeFileSync(values.out, output);
  } else {
    process.stdout.write(output);
  }
  return results.some((r) => r.verdict === "fail") ? 1 : 0;
}

const FORMATS = ["json", "dot", "mermaid"] as const;
type Format = (typeof FORMATS)[number];

function describe(d: Diagnostic): string {
  const where = d.span
    ? `${d.span.file}:${String(d.span.line)}:${String(d.span.column)}: `
    : "";
  return `${where}${d.level}: ${d.message}`;
}

function render(document: GraphDocument, format: Format, collapse: boolean) {
  switch (format) {
    case "json":
      return `${JSON.stringify(document, null, 2)}\n`;
    case "dot":
      return toDot(document, { collapse });
    case "mermaid":
      return toMermaid(document, { collapse });
  }
}

function located(node: GraphNode, what: string): string {
  return `  ${node.span.file}:${String(node.span.line)}:${String(node.span.column)}: ${what}`;
}

export function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: "string" },
        out: { type: "string" },
        tsconfig: { type: "string" },
        root: { type: "string" },
        workflow: { type: "string", multiple: true },
        collapse: { type: "boolean", default: false },
        "max-opaque": { type: "string" },
        "max-opaque-names": { type: "string" },
        "park-kind": { type: "string", multiple: true },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const [command, ...files] = positionals;
  if (command === "diff") {
    return diffMain(files, values);
  }
  if (command !== "extract" || files.length === 0) {
    console.error(USAGE);
    return 2;
  }
  const format = (values.format ?? "json") as Format;
  if (!FORMATS.includes(format)) {
    console.error(`unknown format: ${values.format}\n\n${USAGE}`);
    return 2;
  }
  const limits: Partial<Record<"max-opaque" | "max-opaque-names", number>> = {};
  for (const option of ["max-opaque", "max-opaque-names"] as const) {
    const value = values[option];
    if (value !== undefined) {
      const limit = Number(value);
      if (!Number.isInteger(limit) || limit < 0 || value.trim() === "") {
        console.error(`--${option} must be a non-negative integer\n\n${USAGE}`);
        return 2;
      }
      limits[option] = limit;
    }
  }

  const document = extract({
    files,
    ...(values.tsconfig === undefined ? {} : { tsconfig: values.tsconfig }),
    ...(values.root === undefined ? {} : { root: values.root }),
  });
  if (values.workflow) {
    const names = new Set(values.workflow);
    document.workflows = document.workflows.filter(
      (w) => w.name !== null && names.has(w.name),
    );
  }

  let failed = false;
  for (const diagnostic of document.diagnostics) {
    console.error(describe(diagnostic));
    failed ||= diagnostic.level === "error";
  }
  if (document.workflows.length === 0) {
    console.error("error: no workflows found");
    failed = true;
  }

  const output = render(document, format, values.collapse);
  if (values.out) {
    writeFileSync(values.out, output);
  } else {
    process.stdout.write(output);
  }

  const opaque = opaqueCount(document);
  const opaqueNames = opaqueNameCount(document);
  const summary = `${String(document.workflows.length)} workflow(s), ${String(opaque)} opaque node(s), ${String(opaqueNames)} opaque name(s)`;
  const nodes = document.workflows.flatMap((w) => w.graph.nodes);
  let exceeded = false;
  const maxOpaque = limits["max-opaque"];
  if (maxOpaque !== undefined && opaque > maxOpaque) {
    exceeded = true;
    console.error(
      `error: ${summary}, more than --max-opaque ${String(maxOpaque)}`,
    );
    for (const node of nodes) {
      if (node.type === "opaque") {
        console.error(located(node, node.reason ?? "opaque"));
      }
    }
  }
  const maxNames = limits["max-opaque-names"];
  if (maxNames !== undefined && opaqueNames > maxNames) {
    exceeded = true;
    console.error(
      `error: ${summary}, more than --max-opaque-names ${String(maxNames)}`,
    );
    for (const node of nodes) {
      if (node.type === "step" && node.name?.type === "opaque") {
        console.error(
          located(node, `${node.kind ?? "step"} step named ${node.name.text}`),
        );
      }
    }
  }
  if (exceeded) {
    return 1;
  }
  console.error(summary);
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
