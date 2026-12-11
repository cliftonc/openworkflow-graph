import type { StepApi } from "./lib/types.js";
import { defineWorkflow } from "openworkflow";

declare function runPlugin(step: StepApi): Promise<void>;
declare function schedule(fn: () => Promise<unknown>): Promise<void>;

export const opaque = defineWorkflow<{ method: "run" }, void>(
  { name: "opaque" },
  async ({ step }) => {
    await step.run({ name: "before" }, () => undefined);
    // the step API escapes into code we can't see
    await runPlugin(step);
    // a callback with steps handed to an unknown scheduler
    await schedule(() => step.run({ name: "scheduled" }, () => undefined));
    // a promise chain
    await step
      .run({ name: "first" }, () => 1)
      .then(() => step.run({ name: "second" }, () => 2));
    await step.run({ name: "after" }, () => undefined);
  },
);
