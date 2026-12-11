import {
  Reviewer,
  retryForever,
  slugify,
  syncRepo,
  withRetry,
} from "./lib/repo.js";
import { defineWorkflow } from "openworkflow";

export const helpers = defineWorkflow<{ repos: string[]; pr: number }, void>(
  { name: "helpers" },
  async ({ input, step }) => {
    for (const repo of input.repos) {
      await syncRepo(step, slugify(repo));
    }
    const reviewer = new Reviewer(step);
    await reviewer.review(input.pr);
    await withRetry(3, () => step.run({ name: "flaky" }, () => 1));
    await retryForever(step, 0);
  },
);
