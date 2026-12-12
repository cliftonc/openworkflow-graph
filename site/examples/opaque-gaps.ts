import { defineWorkflow, type StepApi } from "openworkflow";

// a helper from a package the extractor can only see as a .d.ts
declare function retryWithJitter(step: StepApi, name: string): Promise<void>;

// a scheduler that runs the callback somewhere the extractor can't follow
declare function onSchedule(fn: () => Promise<unknown>): Promise<void>;

declare const plugins: Record<string, () => Promise<void>>;

export const importer = defineWorkflow<{ plugin: string }, void>(
  { name: "importer", version: "1" },
  async ({ input, step }) => {
    await step.run({ name: "prepare" }, () => undefined);

    // the step API escapes into code it can't see: an opaque node
    await retryWithJitter(step, "fetch");

    // a callback with steps handed to an unknown function: an opaque node
    await onSchedule(() => step.run({ name: "warm-cache" }, () => undefined));

    // the step name is only known at runtime: drawn, but runs can't match it
    await step.run({ name: input.plugin }, () => plugins[input.plugin]?.());

    await step.run({ name: "finish" }, () => undefined);
  },
);
