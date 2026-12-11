import { defineWorkflow } from "openworkflow";

export const ternary = defineWorkflow<{ draft: boolean }, string>(
  { name: "ternary" },
  async ({ input, step }) => {
    const result = input.draft
      ? await step.run({ name: "save-draft" }, () => "draft")
      : await step.run({ name: "publish" }, () => "published");
    await step.run({ name: "notify" }, () => undefined);
    return result;
  },
);
