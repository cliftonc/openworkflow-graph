import { OpenWorkflow, defineWorkflow, defineWorkflowSpec } from "openworkflow";

declare const ow: OpenWorkflow;

export const report = defineWorkflow(
  { name: "generate-report" },
  async ({ step }) => {
    await step.run({ name: "render" }, () => undefined);
  },
);

const billingSpec = defineWorkflowSpec<{ orderId: string }, void>({
  name: "billing",
});

const order = ow.defineWorkflow<{ orderId: string }, void>(
  { name: "process-order" },
  async ({ input, step }) => {
    await step.runWorkflow(billingSpec, { orderId: input.orderId });
    await step.runWorkflow(report.spec, undefined, {
      name: "report-step",
      timeout: "5m",
    });
    await step.runWorkflow({ name: "external-audit" });
  },
);

export const workflows: unknown[] = [order];
