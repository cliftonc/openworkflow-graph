import type { HostCtx } from "./lib/host.js";
import { reviewLoop } from "./lib/review.js";

/** The host's own single-argument workflow definition. */
/** @openworkflow-workflow spec=0 fn=0.run */
declare function defineWorkflow(definition: {
  name: string;
  version: string;
  run(ctx: HostCtx): Promise<void>;
}): unknown;

export const prReview = defineWorkflow({
  name: "pr-review",
  version: "3",
  async run(ctx) {
    const files = await ctx.agent("survey", "list the changed files");
    await ctx.parallel(files.split("\n"), { max: 4 }, async (file) => {
      await ctx.agent(`scan:${file}`, "look for problems");
    });
    if (!(await reviewLoop(ctx, { name: "reviewer", prompt: "review" }))) {
      await ctx.notify("maintainers", "needs a human");
      return;
    }
    await ctx.bash("merge", "gh pr merge");
  },
});
