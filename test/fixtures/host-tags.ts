import { createHost } from "./lib/host.js";
import { defineWorkflow } from "openworkflow";

export const hostTags = defineWorkflow<{ files: string[] }, void>(
  { name: "host-tags" },
  async ({ input, step }) => {
    const ctx = createHost(step);
    // fn=1: the callback's steps are drawn nested inside the phase
    await ctx.phase("setup", async () => {
      await ctx.bash("install", "npm ci");
      await ctx.bash("build", "npm run build");
    });
    // @openworkflow-parallel: fork, the callback once, join
    await ctx.parallel(input.files, { max: 3 }, async (file) => {
      const verdict = await ctx.agent(`scan:${file}`, "scan");
      if (verdict === "bad") {
        await ctx.notify("security", verdict);
      }
    });
    // no steps in the callback: plain code
    await ctx.parallel(input.files, { max: 3 }, async (file) => file.length);
    // recorded="notify:{name}" and a fixed recorded name
    await ctx.notify("done", "ok");
    await ctx.checkpoint();
    // @openworkflow-inline: no node of its own, the callback's steps in place
    await ctx.session("review", { model: "m" }, async (s) => {
      await s.agent("site", "review");
    });
    // a callback the tag doesn't follow stays visible as opaque
    await ctx.retry("flaky", async () => {
      await ctx.bash("flaky", "npm test");
    });
  },
);
