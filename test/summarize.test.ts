import { layoutGraph, nodeSize } from "../src/react/layout.js";
import { units } from "../src/render/common.js";
import type { Graph, GraphDocument } from "../src/schema.js";
import { summarize } from "../src/summarize.js";
import { workflow } from "./support.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Real graphs from a production OpenWorkflow host (Last Light), extracted by
 * this package: large, with status-message helpers, guards and nested
 * fan-out frames. The summary exists for graphs like these.
 */
const REAL = ["build", "pr-review", "explore", "pr-fix", "qa-test"] as const;
type Real = (typeof REAL)[number];

function real(name: Real): Graph {
  const doc = JSON.parse(
    readFileSync(
      new URL(`./fixtures/lastlight/${name}.json`, import.meta.url),
      "utf8",
    ),
  ) as GraphDocument;
  const graph = doc.workflows[0]?.graph;
  if (!graph) throw new Error(`no graph in ${name}`);
  return graph;
}

const HIDE = { hide: ["notify"] };
const SPAN = { file: "w.ts", line: 1, column: 1, endLine: 1, endColumn: 1 };

function kinds(graph: Graph): string[] {
  return graph.nodes.map((n) =>
    n.type === "step" ? `step:${n.kind ?? ""}` : n.type,
  );
}

describe("summarize", () => {
  it.each(REAL)("%s: the summary is a well-formed graph", (name) => {
    const full = real(name);
    const { graph, mapping, notes } = summarize(full, HIDE);
    const ids = new Set(graph.nodes.map((n) => n.id));
    const frames = new Set(graph.subgraphs.map((s) => s.id));
    expect(ids.size).toBe(graph.nodes.length);
    for (const e of graph.edges) {
      expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
      expect(e.from).not.toBe(e.to);
    }
    const framed = [
      ...graph.nodes.map((n) => n.subgraph),
      ...graph.subgraphs.map((s) => s.parent),
    ].filter((id): id is string => id !== undefined);
    expect(framed.filter((id) => !frames.has(id))).toEqual([]);
    for (const target of mapping.values()) expect(ids.has(target)).toBe(true);
    for (const id of Object.keys(notes)) expect(ids.has(id)).toBe(true);
    // every node of the full graph is either shown or stood in for
    for (const n of full.nodes) {
      expect(ids.has(n.id) || mapping.has(n.id)).toBe(true);
    }
  });

  it.each(REAL)(
    "%s: keeps one start and one return, and every agent",
    (name) => {
      const full = real(name);
      const { graph, mapping } = summarize(full, HIDE);
      const shown = new Set(graph.nodes.map((n) => n.id));
      expect(graph.nodes.filter((n) => n.type === "start")).toHaveLength(1);
      // guards fold away the early returns
      expect(graph.nodes.filter((n) => n.type === "return")).toHaveLength(1);
      for (const n of full.nodes) {
        if (n.type !== "step" || n.kind !== "agent") continue;
        // shown, or inside a collapsed helper
        const at = shown.has(n.id) ? n.id : mapping.get(n.id);
        const node = graph.nodes.find((x) => x.id === at);
        expect(node?.type === "call" || node?.id === n.id).toBe(true);
      }
    },
  );

  it("stays within the node budget on the largest graphs", () => {
    for (const name of REAL) {
      const full = real(name);
      const { graph } = summarize(full, HIDE);
      expect(graph.nodes.length).toBeLessThanOrEqual(30);
      expect(graph.nodes.length).toBeLessThan(full.nodes.length / 2);
    }
  });

  it("does not change the graph it is given", () => {
    const full = real("build");
    const before = JSON.stringify(full);
    summarize(full, HIDE);
    expect(JSON.stringify(full)).toBe(before);
  });

  it("hides the step kinds it is told to, joining their edges", () => {
    const full = real("build");
    const { graph, mapping } = summarize(full, HIDE);
    expect(graph.nodes.some((n) => n.kind === "notify")).toBe(false);
    const notify = full.nodes.find((n) => n.kind === "notify");
    expect(notify && mapping.has(notify.id)).toBe(true);
    // and leaves them when not told to
    const kept = summarize(full, { maxNodes: 0 }).graph;
    expect(kept.nodes.some((n) => n.kind === "notify")).toBe(true);
  });

  it("folds a guard into a note on the step before it", () => {
    const full = workflow("early-exit").graph;
    const { graph, notes } = summarize(full);
    const lookup = graph.nodes.find((n) => n.label === "lookup");
    if (!lookup) throw new Error("no lookup");
    expect(notes[lookup.id]?.map((n) => n.kind)).toEqual(["guard"]);
    expect(graph.nodes.filter((n) => n.type === "branch")).toHaveLength(1); // the input check, before any step
    expect(kinds(graph)).toContain("throw");
  });

  it("folds an optional step's condition into the step", () => {
    const full: Graph = {
      nodes: [
        { id: "a", type: "start", label: "w", span: SPAN },
        { id: "b", type: "branch", label: "if", span: SPAN },
        { id: "c", type: "step", kind: "run", label: "maybe", span: SPAN },
        { id: "d", type: "step", kind: "run", label: "always", span: SPAN },
        { id: "e", type: "end", label: "end", span: SPAN },
      ],
      edges: [
        { from: "a", to: "b", kind: "next" },
        { from: "b", to: "c", kind: "branch", label: "flag" },
        { from: "b", to: "d", kind: "branch", label: "!flag" },
        { from: "c", to: "d", kind: "next" },
        { from: "d", to: "e", kind: "next" },
      ],
      subgraphs: [],
    };
    const { graph, notes, mapping } = summarize(full);
    expect(graph.nodes.map((n) => n.id)).toEqual(["a", "c", "d", "e"]);
    expect(notes["c"]).toEqual([{ kind: "condition", text: "flag" }]);
    expect(graph.edges.map((e) => `${e.from}>${e.to}:${e.kind}`)).toEqual(
      expect.arrayContaining(["a>c:next", "c>d:next", "d>e:next"]),
    );
    expect(mapping.get("b")).toBe("a");
  });

  it("collapses the innermost frames first, keeping a pipeline's stages", () => {
    const full = real("pr-review");
    const { graph, notes } = summarize(full, HIDE);
    const pipeline = full.subgraphs.find(
      (s) => s.label === "evidencePipeline()",
    );
    const fanout = full.subgraphs.find((s) => s.label === "siteReview()");
    if (!pipeline || !fanout) throw new Error("fixture changed");
    // the pipeline is still a frame, its stages drawn
    expect(graph.subgraphs.some((s) => s.id === pipeline.id)).toBe(true);
    expect(
      graph.nodes.filter((n) => n.subgraph === pipeline.id).length,
    ).toBeGreaterThan(5);
    // the fan-out inside it is one box
    const box = graph.nodes.find((n) => n.id === fanout.id);
    expect(box?.type).toBe("call");
    expect(notes[fanout.id]?.[0]?.kind).toBe("collapsed");
    // an edge leaving a box is plain flow
    for (const e of graph.edges.filter((x) => x.from === fanout.id)) {
      expect(e).toEqual({ from: fanout.id, to: e.to, kind: "next" });
    }
  });

  it("draws a helper called on two branches once", () => {
    const full = real("pr-review");
    const { graph, mapping } = summarize(full, HIDE);
    const plans = full.nodes.filter((n) => n.label === "post-review:plan");
    expect(plans).toHaveLength(2);
    const shown = graph.nodes.filter((n) => n.label === "post-review:plan");
    expect(shown).toHaveLength(1);
    // the other copy stands for its twin, and both branches lead into it
    for (const p of plans) {
      expect(p.id === shown[0]?.id || mapping.get(p.id) === shown[0]?.id).toBe(
        true,
      );
    }
    const into = graph.edges
      .filter((e) => e.to === shown[0]?.id)
      .map((e) => graph.nodes.find((n) => n.id === e.from)?.label);
    expect(into).toEqual(expect.arrayContaining(["review", "reconcile"]));
  });

  it("maxNodes 0 turns collapsing off", () => {
    const { graph } = summarize(real("pr-review"), { ...HIDE, maxNodes: 0 });
    expect(graph.nodes.some((n) => n.type === "call")).toBe(false);
  });
});

