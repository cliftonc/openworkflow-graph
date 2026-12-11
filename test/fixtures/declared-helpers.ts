import { type HostCtx, createHost } from "./lib/host.js";
import { publishRelease } from "./lib/prebuilt.js";
import { defineWorkflow } from "openworkflow";

/** A helper whose body the extractor can't see. */
declare function lint(ctx: HostCtx): Promise<void>;
/** Plain code: no host context, so it isn't drawn. */
declare function slug(text: string): string;

export const declaredHelpers = defineWorkflow<{ tag: string }, void>(
  { name: "declared-helpers" },
  async ({ input, step }) => {
    const ctx = createHost(step);
    await ctx.agent("plan", slug(input.tag));
    await lint(ctx);
    await publishRelease(ctx, input.tag);
    await ctx.agent("summarise", input.tag);
  },
);
