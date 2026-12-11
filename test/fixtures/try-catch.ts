import type { StepApi } from "./lib/types.js";
import { defineWorkflow } from "openworkflow";

/** A helper that always releases what it holds: no catch, just cleanup. */
async function withLock(step: StepApi, key: string): Promise<void> {
  await step.run({ name: `lock:${key}` }, () => undefined);
  try {
    await step.run({ name: `work:${key}` }, () => undefined);
  } finally {
    await step.run({ name: `unlock:${key}` }, () => undefined);
  }
}

export const tryCatch = defineWorkflow<
  { orderId: string; strict: boolean },
  string
>({ name: "try-catch" }, async ({ input, step }) => {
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

  try {
    await withLock(step, "inventory");
  } catch {
    await step.run({ name: "alert" }, () => undefined);
  }

  try {
    if (input.strict) {
      throw new Error("strict mode");
    }
  } finally {
    await step.run({ name: "flush" }, () => undefined);
  }
  return "shipped";
});
