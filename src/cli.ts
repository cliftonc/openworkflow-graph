#!/usr/bin/env node
import { extract, opaqueCount } from "./extract.js";
import { toDot } from "./render/dot.js";
import { toMermaid } from "./render/mermaid.js";
import type { Diagnostic, GraphDocument } from "./schema.js";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const USAGE = `Usage: openworkflow-graph extract <files...> [options]

Extract flow graphs from OpenWorkflow workflow definitions.

Options:
  --format <json|dot|mermaid>  Output format (default: json)
  --out <file>                 Write to a file instead of stdout
  --tsconfig <path>            tsconfig.json for compiler options and module resolution
  --root <dir>                 Make paths in the output relative to this (default: cwd)
  --workflow <name>            Only include this workflow (repeatable)
  --collapse                   Render helper subgraphs as single nodes
  --max-opaque <n>             Fail if more than n opaque nodes are found
  -h, --help                   Show this help

Exit codes: 0 success, 1 extraction errors or --max-opaque exceeded, 2 usage error.
`;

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

export function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        format: { type: "string", default: "json" },
        out: { type: "string" },
        tsconfig: { type: "string" },
        root: { type: "string" },
        workflow: { type: "string", multiple: true },
        collapse: { type: "boolean", default: false },
        "max-opaque": { type: "string" },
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
  if (command !== "extract" || files.length === 0) {
    console.error(USAGE);
    return 2;
  }
  const format = values.format as Format;
  if (!FORMATS.includes(format)) {
    console.error(`unknown format: ${values.format}\n\n${USAGE}`);
    return 2;
  }
  let maxOpaque: number | undefined;
  if (values["max-opaque"] !== undefined) {
    maxOpaque = Number(values["max-opaque"]);
    if (!Number.isInteger(maxOpaque) || maxOpaque < 0) {
      console.error(`--max-opaque must be a non-negative integer\n\n${USAGE}`);
      return 2;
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
  const summary = `${String(document.workflows.length)} workflow(s), ${String(opaque)} opaque node(s)`;
  if (maxOpaque !== undefined && opaque > maxOpaque) {
    console.error(
      `error: ${summary}, more than --max-opaque ${String(maxOpaque)}`,
    );
    for (const workflow of document.workflows) {
      for (const node of workflow.graph.nodes) {
        if (node.type === "opaque") {
          console.error(
            `  ${node.span.file}:${String(node.span.line)}:${String(node.span.column)}: ${node.reason ?? "opaque"}`,
          );
        }
      }
    }
    return 1;
  }
  console.error(summary);
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
