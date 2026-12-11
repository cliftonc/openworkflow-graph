import { defineWorkflow } from "openworkflow";

declare function classify(text: string): "bug" | "feature" | "question";

export const triage = defineWorkflow<{ text: string; urgent: boolean }, void>(
  { name: "triage" },
  async ({ input, step }) => {
    if (input.urgent) {
      await step.run({ name: "page-oncall" }, () => undefined);
    } else if (input.text.length > 1000) {
      await step.run({ name: "summarise" }, () => undefined);
    } else {
      await step.run({ name: "queue" }, () => undefined);
    }

    // no steps: not part of the graph
    if (input.text === "") {
      console.log("empty");
    }

    switch (classify(input.text)) {
      case "bug":
        await step.run({ name: "label-bug" }, () => undefined);
        break;
      case "feature":
        await step.run({ name: "label-feature" }, () => undefined);
        break;
      default:
        await step.run({ name: "label-question" }, () => undefined);
    }
  },
);
