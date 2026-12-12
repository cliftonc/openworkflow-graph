import { defineWorkflow } from "openworkflow";

declare const payments: { charge(orderId: string): Promise<boolean> };
declare const warehouse: {
  reserve(sku: string): Promise<void>;
  ship(orderId: string): Promise<string>;
};
declare const email: { send(to: string, template: string): Promise<void> };

export const chargeCard = defineWorkflow<{ orderId: string }, boolean>(
  { name: "charge-card", version: "2" },
  async ({ input, step }) => {
    const ok = await step.run({ name: "authorise" }, () =>
      payments.charge(input.orderId),
    );
    if (ok) {
      await step.run({ name: "capture" }, () => payments.charge(input.orderId));
    }
    return ok;
  },
);

export const fulfilOrder = defineWorkflow<
  { orderId: string; email: string; skus: string[]; express: boolean },
  string
>({ name: "fulfil-order", version: "3" }, async ({ input, step }) => {
  const paid = await step.runWorkflow(chargeCard.spec, input);
  if (!paid) {
    await step.run({ name: "email:declined" }, () =>
      email.send(input.email, "declined"),
    );
    return "payment-failed";
  }

  await Promise.all(
    input.skus.map((sku) =>
      step.run({ name: `reserve:${sku}` }, () => warehouse.reserve(sku)),
    ),
  );

  try {
    await step.run({ name: "ship" }, () => warehouse.ship(input.orderId));
  } catch {
    await step.sendSignal({ signal: "shipping-failed" });
    throw new Error("shipping failed");
  }

  if (!input.express) {
    await step.sleep("cooling-off", "3d");
  }
  await step.waitForSignal({ name: "delivered", signal: "delivery" });
  await step.run({ name: "email:review" }, () =>
    email.send(input.email, "review"),
  );
  return "delivered";
});
