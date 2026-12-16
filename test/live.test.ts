import {
  type AttemptRecord,
  errorMessage,
  overlayFromAttempts,
} from "../src/live.js";
import { mergeNodeStates } from "../src/overlay.js";
import { toDot } from "../src/render/dot.js";
import { toMermaid } from "../src/render/mermaid.js";
import type { WorkflowGraph } from "../src/schema.js";
import { fixture, layoutDot, parseMermaid } from "./support.js";
import { beforeAll, describe, expect, it } from "vitest";

beforeAll(async () => {
  await parseMermaid("flowchart TD\n  a --> b");
  await layoutDot("digraph { a -> b }");
}, 60_000);

function order(): WorkflowGraph {
  const w = fixture("example").workflows.find((x) => x.name === "fulfil-order");
  if (!w) {
    throw new Error("no fulfil-order");
  }
  return w;
}

let index = 0;
function attempt(
  stepName: string,
  kind: string,
  status: string,
  extra: Partial<AttemptRecord> = {},
): AttemptRecord {
  index += 1;
  return {
    stepName,
    kind,
    status,
    stepIndex: index,
    startedAt: new Date(Date.UTC(2026, 11, 12, 10, index)),
    finishedAt:
      status === "running"
        ? null
        : new Date(Date.UTC(2026, 11, 12, 10, index, 30)),
    ...extra,
  };
}

const paidAndReserved = (): AttemptRecord[] => [
  attempt("charge-card", "workflow", "completed", {
    childWorkflowRunId: "run-c",
  }),
  attempt("reserve:a", "function", "completed"),
  attempt("reserve:b", "function", "completed"),
];

