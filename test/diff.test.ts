import { diffToMarkdown, diffWorkflows } from "../src/diff.js";
import { extract } from "../src/extract.js";
import type { WorkflowGraph } from "../src/schema.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = mkdtempSync(path.join(HERE, ".diff-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const HOST = `
import type { StepApi } from "openworkflow";
export interface Ctx {
  /** @openworkflow-step kind=agent name=0 renamedFrom=1.renamedFrom */
  agent(name: string, opts?: { renamedFrom?: string }): Promise<string>;
  /** @openworkflow-step kind=bash name=0 renamedFrom=2.renamedFrom */
  bash(name: string, command: string, opts?: { renamedFrom?: string }): Promise<string>;
  /** @openworkflow-step kind=approval name=0 recorded="approval:{name}" */
  approval(gate: string): Promise<boolean>;
}
export declare function ctxOf(step: StepApi): Ctx;
`;

let counter = 0;
/** Extract the workflow whose body is `body` (statements over `ctx`). */
function graph(body: string, version = "1"): WorkflowGraph {
  const dir = path.join(TMP, String(counter++));
  mkdirSync(dir);
  writeFileSync(path.join(dir, "host.ts"), HOST);
  const file = path.join(dir, "wf.ts");
  writeFileSync(
    file,
    `import { defineWorkflow } from "openworkflow";
import { ctxOf } from "./host.js";
export const wf = defineWorkflow({ name: "build", version: "${version}" }, async ({ input, step }) => {
  const ctx = ctxOf(step);
  ${body}
});
`,
  );
  const doc = extract({ files: [file], root: dir });
  expect(doc.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  const [wf] = doc.workflows;
  if (!wf) {
    throw new Error("no workflow extracted");
  }
  return wf;
}

const PARK = { parkKinds: ["approval"] };

const BASE = `
  await ctx.agent("architect");
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`;

describe("diffWorkflows", () => {
  it("is unchanged when only layout moves", () => {
    const before = graph(BASE);
    const after = graph(`\n\n  // a comment\n${BASE}`);
    expect(diffWorkflows(before, after, PARK)).toMatchObject({
      verdict: "unchanged",
      changes: [],
      parkPoints: {
        before: ["approval:post_architect"],
        after: ["approval:post_architect"],
      },
    });
  });

  it("fails when a step that can run before a park point is removed, and names the fix", () => {
    const before = graph(BASE);
    const after = graph(`
  await ctx.agent("planner");
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`);
    const diff = diffWorkflows(before, after, PARK);
    expect(diff.verdict).toBe("fail");
    const removed = diff.changes.find((c) => c.type === "removed");
    expect(removed).toMatchObject({
      step: "architect",
      severity: "fail",
      parkPoints: ["approval:post_architect"],
    });
    expect(removed?.message).toContain("Add renamedFrom");
    expect(diff.changes.find((c) => c.type === "added")).toMatchObject({
      step: "planner",
      severity: "warn",
    });
  });

  it("accepts the same rename when the new step carries renamedFrom", () => {
    const before = graph(BASE);
    const after = graph(`
  await ctx.agent("planner", { renamedFrom: "architect" });
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`);
    const diff = diffWorkflows(before, after, PARK);
    expect(diff.changes).toEqual([
      expect.objectContaining({
        type: "renamed",
        step: "planner",
        from: "architect",
        severity: "info",
      }),
    ]);
    // the pre-park flow differs only by the renamed step: no flow warning either
    expect(diff.verdict).toBe("changed");
  });

  it("only reports a step removed after every park point", () => {
    const before = graph(BASE);
    const after = graph(`
  await ctx.agent("architect");
  if (await ctx.approval("post_architect")) {
    await ctx.agent("builder");
  }
`);
    const diff = diffWorkflows(before, after, PARK);
    expect(diff.verdict).toBe("changed");
    expect(diff.changes.map((c) => [c.type, c.step, c.severity])).toEqual([
      ["removed", "executor", "info"],
      ["added", "builder", "info"],
    ]);
  });

  it("fails when the park point itself is renamed", () => {
    const diff = diffWorkflows(
      graph(BASE),
      graph(BASE.replace("post_architect", "plan_review")),
      PARK,
    );
    expect(diff.verdict).toBe("fail");
    expect(diff.changes.find((c) => c.type === "removed")?.step).toBe(
      "approval:post_architect",
    );
  });

  it("fails when a step before a park point changes kind", () => {
    const after = graph(`
  await ctx.bash("architect", "make plan");
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`);
    const diff = diffWorkflows(graph(BASE), after, PARK);
    expect(diff.verdict).toBe("fail");
    expect(diff.changes[0]).toMatchObject({
      type: "kind-changed",
      step: "architect",
      kinds: { before: ["agent"], after: ["bash"] },
    });
  });

  it("warns when the flow before a park point changes with no step added or removed", () => {
    const after = graph(`
  if (input) {
    await ctx.agent("architect");
  }
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`);
    const diff = diffWorkflows(graph(BASE), after, PARK);
    expect(diff.verdict).toBe("warn");
    expect(diff.changes).toEqual([
      expect.objectContaining({
        type: "flow-changed",
        severity: "warn",
        parkPoints: ["approval:post_architect"],
      }),
    ]);
  });

  it("never warns or fails for a workflow with no park point", () => {
    const before = graph(`await ctx.agent("triage");`);
    const after = graph(`await ctx.bash("label", "gh issue edit");`);
    const diff = diffWorkflows(before, after);
    expect(diff.verdict).toBe("changed");
    expect(diff.changes.every((c) => c.severity === "info")).toBe(true);
    expect(diff.parkPoints).toEqual({ before: [], after: [] });
  });

  it("treats OpenWorkflow's own sleep and waitForSignal as park points by default", () => {
    const before = graph(`
  await ctx.agent("plan");
  await step.sleep("cool-off", "1h");
`);
    const after = graph(`await step.sleep("cool-off", "1h");`);
    const diff = diffWorkflows(before, after);
    expect(diff.verdict).toBe("fail");
    expect(diff.changes[0]).toMatchObject({
      type: "removed",
      step: "plan",
      parkPoints: ["cool-off"],
    });
  });

  it("notes a version change", () => {
    const diff = diffWorkflows(graph(BASE, "1"), graph(BASE, "2"), PARK);
    expect(diff.changes).toEqual([
      expect.objectContaining({ type: "version-changed", severity: "info" }),
    ]);
  });

  it("ignores a renamedFrom known only by its type", () => {
    const after = graph(`
  const opts: { renamedFrom?: string } = {};
  await ctx.agent("planner", opts);
  if (await ctx.approval("post_architect")) {
    await ctx.agent("executor");
  }
`);
    const planner = after.graph.nodes.find((n) => n.name?.text === "planner");
    expect(planner?.renamedFrom).toBeUndefined();
    expect(diffWorkflows(graph(BASE), after, PARK).verdict).toBe("fail");
  });
});

describe("diffToMarkdown", () => {
  it("is one quiet line when nothing before a park point changed", () => {
    const before = graph(BASE);
    expect(
      diffToMarkdown(diffWorkflows(before, before, PARK), before, before),
    ).toBe("**build**: flow unchanged\n");
  });

  it("lists the changes and draws both graphs on a fail", () => {
    const before = graph(BASE);
    const after = graph(BASE.replace('"architect"', '"planner"'));
    const md = diffToMarkdown(
      diffWorkflows(before, after, PARK),
      before,
      after,
    );
    expect(md).toContain("### ❌ build: fail");
    expect(md).toContain("**fail** step `architect` removed");
    expect(md.match(/```mermaid/g)).toHaveLength(2);
  });
});
