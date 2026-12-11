import { defineWorkflow } from "openworkflow";

declare const payments: { charge(id: string): Promise<boolean> };

export const chargeCard = defineWorkflow<{ orderId: string }, boolean>(
  { name: "charge-card" },
  async ({ input, step }) =>
    step.run({ name: "charge" }, () => payments.charge(input.orderId)),
);

export const fulfilOrder = defineWorkflow<
  { orderId: string; items: string[]; express: boolean },
  string
>({ name: "fulfil-order", version: "3" }, async ({ input, step }) => {
  const paid = await step.runWorkflow(chargeCard.spec, input);
  if (!paid) {
    return "payment-failed";
  }
  await Promise.all(
    input.items.map((item) =>
      step.run({ name: `reserve:${item}` }, () => item),
    ),
  );
  try {
    await step.run({ name: "ship" }, () => undefined);
  } catch {
    await step.sendSignal({ signal: "shipping-failed" });
    throw new Error("shipping failed");
  }
  if (!input.express) {
    await step.sleep("wait-for-review-window", "3d");
  }
  await step.waitForSignal({ name: "delivered", signal: "delivery" });
  return "delivered";
});
