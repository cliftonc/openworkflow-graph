import { matchSteps, overlayFromSteps } from "../src/match.js";
import type { Graph, GraphDocument, GraphNode } from "../src/schema.js";
import { workflow } from "./support.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("matchSteps", () => {
  it("maps literal, suffixed and pattern names onto nodes", () => {
    const loops = workflow("loops");
    const result = matchSteps(loops, [
      "lint:a.ts",
      "lint:b.ts",
      "test",
      "test:1",
      "poll",
      "backoff",
      "poll:1",
      "page",
      "unknown",
    ]);
    expect(result.matched.map((m) => [m.stepName, m.node.name?.text])).toEqual([
      ["lint:a.ts", "lint:*"],
      ["lint:b.ts", "lint:*"],
      ["test", "test"],
      ["test:1", "test"],
      ["poll", "poll"],
      ["backoff", "backoff"],
      ["poll:1", "poll"],
      ["page", "page"],
    ]);
    expect(result.unmatched).toEqual(["unknown"]);
  });

  it("prefers exact names, then more specific patterns", () => {
    const names = workflow("template-names");
    const result = matchSteps(names.graph, [
      "fix:12",
      "deploy:production",
      "many",
    ]);
    expect(result.matched.map((m) => m.node.name?.text)).toEqual([
      "fix:*",
      "deploy:staging | deploy:production",
      "many | one",
    ]);
    expect(result.matched.every((m) => !m.ambiguous)).toBe(true);
  });

  it("flags names that several nodes match equally", () => {
    const helpers = workflow("helpers");
    // clone:* and push:* can't both match, but review:* and the literal names can't collide
    const result = matchSteps(helpers, ["clone:repo", "flaky"]);
    expect(result.matched.map((m) => m.ambiguous)).toEqual([false, false]);
    const tagged = workflow("tagged-host");
    expect(
      matchSteps(tagged, ["plan", "implement"]).matched.map((m) => m.node.kind),
    ).toEqual(["agent", "agent"]);
  });

  it("matches host steps and the auto-indexed names of child workflow steps", () => {
    const order = workflow("child-workflow", 1);
    expect(matchSteps(order, ["billing", "report-step"]).unmatched).toEqual([]);
  });
});

describe("matchSteps with kinds and specificity", () => {
  const span = { file: "x.ts", line: 1, column: 1, endLine: 1, endColumn: 1 };
  const step = (
    id: string,
    kind: string,
    ...patterns: string[]
  ): GraphNode => ({
    id,
    type: "step",
    kind,
    label: patterns.join(" | "),
    name: {
      type: patterns.some((p) => p.includes("*")) ? "pattern" : "literal",
      text: patterns.join(" | "),
      patterns,
    },
    span,
  });
  const graph: Graph = {
    nodes: [
      step("a", "bash", "review"),
      step("b", "agent", "review*"),
      step("c", "agent", "*:fix:*"),
      step("d", "agent", "reviewer:fix:*"),
      step("e", "agent", "re*:*:*"),
      step("f", "agent", "deploy:*"),
      step("g", "agent", "deploy:*"),
    ],
    edges: [],
    subgraphs: [],
  };

  it("prefers a node of the recorded kind", () => {
    const result = matchSteps(graph, [
      "review",
      { name: "review", kind: "agent" },
      { name: "review", kind: "bash" },
      { name: "review", kind: "unknown" },
    ]);
    expect(result.matched.map((m) => [m.kind, m.node.id])).toEqual([
      [undefined, "a"],
      ["agent", "b"],
      ["bash", "a"],
      ["unknown", "a"],
    ]);
  });

  it("picks the most specific pattern: longest literal, then fewest wildcards", () => {
    const [match] = matchSteps(graph, ["reviewer:fix:2"]).matched;
    expect(match).toMatchObject({
      node: { id: "d" },
      ambiguous: false,
      alternatives: [],
    });
  });

  it("reports ties explicitly", () => {
    const [match] = matchSteps(graph, [{ name: "deploy:prod" }]).matched;
    expect(match).toMatchObject({
      stepName: "deploy:prod",
      node: { id: "f" },
      ambiguous: true,
      alternatives: ["g"],
    });
  });
});

