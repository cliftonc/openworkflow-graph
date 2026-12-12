import { defineWorkflow } from "openworkflow";

type Env = "staging" | "production";

declare const ci: {
  build(sha: string): Promise<string>;
  deploy(env: Env, image: string): Promise<string>;
  status(id: string): Promise<"pending" | "live" | "failed">;
  smoke(env: Env, suite: string): Promise<boolean>;
  rollback(env: Env): Promise<void>;
};

const ENVIRONMENTS: Env[] = ["staging", "production"];

export const deploy = defineWorkflow<{ sha: string }, void>(
  { name: "deploy", version: "12" },
  async ({ input, step }) => {
    const image = await step.run({ name: "build" }, () => ci.build(input.sha));

    for (const env of ENVIRONMENTS) {
      if (env === "production") {
        await step.waitForSignal({
          name: "approve:production",
          signal: "release-approved",
          timeout: "1d",
        });
      }

      const rollout = await step.run({ name: `deploy:${env}` }, () =>
        ci.deploy(env, image),
      );

      // poll until the rollout settles
      let state = await step.run({ name: `status:${env}` }, () =>
        ci.status(rollout),
      );
      while (state === "pending") {
        await step.sleep(`backoff:${env}`, "30s");
        state = await step.run({ name: `status:${env}` }, () =>
          ci.status(rollout),
        );
      }

      try {
        const results = await Promise.allSettled(
          ["api", "web", "billing"].map((suite) =>
            step.run({ name: `smoke:${env}:${suite}` }, () =>
              ci.smoke(env, suite),
            ),
          ),
        );
        if (
          state === "failed" ||
          results.some((r) => r.status === "rejected")
        ) {
          throw new Error(`${env} unhealthy`);
        }
      } catch (error) {
        await step.run({ name: `rollback:${env}` }, () => ci.rollback(env));
        throw error;
      }
    }
  },
);
