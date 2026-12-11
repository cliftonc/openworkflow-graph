import { overlayFromSteps } from "../src/match.js";
import { collapseSubgraphs } from "../src/render/common.js";
import { toDot } from "../src/render/dot.js";
import { toMermaid } from "../src/render/mermaid.js";
import type { Graph } from "../src/schema.js";
import { layoutDot, parseMermaid, workflow } from "./support.js";
import { beforeAll, describe, expect, it } from "vitest";

const span = { file: "x.ts", line: 1, column: 1, endLine: 1, endColumn: 2 };

/** Labels with every character that is special in DOT or Mermaid. */
const nasty: Graph = {
  nodes: [
    { id: "n1", type: "start", label: 'a "quoted" \\ name', span },
    {
      id: "n2",
      type: "step",
      kind: "run",
      label: "x|y <b>#1</b> `code` & end; [ok] {x}",
      name: { type: "literal", text: "x", patterns: ["x"] },
      span,
    },
    { id: "n3", type: "end", label: "end", span },
  ],
  edges: [
    { from: "n1", to: "n2", kind: "branch", label: 'a > b && c === "|" #x' },
    { from: "n2", to: "n3", kind: "error", label: "line\nbreak \\n" },
  ],
  subgraphs: [],
};

// loading mermaid and jsdom takes a few seconds
beforeAll(async () => {
  await parseMermaid("flowchart TD\n  a --> b");
  await layoutDot("digraph { a -> b }");
}, 60_000);

describe("escaping", () => {
  it("produces DOT that Graphviz lays out", async () => {
    const dot = toDot(nasty);
    expect(dot).toContain(String.raw`label="a \"quoted\" \\ name"`);
    await layoutDot(dot);
  });

  it("produces Mermaid that the Mermaid parser accepts", async () => {
    const mermaid = toMermaid(nasty);
    expect(mermaid).toContain("#quot;quoted#quot;");
    expect(mermaid).toContain("x#124;y #lt;b#gt;#35;1#lt;/b#gt; #96;code#96;");
    await parseMermaid(mermaid);
  });

  it("truncates long labels", () => {
    const mermaid = toMermaid(nasty, { maxLabelLength: 10 });
    expect(mermaid).toContain('"x#124;y #lt;b#gt;#35;1…');
  });
});

describe("run overlay", () => {
  const sequence = workflow("sequence");
  const overlay = overlayFromSteps(sequence, ["fetch-user", "send-email"]);

  it("highlights visited and current nodes in DOT", async () => {
    const dot = toDot(sequence, { overlay });
    expect(dot).toContain(
      '"n2" [label="fetch-user\\n«run»", shape=box, style="rounded,filled", fillcolor="#d1f2d9"',
    );
    expect(dot).toMatch(/"n3" .*penwidth=3/);
    expect(dot).toMatch(/"n1" -> "n2" \[color="#2e7d32", penwidth=2\]/);
    await layoutDot(dot);
  });

  it("highlights visited, current and parked nodes in Mermaid", async () => {
    const parked = overlayFromSteps(
      sequence,
      ["fetch-user", "send-email", "cool-off"],
      {
        parked: true,
      },
    );
    const mermaid = toMermaid(sequence, { overlay: parked });
    expect(mermaid).toContain("class n1,n2,n3 visited");
    expect(mermaid).toContain("class n4 parked");
    expect(mermaid).toContain(
      "linkStyle 0,1,2 stroke:#2e7d32,stroke-width:2px",
    );
    await parseMermaid(mermaid);
  });

  it("applies to the named workflow in a document", () => {
    const doc = {
      schemaVersion: 1 as const,
      workflows: [workflow("child-workflow", 0), workflow("child-workflow", 1)],
      diagnostics: [],
    };
    const mermaid = toMermaid(doc, {
      overlay: { visited: ["n1"], current: "n2", workflow: "process-order" },
    });
    expect(mermaid).toContain("class w1_n1 visited");
    expect(mermaid).toContain("class w1_n2 current");
  });
});

describe("collapseSubgraphs", () => {
  const helpers = workflow("helpers");

  it("replaces each helper with one call node and rewires edges", () => {
    const graph = collapseSubgraphs(helpers.graph);
    expect(graph.subgraphs).toEqual([]);
    expect(graph.nodes.map((n) => `${n.type}:${n.label}`)).toEqual([
      "start:helpers",
      "loop:for (const repo of input.repos)",
      "call:syncRepo()",
      "call:Reviewer.review()",
      "call:withRetry()",
      "call:retryForever()",
      "end:end",
    ]);
    expect(graph.edges.map((e) => `${e.from}->${e.to}`)).toEqual([
      "n1->n2",
      "n2->s1",
      "s1->n2",
      "n2->s2",
      "s2->s4",
      "s2->s4",
      "s4->s5",
      "s5->n15",
    ]);
  });

  it("collapses only the chosen subgraphs, nested ones included", () => {
    const graph = collapseSubgraphs(helpers.graph, ["s2"]);
    expect(graph.subgraphs.map((s) => s.id)).toEqual(["s1", "s4", "s5"]);
    expect(
      graph.nodes.filter((n) => n.type === "call").map((n) => n.id),
    ).toEqual(["s2"]);
  });

  it("maps the overlay onto collapsed nodes when rendering", async () => {
    const overlay = overlayFromSteps(helpers, [
      "clone:a",
      "push:a",
      "review:1",
    ]);
    const mermaid = toMermaid(helpers, { collapse: true, overlay });
    // the loop between the start and the helper is on the path too
    expect(mermaid).toContain("class n1,n2,s1 visited");
    expect(mermaid).toContain("class s2 current");
    await parseMermaid(mermaid);
    await layoutDot(toDot(helpers, { collapse: true, overlay }));
  });
});
