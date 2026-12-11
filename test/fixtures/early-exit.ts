import { defineWorkflow } from "openworkflow";

export const earlyExit = defineWorkflow<
  { id?: string; force: boolean },
  string
>({ name: "early-exit" }, async ({ input, step }) => {
  if (!input.id) {
    throw new Error("id is required");
  }
  const exists = await step.run({ name: "lookup" }, () => true);
  if (!exists && !input.force) {
    return "skipped";
  }
  await step.run({ name: "apply" }, () => undefined);
  return "applied";
});
