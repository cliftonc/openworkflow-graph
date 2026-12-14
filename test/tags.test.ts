import {
  parseInlineTag,
  parseParallelTag,
  parseStepTag,
  parseWorkflowTag,
} from "../src/tags.js";
import { describe, expect, it } from "vitest";

describe("parseStepTag", () => {
  it("reads renamedFrom as an argument path", () => {
    expect(
      parseStepTag(
        "/** @openworkflow-step kind=agent name=0 renamedFrom=1.renamedFrom */",
      ),
    ).toEqual({
      kind: "agent",
      nameArgument: 0,
      namePath: [],
      renamedFromArgument: 1,
      renamedFromPath: ["renamedFrom"],
    });
    expect(parseStepTag("/** @openworkflow-step renamedFrom=x */")).toEqual({
      kind: "step",
      namePath: [],
    });
  });

  it.each([
    [
      "/** @openworkflow-step kind=agent name=0 */",
      { kind: "agent", nameArgument: 0, namePath: [] },
    ],
    [
      "/**\n * Approve.\n * @openworkflow-step kind=approval name=1.gate.id\n */",
      { kind: "approval", nameArgument: 1, namePath: ["gate", "id"] },
    ],
    ["// @openworkflow-step kind=bash", { kind: "bash", namePath: [] }],
    ["/** @openworkflow-step */", { kind: "step", namePath: [] }],
    ["/** @openworkflow-step kind=x name=-1 */", { kind: "x", namePath: [] }],
    [
      '/** @openworkflow-step kind=notify name=0 recorded="notify:{name}" */',
      {
        kind: "notify",
        nameArgument: 0,
        namePath: [],
        recorded: "notify:{name}",
      },
    ],
    [
      "/** @openworkflow-step kind=n name=0 recorded='a b:{name}' fn=2 */",
      {
        kind: "n",
        nameArgument: 0,
        namePath: [],
        recorded: "a b:{name}",
        callbackArgument: 2,
      },
    ],
    [
      "/** @openworkflow-step kind=phase name=0 fn=1 */",
      { kind: "phase", nameArgument: 0, namePath: [], callbackArgument: 1 },
    ],
    ["/** @openworkflow-step kind=x fn=x */", { kind: "x", namePath: [] }],
  ])("%s", (comment, expected) => {
    expect(parseStepTag(comment)).toEqual(expected);
  });

  it("ignores other tags", () => {
    expect(parseStepTag("/** @openworkflow-steps kind=x */")).toBeUndefined();
    expect(parseStepTag("/** @param x */")).toBeUndefined();
  });
});

describe("parseParallelTag", () => {
  it.each([
    [
      "/** @openworkflow-parallel items=0 fn=2 */",
      { itemsArgument: 0, callbackArgument: 2 },
    ],
    [
      "/** @openworkflow-parallel */",
      { itemsArgument: 0, callbackArgument: 1 },
    ],
    [
      "/** @openworkflow-parallel items=1 fn=bad */",
      { itemsArgument: 1, callbackArgument: 1 },
    ],
  ])("%s", (comment, expected) => {
    expect(parseParallelTag(comment)).toEqual(expected);
  });

  it("isn't a step tag", () => {
    expect(parseStepTag("/** @openworkflow-parallel */")).toBeUndefined();
    expect(parseParallelTag("/** @openworkflow-step */")).toBeUndefined();
  });
});

describe("parseWorkflowTag", () => {
  it.each([
    ["/** @openworkflow-workflow */", { spec: ["0"], fn: ["1"] }],
    [
      "/** @openworkflow-workflow spec=0 fn=0.run */",
      { spec: ["0"], fn: ["0", "run"] },
    ],
    ["/** @openworkflow-workflow fn=bad */", { spec: ["0"], fn: ["1"] }],
  ])("%s", (comment, expected) => {
    expect(parseWorkflowTag(comment)).toEqual(expected);
  });
});

describe("parseInlineTag", () => {
  it("reads fn, defaulting to 1", () => {
    expect(parseInlineTag("/** @openworkflow-inline fn=2 */")).toEqual({
      callbackArgument: 2,
    });
    expect(parseInlineTag("/** @openworkflow-inline */")).toEqual({
      callbackArgument: 1,
    });
    expect(parseInlineTag("/** @openworkflow-inlined */")).toBeUndefined();
  });
});
