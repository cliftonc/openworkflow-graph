/**
 * A coding-agent host. Its workflows never touch `step` directly: they call
 * an `AgentContext` whose methods are tagged, so each call is a graph node.
 */
interface AgentContext {
  /** @openworkflow-step kind=agent name=0 */
  agent(phase: string, prompt: string): Promise<string>;

  /** @openworkflow-step kind=bash name=0 */
  bash(name: string, command: string): Promise<number>;

  /** @openworkflow-step kind=approval name=0.gate */
  approval(options: { gate: string; message: string }): Promise<boolean>;

  /** @openworkflow-step kind=notify name=0 recorded="notify:{name}" */
  notify(channel: string, text: string): Promise<void>;

  /** @openworkflow-parallel items=0 fn=2 */
  parallel<T, R>(
    items: readonly T[],
    options: { max: number },
    fn: (item: T) => Promise<R>,
  ): Promise<R[]>;
}

/** @openworkflow-workflow spec=0 fn=0.run */
declare function defineAgentWorkflow(definition: {
  name: string;
  version: string;
  run(ctx: AgentContext): Promise<void>;
}): unknown;

/** Review, then fix and re-check up to three times. */
async function reviewLoop(
  ctx: AgentContext,
  opts: { name: string; maxCycles?: number },
): Promise<boolean> {
  let verdict = await ctx.agent(opts.name, "review the diff");
  for (let cycle = 1; cycle <= (opts.maxCycles ?? 3); cycle++) {
    if (verdict === "approve") {
      return true;
    }
    await ctx.agent(`${opts.name}:fix:${cycle}`, `address: ${verdict}`);
    await ctx.bash(`test:${cycle}`, "npm test");
    verdict = await ctx.agent(`${opts.name}:recheck`, "re-review");
  }
  return false;
}

export const prReview = defineAgentWorkflow({
  name: "pr-review",
  version: "7",
  async run(ctx) {
    const files = await ctx.agent("survey", "list the files worth reviewing");
    await ctx.parallel(files.split("\n"), { max: 4 }, async (file) => {
      await ctx.agent(`scan:${file}`, "look for bugs in this file");
    });

    if (!(await reviewLoop(ctx, { name: "reviewer" }))) {
      await ctx.notify("maintainers", "review loop gave up — needs a human");
      return;
    }

    const ok = await ctx.approval({
      gate: "merge-approval",
      message: "All checks green. Merge?",
    });
    if (ok) {
      await ctx.bash("merge", "gh pr merge --squash");
      await ctx.notify("team", "merged");
    }
  },
});
