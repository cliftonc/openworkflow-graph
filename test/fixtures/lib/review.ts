import type { HostCtx } from "./host.js";

export interface ReviewOptions {
  name: string;
  prompt: string;
  maxCycles?: number;
}

/** A library review loop: the caller picks the agent's name. */
export async function reviewLoop(
  ctx: HostCtx,
  opts: ReviewOptions,
): Promise<boolean> {
  let verdict = await ctx.agent(`${opts.name}`, opts.prompt);
  for (
    let cycle = 1;
    cycle <= (opts.maxCycles ?? 2) && verdict !== "approved";
    cycle++
  ) {
    await ctx.agent(`${opts.name}:fix:${String(cycle)}`, verdict);
    verdict = await ctx.agent(`${opts.name}:recheck`, opts.prompt);
  }
  return verdict === "approved";
}

/** Destructured options with a default. */
export async function iterate(
  ctx: HostCtx,
  { name, phase = "build" }: { name: string; phase?: string },
): Promise<void> {
  const label = `${name}:${phase}`;
  await ctx.bash(label, "make");
}

/** A positional name and a nested destructured property. */
export async function announce(
  ctx: HostCtx,
  channel: string,
  { tone: { level } }: { tone: { level: string } },
): Promise<void> {
  await ctx.agent(`${channel}/${level}`, "announce");
}
