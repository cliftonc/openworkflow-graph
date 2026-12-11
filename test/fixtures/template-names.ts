import { defineWorkflow } from "openworkflow";

const PREFIX = "deploy";
type Env = "staging" | "production";

declare function computeName(): string;

export const templateNames = defineWorkflow<{ n: number; env: Env }, void>(
  { name: "template-names" },
  async ({ input, step }) => {
    await step.run({ name: `fix:${String(input.n)}` }, () => undefined);
    await step.run({ name: `${PREFIX}:${input.env}` }, () => undefined);
    await step.run({ name: "note-" + String(input.n) }, () => undefined);
    await step.run({ name: input.n > 1 ? "many" : "one" }, () => undefined);
    await step.run({ name: computeName() }, () => undefined);
  },
);
