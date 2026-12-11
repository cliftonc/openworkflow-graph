import { defineWorkflow } from "openworkflow";

export const loops = defineWorkflow<{ files: string[]; max: number }, number>(
  { name: "loops" },
  async ({ input, step }) => {
    for (const file of input.files) {
      if (file.endsWith(".md")) continue;
      await step.run({ name: `lint:${file}` }, () => undefined);
    }

    let attempt = 0;
    let green = false;
    while (!green && attempt < input.max) {
      attempt += 1;
      green = await step.run({ name: "test" }, () => Math.random() > 0.5);
    }

    for (let i = 0; i < 3; i++) {
      const done = await step.run({ name: "poll" }, () => i === 2);
      if (done) break;
      await step.sleep("backoff", "10s");
    }

    let more = true;
    do {
      more = await step.run({ name: "page" }, () => false);
    } while (more);

    return attempt;
  },
);
