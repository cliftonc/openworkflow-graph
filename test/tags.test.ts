import { parseStepTag, parseWorkflowTag } from "../src/tags.js";
import { describe, expect, it } from "vitest";

describe("parseStepTag", () => {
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
  ])("%s", (comment, expected) => {
    expect(parseStepTag(comment)).toEqual(expected);
  });

  it("ignores other tags", () => {
    expect(parseStepTag("/** @openworkflow-steps kind=x */")).toBeUndefined();
    expect(parseStepTag("/** @param x */")).toBeUndefined();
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
