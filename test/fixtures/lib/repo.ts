import type { StepApi } from "./types.js";

/** Sync one repository: a helper in another file. */
export async function syncRepo(step: StepApi, repo: string): Promise<void> {
  await step.run({ name: `clone:${repo}` }, () => undefined);
  await step.run({ name: `push:${repo}` }, () => undefined);
}

export class Reviewer {
  constructor(private readonly step: StepApi) {}

  async review(pr: number): Promise<boolean> {
    const ok = await this.step.run(
      { name: `review:${String(pr)}` },
      () => true,
    );
    if (!ok) {
      await this.comment(pr);
    }
    return ok;
  }

  private async comment(pr: number): Promise<void> {
    await this.step.run({ name: "comment" }, () => pr);
  }
}

/** Plain code with no steps is not shown. */
export function slugify(text: string): string {
  return text.toLowerCase();
}

/** Recursion is cut off with an opaque node. */
export async function retryForever(step: StepApi, n: number): Promise<void> {
  await step.run({ name: "try" }, () => n);
  await retryForever(step, n + 1);
}

export async function withRetry<T>(
  attempts: number,
  fn: () => Promise<T>,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i >= attempts) throw error;
    }
  }
}
