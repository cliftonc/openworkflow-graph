// Build-time step: extract every example's graph with the real extractor and
// pre-highlight its source. The browser only ever loads the JSON this writes,
// plus the browser-safe `openworkflow-graph/render` and `/live` entry points.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extract } from "openworkflow-graph";
import { codeToHtml } from "shiki";

const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXAMPLES = [
  "fulfil-order",
  "agent-pr-review",
  "agent-site-review",
  "deploy-pipeline",
  "nightly-sync",
  "opaque-gaps",
];

const out = [];
for (const id of EXAMPLES) {
  const file = path.join(SITE, "examples", `${id}.ts`);
  const source = readFileSync(file, "utf8");
  const started = performance.now();
  const document = extract({
    files: [file],
    root: path.join(SITE, "examples"),
  });
  const ms = performance.now() - started;
  const errors = document.diagnostics.filter((d) => d.level === "error");
  if (errors.length > 0) {
    throw new Error(`${id}: ${errors.map((d) => d.message).join("; ")}`);
  }
  const html = await codeToHtml(source, {
    lang: "typescript",
    theme: "github-light",
  });
  out.push({
    id,
    file: `${id}.ts`,
    source,
    html,
    document,
    ms: Math.round(ms),
  });
  console.log(
    `${id}: ${document.workflows.length} workflow(s), ${document.workflows
      .map((w) => w.stats.nodes)
      .join("+")} nodes, ${Math.round(ms)}ms`,
  );
}

mkdirSync(path.join(SITE, "src", "generated"), { recursive: true });
writeFileSync(
  path.join(SITE, "src", "generated", "examples.json"),
  `${JSON.stringify(out)}\n`,
);
