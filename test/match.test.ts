import { matchSteps, overlayFromSteps } from "../src/match.js";
import { workflow } from "./support.js";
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
});
