import { createHost } from "./lib/host.js";
import { announce, iterate, reviewLoop } from "./lib/review.js";
import { defineWorkflow } from "openworkflow";

const security = { name: "security", prompt: "audit" } as const;

export const boundNames = defineWorkflow<{ reviewer: string }, void>(
  { name: "bound-names" },
  async ({ input, step }) => {
    const ctx = createHost(step);
    // a literal property of an object argument
    await reviewLoop(ctx, { name: "reviewer", prompt: "review" });
    // a const object passed by reference
    await reviewLoop(ctx, security);
    // not a literal: falls back to a pattern
    await reviewLoop(ctx, { name: input.reviewer, prompt: "review" });
    // destructuring with a default, and a positional argument
    await iterate(ctx, { name: "ci" });
    await announce(ctx, "releases", { tone: { level: "loud" } });
  },
);