describe("overlayFromAttempts", () => {
  it("marks finished steps succeeded and the running one current", () => {
    const overlay = overlayFromAttempts(
      order(),
      [...paidAndReserved(), attempt("ship", "function", "running")],
      { status: "running" },
    );
    expect(overlay.states?.["n2"]).toMatchObject({
      status: "succeeded",
      attempts: 1,
      runs: 1,
      childRunIds: ["run-c"],
    });
    expect(overlay.states?.["n6"]).toMatchObject({
      status: "succeeded",
      runs: 2,
      succeeded: 2,
    });
    expect(overlay.states?.["n8"]?.status).toBe("running");
    expect(overlay.current).toBe("n8");
    expect(overlay.parked).toBeUndefined();
    // the structural path is lit: branch, fork, join
    expect(overlay.visited).toEqual(
      expect.arrayContaining(["n1", "n2", "n3", "n5", "n6", "n7", "n8"]),
    );
    expect(overlay.run).toEqual({ status: "running" });
    expect(overlay.workflow).toBe("fulfil-order");
  });

  it("calls a failed attempt in a live run retrying, and failed once the run is", () => {
    const attempts = [
      ...paidAndReserved(),
      attempt("ship", "function", "failed", {
        error: { message: "carrier down" },
      }),
    ];
    const live = overlayFromAttempts(order(), attempts, { status: "pending" });
    expect(live.states?.["n8"]).toMatchObject({
      status: "retrying",
      detail: "carrier down",
    });
    expect(live.current).toBe("n8");

    const dead = overlayFromAttempts(order(), attempts, {
      status: "failed",
      error: { message: "shipping failed" },
    });
    expect(dead.states?.["n8"]?.status).toBe("failed");
    expect(dead.current).toBeUndefined();
    expect(dead.run).toEqual({ status: "failed", error: "shipping failed" });
  });

  it("counts retries that went on to succeed", () => {
    const overlay = overlayFromAttempts(
      order(),
      [
        ...paidAndReserved(),
        attempt("ship", "function", "failed"),
        attempt("ship", "function", "completed"),
      ],
      { status: "running" },
    );
    expect(overlay.states?.["n8"]).toMatchObject({
      status: "succeeded",
      attempts: 2,
      runs: 1,
    });
  });

  it("shows the most pressing status of a fan-out's items", () => {
    const overlay = overlayFromAttempts(
      order(),
      [
        attempt("charge-card", "workflow", "completed"),
        attempt("reserve:a", "function", "completed"),
        attempt("reserve:b", "function", "running"),
        attempt("reserve:c", "function", "failed", { error: "no stock" }),
      ],
      { status: "running" },
    );
    expect(overlay.states?.["n6"]).toMatchObject({
      status: "retrying",
      runs: 3,
      succeeded: 1,
      detail: "no stock",
    });
  });

  it("parks on a sleep or a signal wait, with what it waits for", () => {
    const sleeping = overlayFromAttempts(
      order(),
      [
        ...paidAndReserved(),
        attempt("ship", "function", "completed"),
        attempt("wait-for-review-window", "sleep", "running", {
          context: { kind: "sleep", resumeAt: "2026-12-15T10:00:00.000Z" },
        }),
      ],
      { status: "sleeping" },
    );
    expect(sleeping.parked).toBe("n13");
    expect(sleeping.current).toBeUndefined();
    expect(sleeping.states?.["n13"]).toMatchObject({
      status: "sleeping",
      detail: "until 2026-12-15T10:00:00.000Z",
    });

    const waiting = overlayFromAttempts(
      order(),
      [
        ...paidAndReserved(),
        attempt("ship", "function", "completed"),
        attempt("delivered", "signal-wait", "running", {
          context: {
            kind: "signal-wait",
            signal: "delivery",
            timeoutAt: "2026-12-20T00:00:00.000Z",
          },
        }),
      ],
      { status: "sleeping" },
    );
    expect(waiting.parked).toBe("n14");
    expect(waiting.states?.["n14"]).toMatchObject({
      status: "waiting",
      detail: "signal delivery",
    });
  });

  it("lights the path to the end once the run succeeds", () => {
    const overlay = overlayFromAttempts(
      order(),
      [
        ...paidAndReserved(),
        attempt("ship", "function", "completed"),
        attempt("delivered", "signal-wait", "completed"),
      ],
      { status: "completed" },
    );
    expect(overlay.visited).toContain("n15");
    expect(overlay.current).toBeUndefined();
  });

  it("orders by stepIndex, then createdAt, and accepts ISO strings", () => {
    const overlay = overlayFromAttempts(order(), [
      {
        stepName: "ship",
        kind: "function",
        status: "running",
        stepIndex: null,
        createdAt: "2026-12-12T10:05:00.000Z",
        startedAt: "2026-12-12T10:05:00.000Z",
      },
      {
        stepName: "charge-card",
        kind: "workflow",
        status: "completed",
        stepIndex: null,
        createdAt: "2026-12-12T10:00:00.000Z",
        startedAt: "2026-12-12T10:00:00.000Z",
        finishedAt: "2026-12-12T10:01:00.000Z",
      },
    ]);
    expect(overlay.current).toBe("n8");
    expect(overlay.states?.["n2"]).toMatchObject({
      startedAt: "2026-12-12T10:00:00.000Z",
      finishedAt: "2026-12-12T10:01:00.000Z",
    });
  });

  it("lets a host choose the kind each attempt matches", () => {
    const [graph] = fixture("host-pattern").workflows;
    if (!graph) {
      throw new Error("no host-pattern");
    }
    const overlay = overlayFromAttempts(
      graph,
      [
        attempt("survey", "function", "completed"),
        attempt("scan:src/a.ts", "function", "completed"),
        attempt("reviewer", "function", "running"),
      ],
      { status: "running" },
      { kindOf: () => "agent" },
    );
    const running = graph.graph.nodes.find((n) => n.id === overlay.current);
    expect(running).toMatchObject({ kind: "agent", label: "reviewer" });
  });
});