describe("summary in units() and layout", () => {
  it("moves a run overlay onto the nodes that stand for hidden ones", () => {
    const full = real("pr-review");
    const notify = full.nodes.find((n) => n.kind === "notify");
    const lane = full.nodes.find((n) => n.label === "site-review_branch_*");
    if (!notify || !lane) throw new Error("fixture changed");
    const [unit] = units(full, {
      summary: HIDE,
      overlay: {
        visited: [notify.id, lane.id],
        states: {
          [lane.id]: { status: "failed", runs: 1, attempts: 1, succeeded: 0 },
        },
      },
    });
    const shown = new Set(unit?.graph.nodes.map((n) => n.id));
    for (const id of unit?.overlay?.visited ?? [])
      expect(shown.has(id)).toBe(true);
    const fanout = full.subgraphs.find((s) => s.label === "siteReview()");
    expect(unit?.overlay?.states?.[fanout?.id ?? ""]?.status).toBe("failed");
    expect(unit?.notes?.[fanout?.id ?? ""]).toBeDefined();
  });

  it("does not count a hidden step as a run of the step it folds into", () => {
    const full = real("build");
    const architect = full.nodes.find((n) => n.label === "architect");
    if (!architect) throw new Error("fixture changed");
    const { mapping } = summarize(full, HIDE);
    const notes = full.nodes.filter(
      (n) => n.kind === "notify" && mapping.get(n.id) === architect.id,
    );
    expect(notes.length).toBeGreaterThan(0);
    const ok = {
      status: "succeeded",
      runs: 1,
      attempts: 1,
      succeeded: 1,
    } as const;
    const states = Object.fromEntries(
      [architect, ...notes].map((n) => [n.id, ok]),
    );
    const [unit] = units(full, { summary: HIDE, overlay: { states } });
    expect(unit?.overlay?.states?.[architect.id]?.runs).toBe(1);
    // the path still runs through them
    const [visited] = units(full, {
      summary: HIDE,
      overlay: { visited: notes.map((n) => n.id) },
    });
    expect(visited?.overlay?.visited).toEqual([architect.id]);
  });

  it("sizes a node for its notes, and carries them to the layout", async () => {
    const step = {
      id: "x",
      type: "step",
      kind: "run",
      label: "x",
      span: SPAN,
    } as const;
    const plain = nodeSize(step);
    const noted = nodeSize(step, [
      { kind: "guard", text: "a" },
      { kind: "condition", text: "b" },
    ]);
    expect(noted.width).toBe(plain.width);
    expect(noted.height).toBeGreaterThan(plain.height);

    const layout = await layoutGraph(real("build"), { summary: HIDE });
    expect(layout.nodes.some((n) => (n.notes?.length ?? 0) > 0)).toBe(true);
    const full = await layoutGraph(real("build"));
    expect(layout.nodes.length).toBeLessThan(full.nodes.length);
  });
});

