import type { StepApi } from "./lib/types.js";
import { defineWorkflow } from "openworkflow";

/** A host's workflow context: steps behind an interface. */
interface HostContext {
  /**
   * Run an agent phase.
   * @openworkflow-step kind=agent name=0
   */
  agent(phase: string, prompt: string): Promise<string>;
  /** @openworkflow-step kind=approval name=0.gate */
  approval(options: { gate: string; message: string }): Promise<boolean>;
  /** @openworkflow-step kind=bash name=0 */
  bash: (name: string, command: string) => Promise<number>;
  /** Not a step. */
  log(message: string): void;
}

declare function createHost(step: StepApi): HostContext;

export const hosted = defineWorkflow<{ issue: number }, void>(
  { name: "hosted" },
  async ({ input, step }) => {
    const ctx = createHost(step);
    ctx.log("starting");
    const plan = await ctx.agent("plan", `issue ${String(input.issue)}`);
    if (await ctx.approval({ gate: "plan-approval", message: plan })) {
      await ctx.bash(`build:${String(input.issue)}`, "npm run build");
      await ctx.agent("implement", plan);
    }
  },
);

/** A host's own workflow shape: `run` receives the host context. */
interface HostWorkflow {
  name: string;
  version: string;
  run(ctx: HostContext): Promise<void>;
}

/** @openworkflow-workflow spec=0 fn=0.run */
declare function defineHostWorkflow(def: HostWorkflow): HostWorkflow;

export const hostDefined = defineHostWorkflow({
  name: "host-defined",
  version: "4",
  async run(ctx) {
    const plan = await ctx.agent("plan", "triage");
    for (let i = 0; i < 3; i++) {
      await ctx.bash(`fix:${String(i)}`, plan);
    }
  },
});