describe("overlayFromAttempts edge cases", () => {
  it("draws a run with no attempts yet on the start node only", () => {
    const overlay = overlayFromAttempts(order(), [], { status: "pending" });
    expect(overlay).toEqual({
      states: {},
      visited: ["n1"],
      run: { status: "pending" },
      workflow: "fulfil-order",
    });
  });

  it("leaves attempts that match no node out", () => {
    const overlay = overlayFromAttempts(order(), [
      attempt("charge-card", "workflow", "completed"),
      attempt("not-in-the-graph", "function", "running"),
    ]);
    expect(Object.keys(overlay.states ?? {})).toEqual(["n2"]);
    expect(overlay.current).toBeUndefined();
  });

  it("maps OpenWorkflow's kinds, so a step and a sleep can share a name", () => {
    const [graph] = fixture("host-pattern").workflows;
    if (!graph) {
      throw new Error("no host-pattern");
    }
    const span = graph.span;
    const step = (id: string, kind: string) => ({
      id,
      type: "step" as const,
      kind,
      label: "tick",
      name: { type: "literal" as const, text: "tick", patterns: ["tick"] },
      span,
    });
    const twins = {
      nodes: [
        { id: "a", type: "start" as const, label: "w", span },
        step("b", "run"),
        step("c", "sleep"),
      ],
      edges: [],
      subgraphs: [],
    };
    const of = (kind: string) =>
      Object.keys(
        overlayFromAttempts(twins, [attempt("tick", kind, "running")]).states ??
          {},
      );
    expect(of("function")).toEqual(["b"]);
    expect(of("sleep")).toEqual(["c"]);
  });

  it("stops at a canceled run: nothing is current, unfinished steps are canceled", () => {
    const overlay = overlayFromAttempts(
      order(),
      [...paidAndReserved(), attempt("ship", "function", "running")],
      { status: "canceled" },
    );
    expect(overlay.states?.["n8"]?.status).toBe("canceled");
    expect(overlay.states?.["n2"]?.status).toBe("succeeded");
    expect(overlay.current).toBeUndefined();
    expect(overlay.parked).toBeUndefined();
  });

  it("doesn't light the path to the end of a failed run", () => {
    const attempts = [
      ...paidAndReserved(),
      attempt("ship", "function", "completed"),
      attempt("delivered", "signal-wait", "completed"),
    ];
    const failed = overlayFromAttempts(order(), attempts, { status: "failed" });
    expect(failed.visited).not.toContain("n15");
  });

  it("times a node from its first start to its last finish, once all have", () => {
    const first = attempt("reserve:a", "function", "completed");
    const second = attempt("reserve:b", "function", "completed");
    const done = overlayFromAttempts(order(), [second, first]);
    expect(done.states?.["n6"]).toMatchObject({
      startedAt: (first.startedAt as Date).toISOString(),
      finishedAt: (second.finishedAt as Date).toISOString(),
    });
    const open = overlayFromAttempts(order(), [
      first,
      attempt("reserve:c", "function", "running"),
    ]);
    expect(open.states?.["n6"]?.startedAt).toBeDefined();
    expect(open.states?.["n6"]?.finishedAt).toBeUndefined();
  });
});

describe("errorMessage", () => {
  it.each([
    [undefined, undefined],
    [null, undefined],
    ["plain", "plain"],
    [{ message: "from a serialized error" }, "from a serialized error"],
    [new Error("from an Error"), "from an Error"],
    [{ code: 7 }, '{"code":7}'],
  ])("%j", (error, message) => {
    expect(errorMessage(error)).toBe(message);
  });
});

const state = (status: "succeeded" | "failed" | "running", detail?: string) =>
  ({
    status,
    attempts: 1,
    runs: 1,
    succeeded: status === "succeeded" ? 1 : 0,
    ...(detail === undefined ? {} : { detail }),
  }) as const;

