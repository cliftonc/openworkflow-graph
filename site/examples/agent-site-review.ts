/**
 * An agent host's review pipeline, large enough that the summary has to fold
 * helpers away. The `siteReview` helper fans agent turns out over the review
 * sites, retries a lane that comes back soft and re-runs a lane whose gate
 * says no. The summary keeps it open (`keep: ["agent"]`): every agent turn
 * has a transcript worth opening, and each lane is drawn as its own box.
 */
interface AgentContext {
  /** @openworkflow-step kind=agent name=0 */
  agent(phase: string, prompt: string): Promise<{ ok: boolean; soft: boolean }>;

  /** @openworkflow-step kind=bash name=0 */
  bash(name: string, script: string): Promise<{ ok: boolean; output: string }>;

  /** @openworkflow-step kind=effect name=0 */
  effect(name: string, effect: string): Promise<void>;

  /** @openworkflow-step kind=notify name=0 recorded="notify:{name}" */
  notify(name: string, text: string): Promise<void>;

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

/** Fan the review out over its sites: one agent turn per site, gated. */
async function siteReview(ctx: AgentContext, sites: string[]): Promise<void> {
  const manifest = await ctx.bash("site-review:manifest", "read sites.json");
  if (!manifest.ok) return;
  await ctx.notify(
    "site-review:start",
    `reviewing ${String(sites.length)} sites`,
  );

  const lanes = await ctx.parallel(sites, { max: 6 }, async (site) => {
    let turn = await ctx.agent(
      `site-review_branch_${site}`,
      "review this site",
    );
    for (let attempt = 1; turn.soft && attempt <= 1; attempt++) {
      turn = await ctx.agent(`site-review_branch_${site}_retry`, "try again");
    }
    return { site, turn };
  });

  const failing: string[] = [];
  for (const lane of lanes) {
    const gate = await ctx.bash(
      `site-review_branch_${lane.site}_check`,
      "gate.sh",
    );
    if (!gate.ok) failing.push(lane.site);
  }
  if (failing.length === 0) return;

  await ctx.parallel(failing, { max: 6 }, async (site) => {
    await ctx.agent(
      `site-review_branch_${site}_regate`,
      "fix what the gate found",
    );
  });
  for (const site of failing) {
    await ctx.bash(`site-review_branch_${site}_recheck`, "gate.sh");
  }
}

/** Ask the selector to pick findings until it says it is done. */
async function selectFindings(
  ctx: AgentContext,
  rounds: number,
): Promise<void> {
  for (let i = 1; i <= rounds; i++) {
    const turn = await ctx.agent(
      `select_iter_${String(i)}`,
      "pick the findings to post",
    );
    if (!turn.ok) return;
    const check = await ctx.bash(`select_iter_${String(i)}_check`, "done.sh");
    if (check.ok) return;
    await ctx.notify(`select_iter_${String(i)}`, "another round");
  }
}

/** Status bookkeeping a reader never needs drawn. */
async function postStatus(ctx: AgentContext, phase: string): Promise<void> {
  await ctx.notify(`${phase}:start`, `${phase} started`);
  const check = await ctx.bash(`${phase}:status`, "status.sh");
  if (!check.ok) await ctx.notify(`${phase}:warn`, "status check failed");
  await ctx.notify(`${phase}:done`, `${phase} finished`);
}

/** Survey the change, review it site by site, merge what the lanes found. */
async function evidencePipeline(ctx: AgentContext): Promise<boolean> {
  const units = await ctx.bash("units", "list units");
  if (!units.ok) return false;
  await ctx.effect("survey-units", "pr-review:survey-units");
  await ctx.bash("units-ingest", "ingest replies");
  const plan = await ctx.bash("site-plan", "plan the sites");
  if (!plan.ok) return false;

  await siteReview(ctx, plan.output.split("\n"));

  const merged = await ctx.bash("merge", "merge findings");
  if (!merged.ok) await selectFindings(ctx, 3);
  return true;
}

export const siteReviewPipeline = defineAgentWorkflow({
  name: "pr-site-review",
  version: "1",
  async run(ctx) {
    await postStatus(ctx, "prepare");
    if (!(await evidencePipeline(ctx))) return;
    await postStatus(ctx, "post");
    await ctx.effect("post-review:plan", "post-review:plan");
    await ctx.effect("post-review:publish", "post-review:publish");
    await ctx.effect("post-review:ledger", "post-review:ledger");
  },
});
