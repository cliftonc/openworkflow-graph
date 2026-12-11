import { defineWorkflow } from "openworkflow";

export const tryCatch = defineWorkflow<{ orderId: string }, string>(
  { name: "try-catch" },
  async ({ input, step }) => {
    try {
      await step.run({ name: "charge" }, () => input.orderId);
      const stock = await step.run({ name: "reserve" }, () => 0);
      if (stock === 0) {
        throw new Error("out of stock");
      }
    } catch (error) {
      await step.run({ name: "refund" }, () => String(error));
      return "refunded";
    } finally {
      await step.run({ name: "release-lock" }, () => undefined);
    }

    try {
      await step.run({ name: "ship" }, () => undefined);
    } finally {
      await step.run({ name: "audit" }, () => undefined);
    }
    return "shipped";
  },
);