describe("mergeNodeStates", () => {
  it("takes the more pressing status and its detail, whichever side it is on", () => {
    const failed = state("failed", "boom");
    const running = state("running", "busy");
    for (const merged of [
      mergeNodeStates(failed, running),
      mergeNodeStates(running, failed),
    ]) {
      expect(merged).toEqual({
        status: "failed",
        attempts: 2,
        runs: 2,
        succeeded: 0,
        detail: "boom",
      });
    }
  });

  it("on a tie keeps the later detail, or the earlier when the later has none", () => {
    expect(
      mergeNodeStates(state("failed", "first"), state("failed", "second"))
        .detail,
    ).toBe("second");
    expect(
      mergeNodeStates(state("failed", "first"), state("failed")).detail,
    ).toBe("first");
  });

  it("keeps child runs and is unfinished until both sides are", () => {
    const a = {
      ...state("succeeded"),
      startedAt: "2026-12-12T10:02:00.000Z",
      finishedAt: "2026-12-12T10:03:00.000Z",
      childRunIds: ["a"],
    };
    const b = {
      ...state("succeeded"),
      startedAt: "2026-12-12T10:01:00.000Z",
      finishedAt: "2026-12-12T10:05:00.000Z",
      childRunIds: ["b"],
    };
    expect(mergeNodeStates(a, b)).toMatchObject({
      startedAt: b.startedAt,
      finishedAt: b.finishedAt,
      childRunIds: ["a", "b"],
    });
    expect(mergeNodeStates(a, state("running")).finishedAt).toBeUndefined();
  });
});

function retryingShip(): ReturnType<typeof overlayFromAttempts> {
  return overlayFromAttempts(
    order(),
    [
      attempt("charge-card", "workflow", "completed"),
      attempt("reserve:a", "function", "completed"),
      attempt("reserve:b", "function", "completed"),
      attempt("ship", "function", "failed", {
        error: { message: "carrier down" },
      }),
      attempt("ship", "function", "running"),
    ],
    { status: "running" },
  );
}

describe("live rendering", () => {
  it("mermaid draws statuses and badges", async () => {
    const mermaid = toMermaid(order(), { overlay: retryingShip() });
    await expect(mermaid).toMatchFileSnapshot(
      "./__snapshots__/example.live.mmd",
    );
    expect(mermaid).toContain("✓ ×2");
    expect(mermaid).toContain("▶ attempt 2");
    expect(mermaid).toContain("● running");
    await expect(parseMermaid(mermaid)).resolves.toMatchObject({
      diagramType: "flowchart-v2",
    });
  });

  it("dot draws statuses and badges", async () => {
    const dot = toDot(order(), { overlay: retryingShip() });
    await expect(dot).toMatchFileSnapshot("./__snapshots__/example.live.dot");
    expect(dot).toContain("✓ ×2");
    await layoutDot(dot);
  });

  it("a collapsed helper shows the most pressing state inside it", () => {
    const [graph] = fixture("host-pattern").workflows;
    if (!graph) {
      throw new Error("no host-pattern");
    }
    const live = overlayFromAttempts(
      graph,
      [
        attempt("survey", "function", "completed"),
        attempt("reviewer", "function", "completed"),
        attempt("reviewer:fix:1", "function", "failed", { error: "boom" }),
      ],
      { status: "running" },
      { kindOf: () => "agent" },
    );
    const mermaid = toMermaid(graph, { overlay: live, collapse: true });
    expect(mermaid).toMatch(/reviewLoop\(\)[^\n]*↻ retrying/);
  });
});

describe("run instances", () => {
  it("lists each step name on its node, in recorded order, with its own status", () => {
    const overlay = overlayFromAttempts(
      order(),
      [
        ...paidAndReserved().slice(0, 1),
        attempt("reserve:a", "function", "completed"),
        attempt("reserve:b", "function", "failed", {
          error: { message: "no stock" },
        }),
        attempt("reserve:b", "function", "completed"),
        attempt("reserve:c", "function", "running"),
      ],
      { status: "running" },
    );
    const instances = overlay.states?.["n6"]?.instances;
    expect(instances?.map((i) => [i.name, i.status, i.attempts])).toEqual([
      ["reserve:a", "succeeded", 1],
      ["reserve:b", "succeeded", 2],
      ["reserve:c", "running", 1],
    ]);
    // a step run once still has its one instance
    expect(overlay.states?.["n2"]?.instances).toHaveLength(1);
  });
});