describe("overlayFromSteps", () => {
  it("marks visited nodes and the current or parked step", () => {
    const sequence = workflow("sequence");
    expect(
      overlayFromSteps(sequence, ["fetch-user", "send-email", "cool-off"], {
        parked: true,
      }),
    ).toEqual({
      visited: ["n1", "n2", "n3", "n4"],
      parked: "n4",
      workflow: "welcome",
    });
    expect(overlayFromSteps(sequence.graph, ["fetch-user"])).toEqual({
      visited: ["n1", "n2"],
      current: "n2",
    });
  });

  it("marks the structural nodes between visited steps", () => {
    const w = workflow("host-tags");
    const label = (id: string) => {
      const node = w.graph.nodes.find((n) => n.id === id);
      return node?.name?.text ?? node?.label ?? id;
    };
    const overlay = overlayFromSteps(w, [
      { name: "setup", kind: "phase" },
      "install",
      "build",
      "scan:a.ts",
      "scan:b.ts",
      "notify:security",
      "notify:done",
    ]);
    expect(overlay.visited?.map((id) => label(id))).toEqual([
      "host-tags",
      "setup",
      "install",
      "build",
      "ctx.parallel",
      "scan:*",
      "if",
      "notify:security",
      "join",
      "notify:done",
    ]);
    expect(label(overlay.current ?? "")).toBe("notify:done");
  });

  it("follows back edges and sibling branches", () => {
    const loops = workflow("loops");
    const labels = (names: string[]) => {
      const visited = overlayFromSteps(loops, names).visited ?? [];
      return loops.graph.nodes
        .filter((n) => visited.includes(n.id) && n.type !== "step")
        .map((n) => n.label);
    };
    // the second poll comes back round the loop through its head
    expect(labels(["lint:a.ts", "test", "poll", "backoff", "poll:1"])).toEqual([
      "loops",
      "for (const file of input.files)",
      "if",
      "while (!green && attempt < input.max)",
      "for (let i = 0; i < 3; i++)",
      "if",
    ]);
    // fork siblings: the second is reached from the fork, not the first
    const parallel = workflow("parallel");
    const names = parallel.graph.nodes
      .filter((n) => n.type === "step")
      .slice(0, 2)
      .map((n) => n.name?.patterns[0] ?? "");
    const visited = overlayFromSteps(parallel, names).visited ?? [];
    expect(
      parallel.graph.nodes
        .filter((n) => visited.includes(n.id))
        .map((n) => n.type),
    ).toEqual(["start", "fork", "step", "step"]);
  });
});

describe("a helper called on two branches", () => {
  // pr-review calls postReview() after `review` and, on the other branch,
  // after `reconcile`: two nodes per post-review step name
  const doc = JSON.parse(
    readFileSync(
      new URL("./fixtures/lastlight/pr-review.json", import.meta.url),
      "utf8",
    ),
  ) as GraphDocument;
  const graph = doc.workflows[0]?.graph as Graph;
  const label = (id: string) => graph.nodes.find((n) => n.id === id);

  it("matches the steps after each branch to that branch's frame", () => {
    const frame = (step: string) => {
      const { matched } = matchSteps(graph, [
        step,
        "post-review:plan",
        "post-review:publish",
        "post-review:ledger",
      ]);
      expect(matched[1]?.ambiguous).toBe(true);
      const frames = new Set(
        matched.slice(1).map((m) => label(m.node.id)?.subgraph),
      );
      expect(frames.size).toBe(1);
      return [...frames][0];
    };
    expect(
      graph.nodes.filter((n) => n.label === "post-review:plan"),
    ).toHaveLength(2);
    expect(frame("review")).not.toBe(frame("reconcile"));
  });
});
