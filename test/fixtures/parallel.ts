import { defineWorkflow } from "openworkflow";

export const parallel = defineWorkflow<{ ids: string[] }, number>(
  { name: "parallel" },
  async ({ input, step }) => {
    const [a, b] = await Promise.all([
      step.run({ name: "fetch-a" }, () => 1),
      step.run({ name: "fetch-b" }, () => 2),
    ]);

    const results = await Promise.allSettled(
      input.ids.map((id) =>
        step.run({ name: `process:${id}` }, () => id.length),
      ),
    );

    await Promise.all([
      step.sleep("settle", "1m"),
      (async () => {
        await step.run({ name: "warm-cache" }, () => undefined);
        await step.run({ name: "prime" }, () => undefined);
      })(),
    ]);

    return a + b + results.length;
  },
);
