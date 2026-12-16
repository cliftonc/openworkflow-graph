import { overlayFromAttempts } from "../src/live.js";
import type { RunOverlay } from "../src/overlay.js";
import { flowElements, runLabels } from "../src/react/elements.js";
import { layoutGraph } from "../src/react/layout.js";
import { fixture } from "./support.js";
import { describe, expect, it } from "vitest";

function order() {
  const w = fixture("example").workflows.find((x) => x.name === "fulfil-order");
  if (!w) {
    throw new Error("no fulfil-order");
  }
  return w;
}

const charged = { stepName: "charge-card", kind: "workflow", stepIndex: 1 };
const reserved = { stepName: "reserve:a", kind: "function", stepIndex: 2 };
const shipping = { stepName: "ship", kind: "function", stepIndex: 3 };

function overlays(overlay?: RunOverlay): Map<string, RunOverlay | undefined> {
  return new Map([["", overlay]]);
}

describe("flowElements", () => {
  it("lists groups before the nodes inside them", async () => {
    const [graph] = fixture("host-pattern").workflows;
    if (!graph) throw new Error("no host-pattern");
    const layout = await layoutGraph(graph);
    const { nodes } = flowElements(layout, overlays(), undefined);
    const position = new Map(nodes.map((n, i) => [n.id, i]));
    expect(nodes).toHaveLength(layout.groups.length + layout.nodes.length);
    const children = nodes
      .map((node, i) => ({ node, i }))
      .filter(({ node }) => node.parentId !== undefined);
    expect(children.length).toBeGreaterThan(0);
    expect(
      children.every(
        ({ node, i }) => (position.get(node.parentId ?? "") ?? i) < i,
      ),
    ).toBe(true);
  });

  it("draws the overlay as node status and edge state", async () => {
    const layout = await layoutGraph(order());
    const overlay = overlayFromAttempts(
      order(),
      [
        { ...charged, status: "completed" },
        { ...reserved, status: "completed" },
        { ...shipping, status: "running" },
      ],
      { status: "running" },
    );
    const { nodes, edges, activeId } = flowElements(
      layout,
      overlays(overlay),
      "n2",
    );
    const data = (id: string) => nodes.find((n) => n.id === id)?.data;
    expect(data("n1")).toMatchObject({ status: "visited", run: "running" });
    expect(data("n2")).toMatchObject({ status: "succeeded", selected: true });
    expect(data("n8")).toMatchObject({ status: "running", selected: false });
    expect(activeId).toBe(overlay.current);
    const into = (id: string) => edges.filter((e) => e.target === id);
    expect(into("n2").map((e) => e.data)).toMatchObject([
      { visited: true, active: false },
    ]);
    expect(into("n8").some((e) => e.data?.active)).toBe(true);
  });

  it("returns the same objects when an equal overlay arrives", async () => {
    const layout = await layoutGraph(order());
    const attempts = [{ ...charged, status: "running" }];
    const run = { status: "running" };
    const first = flowElements(
      layout,
      overlays(overlayFromAttempts(order(), attempts, run)),
      undefined,
    );
    const again = flowElements(
      layout,
      overlays(overlayFromAttempts(order(), attempts, run)),
      undefined,
      first,
    );
    expect(again).toBe(first);
  });

  it("rebuilds only the nodes and edges whose state changed", async () => {
    const layout = await layoutGraph(order());
    const run = { status: "running" };
    const first = flowElements(
      layout,
      overlays(
        overlayFromAttempts(order(), [{ ...charged, status: "running" }], run),
      ),
      undefined,
    );
    const next = flowElements(
      layout,
      overlays(
        overlayFromAttempts(
          order(),
          [{ ...charged, status: "completed" }],
          run,
        ),
      ),
      undefined,
      first,
    );
    const changedNodes = next.nodes.filter((n, i) => n !== first.nodes[i]);
    expect(changedNodes.map((n) => n.id)).toEqual(["n2"]);
    const changedEdges = next.edges.filter((e, i) => e !== first.edges[i]);
    expect(changedEdges.map((e) => e.target)).toEqual(["n2"]);
  });

  it("starts afresh for another layout", async () => {
    const first = flowElements(
      await layoutGraph(order()),
      overlays(),
      undefined,
    );
    const next = flowElements(
      await layoutGraph(order()),
      overlays(),
      undefined,
      first,
    );
    expect(next.nodes.some((n, i) => n === first.nodes[i])).toBe(false);
  });
});

describe("runLabels", () => {
  it("keeps the part of each run name that tells it apart", () => {
    expect(
      runLabels([
        "site-review_branch_auth",
        "site-review_branch_db",
        "site-review_branch_api",
      ]),
    ).toEqual(["auth", "db", "api"]);
    expect(runLabels(["scan:src/api.ts", "scan:src/db.ts"])).toEqual([
      "api",
      "db",
    ]);
    expect(runLabels(["select_iter_1", "select_iter_2"])).toEqual(["1", "2"]);
  });

  it("falls back to the whole name when nothing is left", () => {
    expect(runLabels(["only"])).toEqual(["only"]);
    expect(runLabels(["a", "a"])).toEqual(["a", "a"]);
  });
});
