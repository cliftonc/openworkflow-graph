import { extract } from "../src/extract.js";
import type { GraphEdge, WorkflowGraph } from "../src/schema.js";
import { FIXTURES_DIR, extractAll, workflow } from "./support.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

function steps(w: WorkflowGraph): string[] {
  return w.graph.nodes
    .filter((n) => n.type === "step")
    .map((n) => `${n.kind ?? ""}:${n.name?.text ?? ""}`);
}

function edge(w: WorkflowGraph, from: string, to: string): GraphEdge[] {
  const id = (label: string) =>
    w.graph.nodes.find((n) => n.label === label || n.name?.text === label)?.id;
  return w.graph.edges.filter((e) => e.from === id(from) && e.to === id(to));
}

describe("extract", () => {
  it("finds every workflow in the fixtures, including ow.defineWorkflow", () => {
    expect(extractAll().workflows.map((w) => w.name)).toEqual([
      "welcome",
      "triage",
      "ternary",
      "short-circuit",
      "loops",
      "parallel",
      "try-catch",
      "early-exit",
      "helpers",
      "generate-report",
      "process-order",
      "hosted",
      "host-defined",
      "template-names",
      "opaque",
      "charge-card",
      "fulfil-order",
    ]);
  });

  it("reads version and every StepApi kind", () => {
    const w = workflow("sequence");
    expect(w.version).toBe("2");
    expect(steps(w)).toEqual([
      "run:fetch-user",
      "run:send-email",
      "sleep:cool-off",
      "sendSignal:user-welcomed",
      "waitForSignal:await-reply",
    ]);
  });

  it("labels if/else and switch arms with their conditions", () => {
    const w = workflow("branch");
    const labels = w.graph.edges
      .filter((e) => e.kind === "branch")
      .map((e) => e.label);
    expect(labels).toContain("input.urgent");
    expect(labels).toContain("!input.urgent");
    expect(labels).toContain('classify(input.text) === "bug"');
    expect(labels).toContain("default");
    // the `if` without steps is dropped
    expect(w.graph.nodes.filter((n) => n.type === "branch")).toHaveLength(3);
  });

  it("models short-circuit operators as branches", () => {
    const w = workflow("short-circuit");
    expect(
      w.graph.nodes.filter((n) => n.type === "branch").map((n) => n.label),
    ).toEqual(["&&", "||", "??"]);
    expect(w.graph.edges.map((e) => e.label)).toContain("input.cached == null");
  });

  it("adds back-edges labelled with the loop condition", () => {
    const w = workflow("loops");
    const backs = w.graph.edges
      .filter((e) => e.kind === "back")
      .map((e) => e.label);
    expect(backs).toEqual([
      "const file of input.files",
      'file.endsWith(".md") (continue)',
      "!green && attempt < input.max",
      "i < 3",
      "more",
    ]);
    expect(w.graph.edges.find((e) => e.label === "done (break)")?.kind).toBe(
      "exit",
    );
  });

  it("forks and joins Promise.all over arrays and maps", () => {
    const w = workflow("parallel");
    expect(
      w.graph.nodes.filter((n) => n.type === "fork").map((n) => n.label),
    ).toEqual(["Promise.all", "Promise.allSettled", "Promise.all"]);
    expect(
      w.graph.edges.find((e) => e.label === "each id of input.ids")?.kind,
    ).toBe("fork");
    expect(edge(w, "warm-cache", "prime")[0]?.kind).toBe("next");
  });

  it("draws error edges from steps in try to catch and finally", () => {
    const w = workflow("try-catch");
    expect(edge(w, "charge", "catch (error)")[0]?.kind).toBe("error");
    expect(edge(w, "reserve", "catch (error)")[0]?.kind).toBe("error");
    // an explicit throw with no catch still goes through finally and rethrows
    const flush = w.graph.nodes.find((n) => n.name?.text === "flush");
    const finallyIn = w.graph.edges.filter(
      (e) => e.to === w.graph.edges.find((f) => f.to === flush?.id)?.from,
    );
    expect(finallyIn.map((e) => e.kind).toSorted()).toEqual([
      "branch",
      "error",
    ]);
    expect(
      w.graph.nodes.filter((n) => n.type === "throw").map((n) => n.label),
    ).toEqual(["rethrow"]);
  });

  it("draws try/finally without a catch as plain cleanup", () => {
    const w = workflow("try-catch");
    // no error edge or rethrow for step failures: cleanup runs once, after
    const into = (name: string) => {
      const from = w.graph.nodes.find((n) => n.name?.text === name)?.id;
      return w.graph.edges
        .filter((e) => e.from === from)
        .map((e) => {
          const to = w.graph.nodes.find((n) => n.id === e.to);
          return `${e.kind}->${to?.type === "step" ? (to.name?.text ?? "") : (to?.type ?? "")}`;
        });
    };
    expect(into("ship")).toEqual(["next->finally"]);
    expect(into("work:*")).toEqual(["next->finally", "error->catch"]);
    // steps in a helper's try/finally still reach the caller's catch
    expect(into("unlock:*")).toEqual(["error->catch", "next->branch"]);
  });

  it("ends early returns and throws in terminal nodes", () => {
    const w = workflow("early-exit");
    expect(w.graph.nodes.filter((n) => n.type === "return")).toHaveLength(2);
    const thrown = w.graph.nodes.find((n) => n.type === "throw");
    expect(thrown?.label).toBe('throw new Error("id is required")');
    expect(w.graph.edges.some((e) => e.from === thrown?.id)).toBe(false);
  });

  it("follows helpers across files into subgraphs and guards recursion", () => {
    const w = workflow("helpers");
    expect(w.graph.subgraphs.map((s) => [s.label, s.parent ?? null])).toEqual([
      ["syncRepo()", null],
      ["Reviewer.review()", null],
      ["Reviewer.comment()", "s2"],
      ["withRetry()", null],
      ["retryForever()", null],
    ]);
    expect(w.graph.subgraphs[0]?.definition.file).toBe("lib/repo.ts");
    expect(steps(w)).toContain("run:flaky");
    expect(w.graph.nodes.find((n) => n.type === "opaque")?.reason).toBe(
      "recursive call",
    );
  });

  it("links runWorkflow to the child workflow", () => {
    const w = workflow("child-workflow", 1);
    expect(
      w.graph.nodes
        .filter((n) => n.kind === "runWorkflow")
        .map((n) => [n.label, n.workflow?.name]),
    ).toEqual([
      ["billing", "billing"],
      ["report-step", "generate-report"],
      ["external-audit", "external-audit"],
    ]);
    expect(w.graph.nodes[2]?.workflow?.span?.line).toBe(5);
  });

  it("turns calls to @openworkflow-step methods into host steps", () => {
    const w = workflow("tagged-host");
    expect(steps(w)).toEqual([
      "agent:plan",
      "approval:plan-approval",
      "bash:build:*",
      "agent:implement",
    ]);
    expect(w.stats.opaque).toBe(0);
  });

  it("finds host workflow definitions marked @openworkflow-workflow", () => {
    const w = workflow("tagged-host", 1);
    expect([w.name, w.version]).toEqual(["host-defined", "4"]);
    expect(steps(w)).toEqual(["agent:plan", "bash:fix:*"]);
    expect(w.graph.nodes.some((n) => n.type === "loop")).toBe(true);
  });

  it("turns template literals into patterns", () => {
    const w = workflow("template-names");
    expect(
      w.graph.nodes.filter((n) => n.type === "step").map((n) => n.name),
    ).toEqual([
      { type: "pattern", text: "fix:*", patterns: ["fix:*"] },
      {
        type: "pattern",
        text: "deploy:staging | deploy:production",
        patterns: ["deploy:staging", "deploy:production"],
      },
      { type: "pattern", text: "note-*", patterns: ["note-*"] },
      { type: "pattern", text: "many | one", patterns: ["many", "one"] },
      { type: "opaque", text: "computeName()", patterns: [] },
    ]);
    expect(w.stats.opaqueNames).toBe(1);
  });

  it("keeps what it can't represent as opaque nodes", () => {
    const w = workflow("opaque");
    expect(
      w.graph.nodes
        .filter((n) => n.type === "opaque")
        .map((n) => [n.span.line, n.reason]),
    ).toEqual([
      [12, "step API passed to runPlugin, which can't be followed"],
      [14, "callback with steps passed to schedule, which can't be followed"],
      [16, "callback with steps passed to ….then, which can't be followed"],
    ]);
    expect(w.stats.opaque).toBe(3);
  });

  it("reports missing files and syntax errors as diagnostics", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "owg-"));
    const broken = path.join(dir, "broken.ts");
    writeFileSync(broken, "const x = ;\n");
    const document = extract({
      files: [broken, path.join(dir, "missing.ts")],
      root: dir,
    });
    expect(document.diagnostics.map((d) => [d.level, d.message])).toEqual([
      ["error", `file not found: ${path.join(dir, "missing.ts")}`],
      ["error", "Expression expected."],
      ["warning", "no workflow definitions found"],
    ]);
  });

  it("uses a tsconfig when given one", () => {
    const document = extract({
      files: [path.join(FIXTURES_DIR, "sequence.ts")],
      tsconfig: path.join(FIXTURES_DIR, "..", "..", "tsconfig.json"),
      root: FIXTURES_DIR,
    });
    expect(document.workflows[0]?.stats.steps).toBe(5);
  });

  it("marks a step method chosen at runtime opaque", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "owg-"));
    const file = path.join(dir, "dynamic.ts");
    writeFileSync(
      file,
      `import { defineWorkflow } from "openworkflow";
export const dynamic = defineWorkflow({ name: "dynamic" }, async ({ step }) => {
  const method = "sleep";
  await step[method]("nap", "1s");
});
`,
    );
    const w = extract({ files: [file], root: dir }).workflows[0];
    expect(w?.graph.nodes.map((n) => n.reason ?? n.type)).toEqual([
      "start",
      "step method chosen at runtime",
      "end",
    ]);
  });

  it("marks unreachable step calls opaque rather than dropping them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "owg-"));
    const file = path.join(dir, "dead.ts");
    writeFileSync(
      file,
      `import { defineWorkflow } from "openworkflow";
export const dead = defineWorkflow({ name: "dead" }, async ({ step }) => {
  return 1;
  await step.run({ name: "never" }, () => 1);
});
`,
    );
    const w = extract({ files: [file], root: dir }).workflows[0];
    const opaque = w?.graph.nodes.find((n) => n.type === "opaque");
    expect(opaque?.reason).toBe("step call not reached by the flow analysis");
    expect(w?.graph.edges.some((e) => e.to === opaque?.id)).toBe(false);
  });
});