describe("lean", () => {
  it("mirrors the layout across the flow, inside each frame", async () => {
    const graph = real("build");
    const start = await layoutGraph(graph, { summary: HIDE });
    const end = await layoutGraph(graph, { summary: HIDE, lean: "end" });
    expect(end.width).toBe(start.width);
    const outer = (parent: string | undefined) =>
      parent === undefined
        ? start.width
        : (start.groups.find((g) => g.id === parent)?.width ?? 0);
    for (const n of start.nodes) {
      const m = end.nodes.find((x) => x.id === n.id);
      expect(m?.y).toBe(n.y);
      expect(m?.x).toBeCloseTo(outer(n.parent) - n.x - n.width);
    }
    const [e] = start.edges;
    const f = end.edges.find((x) => x.id === e?.id);
    expect(f?.points[0]?.x).toBeCloseTo(start.width - (e?.points[0]?.x ?? 0));
  });
});

const lanes = (g: Graph) =>
  g.nodes.filter(
    (n) => n.type === "step" && n.label === "site-review_branch_*",
  );

describe("keep", () => {
  it("never collapses a helper holding a kept step kind, so its agent turns stay drawn", () => {
    const full = real("pr-review");
    // without it, the fan-out's helper is folded into a call node
    expect(lanes(summarize(full, HIDE).graph)).toHaveLength(0);

    const { graph } = summarize(full, { ...HIDE, keep: ["agent"] });
    expect(lanes(graph)).toHaveLength(1);
    const agents = full.nodes.filter(
      (n) => n.type === "step" && n.kind === "agent",
    );
    const shownAgents = graph.nodes.filter(
      (n) => n.type === "step" && n.kind === "agent",
    );
    expect(shownAgents.map((n) => n.id).toSorted()).toEqual(
      agents.map((n) => n.id).toSorted(),
    );
  });

  it("still collapses helpers without a kept step", () => {
    const { graph } = summarize(real("pr-review"), {
      ...HIDE,
      keep: ["agent"],
    });
    // the pipeline's bookkeeping helpers still fold into call nodes
    expect(graph.nodes.some((n) => n.type === "call")).toBe(true);
  });
});
