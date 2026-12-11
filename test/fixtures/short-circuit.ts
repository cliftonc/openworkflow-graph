import { defineWorkflow } from "openworkflow";

export const shortCircuit = defineWorkflow<
  { notify: boolean; cached?: string },
  string
>({ name: "short-circuit" }, async ({ input, step }) => {
  input.notify && (await step.run({ name: "notify" }, () => undefined));
  const ok =
    input.cached !== undefined ||
    (await step.run({ name: "check" }, () => true));
  const value =
    input.cached ?? (await step.run({ name: "compute" }, () => "computed"));
  return `${String(ok)}:${value}`;
});
