import {
  type FlowLayout,
  type LaidOutNode,
  layoutGraph,
  nodeSize,
} from "../src/react/layout.js";
import { fixture } from "./support.js";
import { describe, expect, it } from "vitest";

/** A node's box in the coordinates the edge routes use. */
function absolute(layout: FlowLayout, node: LaidOutNode) {
  const groups = new Map(layout.groups.map((g) => [g.id, g]));
  let { x, y } = node;
  for (let id = node.parent; id !== undefined;) {
    const group = groups.get(id);
    if (!group) break;
    x += group.x;
    y += group.y;
    id = group.parent;
  }
  return { x, y, right: x + node.width, bottom: y + node.height };
}

describe("layoutGraph", () => {
  it("lays out every node and routes every edge", async () => {
    const document = fixture("example");
    const layout = await layoutGraph(document);
    const nodes = document.workflows.reduce(
      (n, w) => n + w.graph.nodes.length,
      0,
    );
    const edges = document.workflows.reduce(
      (n, w) => n + w.graph.edges.length,
      0,
    );
    expect(layout.nodes).toHaveLength(nodes);
    // every graph edge plus the runs link to the child workflow
    expect(layout.edges).toHaveLength(edges + 1);
    expect(layout.groups.map((g) => g.kind)).toEqual(["workflow", "workflow"]);
    for (const edge of layout.edges) {
      expect(edge.points.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps node sizes independent of run state and nests helpers", async () => {
    const [graph] = fixture("host-pattern").workflows;
    if (!graph) throw new Error("no host-pattern");
    const layout = await layoutGraph(graph, { direction: "LR" });
    expect(layout.groups.map((g) => g.label)).toEqual([
      "each file",
      "reviewLoop()",
    ]);
    const inHelper = layout.nodes.filter((n) => n.node.subgraph !== undefined);
    expect(inHelper.length).toBeGreaterThan(0);
    for (const n of inHelper) {
      expect(n.parent).toBe(n.node.subgraph);
    }
    const collapsed = await layoutGraph(graph, { collapse: true });
    expect(collapsed.groups).toEqual([]);
    expect(collapsed.nodes.some((n) => n.node.type === "call")).toBe(true);
  });

  it.each(["loops", "example", "host-pattern"] as const)(
    "%s: start comes before every other node, helpers included",
    async (name) => {
      for (const workflow of fixture(name).workflows) {
        for (const [direction, axis] of [
          ["TD", "y"],
          ["LR", "x"],
        ] as const) {
          const layout = await layoutGraph(workflow, { direction });
          const start = layout.nodes.find((n) => n.node.type === "start");
          if (!start) throw new Error("no start node");
          const first = Math.min(
            ...layout.nodes.map((n) => absolute(layout, n)[axis]),
          );
          expect(absolute(layout, start)[axis]).toBe(first);
        }
      }
    },
  );

  it("gives each node the size nodeSize says, whatever the layout", async () => {
    const document = fixture("example");
    for (const layout of [
      await layoutGraph(document),
      await layoutGraph(document, { direction: "LR", collapse: true }),
    ]) {
      expect(layout.direction).toBe(layout.width > layout.height ? "LR" : "TD");
      for (const n of layout.nodes) {
        expect({ width: n.width, height: n.height }).toEqual(nodeSize(n.node));
      }
    }
  });

  it("keeps ids unique across a document and nodes inside their workflow", async () => {
    const layout = await layoutGraph(fixture("example"));
    const ids = [...layout.groups, ...layout.nodes].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = new Map(layout.groups.map((g) => [g.id, g]));
    for (const n of layout.nodes) {
      const parent = groups.get(n.parent ?? "");
      expect(parent?.unit).toBe(n.unit);
      expect(n.x + n.width).toBeLessThanOrEqual(parent?.width ?? 0);
      expect(n.y + n.height).toBeLessThanOrEqual(parent?.height ?? 0);
    }
  });

  it("ends each edge route on the boxes of the nodes it joins", async () => {
    const layout = await layoutGraph(fixture("example"));
    const boxes = new Map(layout.nodes.map((n) => [n.id, absolute(layout, n)]));
    const touches = (id: string, p: { x: number; y: number } | undefined) => {
      const box = boxes.get(id);
      return (
        box !== undefined &&
        p !== undefined &&
        p.x >= box.x - 1 &&
        p.x <= box.right + 1 &&
        p.y >= box.y - 1 &&
        p.y <= box.bottom + 1
      );
    };
    for (const edge of layout.edges) {
      expect(touches(edge.source, edge.points[0])).toBe(true);
      expect(touches(edge.target, edge.points.at(-1))).toBe(true);
    }
  });

  it("cuts long edge labels and places every label", async () => {
    const [workflow] = fixture("loops").workflows;
    if (!workflow) throw new Error("no loops");
    const long = workflow.graph.edges.filter(
      (e) => (e.label ?? "").length > 40,
    );
    const layout = await layoutGraph(workflow);
    for (const edge of layout.edges) {
      if (edge.label === undefined) continue;
      expect(edge.label.length).toBeLessThanOrEqual(40);
      expect(edge.labelPosition).toBeDefined();
    }
    expect(layout.edges.filter((e) => e.label?.endsWith("…"))).toHaveLength(
      long.length,
    );
  });

  it.each(["TD", "LR"] as const)(
    "places a parent workflow before the child it runs (%s)",
    async (direction) => {
      const layout = await layoutGraph(fixture("example"), { direction });
      const [first, second] = layout.groups.filter(
        (g) => g.kind === "workflow",
      );
      expect(first?.label).toBe("fulfil-order (v3)");
      expect(second?.label).toBe("charge-card");
      const key = direction === "TD" ? "x" : "y";
      expect((second?.[key] ?? 0) > (first?.[key] ?? 0)).toBe(true);
      const runs = layout.edges.find((e) => e.label === "runs");
      expect(runs?.points.length).toBe(4);
    },
  );
});
