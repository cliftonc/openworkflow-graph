import { type Scenario, Script } from "./sim.ts";

const SKUS = ["reserve:sku-104", "reserve:sku-221", "reserve:sku-387"];
const FILES = [
  "scan:src/api.ts",
  "scan:src/db.ts",
  "scan:src/auth.ts",
  "scan:test/auth.test.ts",
];
const SUITES = (env: string) =>
  ["api", "web", "billing"].map((s) => `smoke:${env}:${s}`);

const SITES = [
  "auth",
  "billing",
  "checkout",
  "db",
  "email",
  "export",
  "jobs",
  "search",
  "sessions",
  "uploads",
];
const lane = (site: string) => `site-review_branch_${site}`;

/** The pipeline up to the fan-out. */
function prepare(script: Script): Script {
  return script
    .step("notify:prepare:start", 0.5)
    .step("prepare:status", 1)
    .step("notify:prepare:done", 0.5)
    .step("units", 2)
    .step("survey-units", 4)
    .step("units-ingest", 1)
    .step("site-plan", 2)
    .step("site-review:manifest", 1)
    .step("notify:site-review:start", 0.5);
}

/** The pipeline after the fan-out. */
function post(script: Script): Script {
  return script
    .step("merge", 2)
    .step("notify:post:start", 0.5)
    .step("post:status", 1)
    .step("notify:post:done", 0.5)
    .step("post-review:plan", 1)
    .step("post-review:publish", 2)
    .step("post-review:ledger", 1);
}

export const SCENARIOS: Record<string, Scenario[]> = {
  "agent-site-review": [
    {
      id: "lanes",
      label: "Ten lanes, one retried",
      blurb:
        "Ten agent lanes review the PR's sites in parallel. One comes back soft and is retried; two fail their gate and are re-run. Each lane is its own box inside the step: click one to pick that run.",
      workflow: "pr-site-review",
      hostKinds: true,
      events: (() => {
        const s = prepare(new Script());
        SITES.forEach((site, i) =>
          s.start(lane(site), "function", i === 0 ? 1 : 0.3),
        );
        for (const site of SITES) {
          if (site === "search") s.fail(lane(site), "empty reply", 2);
          else s.done(lane(site), 2);
        }
        s.step(`${lane("search")}_retry`, 4);
        for (const site of SITES) {
          const check = `${lane(site)}_check`;
          s.start(check, "function", 0.2);
          if (site === "db" || site === "uploads")
            s.fail(check, "gate: 2 findings unproven", 1);
          else s.done(check, 0.6);
        }
        s.start(`${lane("db")}_regate`, "function", 1).start(
          `${lane("uploads")}_regate`,
          "function",
          0.3,
        );
        s.done(`${lane("db")}_regate`, 3).done(`${lane("uploads")}_regate`, 1);
        s.step(`${lane("db")}_recheck`, 1).step(
          `${lane("uploads")}_recheck`,
          1,
        );
        return post(s).run("completed").events;
      })(),
    },
    {
      id: "running",
      label: "Lanes still running",
      blurb:
        "Mid fan-out: some lanes have finished, the rest are still running. The boxes show each lane's own status.",
      workflow: "pr-site-review",
      hostKinds: true,
      events: (() => {
        const s = prepare(new Script());
        SITES.forEach((site, i) =>
          s.start(lane(site), "function", i === 0 ? 1 : 0.3),
        );
        for (const site of SITES.slice(0, 6)) s.done(lane(site), 2);
        return s.events;
      })(),
    },
  ],

  "fulfil-order": [
    {
      id: "happy",
      label: "Standard delivery",
      blurb:
        "Pays, reserves stock in parallel, sleeps through the 3-day cooling-off window, then parks until the courier signals delivery.",
      workflow: "fulfil-order",
      events: new Script()
        .start("charge-card", "workflow", 1, { child: "run_7f3a" })
        .done("charge-card", 4)
        .fanOut(SKUS)
        .step("ship", 5)
        .sleep("cooling-off", 3 * 86_400)
        .waitFor("delivered", "delivery", 2 * 86_400)
        .step("email:review", 1)
        .run("completed").events,
    },
    {
      id: "retry",
      label: "Carrier outage, retried",
      blurb:
        "The carrier API returns 503. OpenWorkflow backs off and retries the step until it goes through.",
      workflow: "fulfil-order",
      events: new Script()
        .start("charge-card", "workflow", 1, { child: "run_91bc" })
        .done("charge-card", 4)
        .fanOut(SKUS)
        .start("ship")
        .fail("ship", "carrier API 503")
        .start("ship", "function", 10)
        .fail("ship", "carrier API 503")
        .start("ship", "function", 30)
        .done("ship", 4)
        .sleep("cooling-off", 3 * 86_400)
        .waitFor("delivered", "delivery", 0, false).events,
    },
    {
      id: "fail",
      label: "Shipping gives up",
      blurb:
        "Every retry fails, the catch block signals the support team, and the run fails.",
      workflow: "fulfil-order",
      events: new Script()
        .start("charge-card", "workflow", 1, { child: "run_c0de" })
        .done("charge-card", 4)
        .fanOut(SKUS, { "reserve:sku-221": "warehouse timeout" })
        .start("reserve:sku-221", "function", 5)
        .done("reserve:sku-221", 2)
        .start("ship")
        .fail("ship", "address undeliverable")
        .start("ship", "function", 10)
        .fail("ship", "address undeliverable")
        .start("shipping-failed", "signal-send")
        .done("shipping-failed", 1)
        .run("failed", "shipping failed").events,
    },
    {
      id: "declined",
      label: "Card declined",
      blurb:
        "The child payment workflow returns false; the order emails the customer and stops early.",
      workflow: "fulfil-order",
      events: new Script()
        .start("charge-card", "workflow", 1, { child: "run_dec1" })
        .done("charge-card", 4)
        .step("email:declined", 1)
        .run("completed").events,
    },
  ],
  "agent-pr-review": [
    {
      id: "fixes",
      label: "Two fix cycles",
      blurb:
        "Agents scan files in parallel, the reviewer asks for changes twice, then a maintainer approves the merge.",
      workflow: "pr-review",
      hostKinds: true,
      events: new Script()
        .step("survey", 6)
        .fanOut(FILES)
        .step("reviewer", 8)
        .step("reviewer:fix:1", 12)
        .step("test:1", 6)
        .step("reviewer:recheck", 5)
        .step("reviewer:fix:2", 9)
        .step("test:2", 6)
        .step("reviewer:recheck:1", 5)
        .waitFor("merge-approval", "approval:merge", 3600)
        .step("merge", 2)
        .step("notify:team", 1)
        .run("completed").events,
    },
    {
      id: "parked",
      label: "Waiting on a human",
      blurb:
        "The review passes first time and the run parks on the merge approval gate — costing nothing while it waits.",
      workflow: "pr-review",
      hostKinds: true,
      events: new Script()
        .step("survey", 6)
        .fanOut(FILES.slice(0, 3))
        .step("reviewer", 8)
        .waitFor("merge-approval", "approval:merge", 0, false).events,
    },
    {
      id: "flaky",
      label: "Flaky agent, retried",
      blurb:
        "One scan agent hits a rate limit mid fan-out; the fan-out node shows it retrying while siblings finish.",
      workflow: "pr-review",
      hostKinds: true,
      events: new Script()
        .step("survey", 6)
        .fanOut(FILES, { "scan:src/db.ts": "429 rate limited" })
        .start("scan:src/db.ts", "function", 20)
        .done("scan:src/db.ts", 4)
        .step("reviewer", 8)
        .waitFor("merge-approval", "approval:merge", 0, false).events,
    },
  ],
  "deploy-pipeline": [
    {
      id: "prod",
      label: "Staging → production",
      blurb:
        "Polls the rollout with backoff sleeps, smoke-tests in parallel, then parks for a release approval before production.",
      workflow: "deploy",
      events: new Script()
        .step("build", 40)
        .step("deploy:staging", 5)
        .step("status:staging", 1)
        .sleep("backoff:staging", 30)
        .step("status:staging:1", 1)
        .fanOut(SUITES("staging"))
        .waitFor("approve:production", "release-approved", 1800)
        .step("deploy:production", 5)
        .step("status:production", 1)
        .fanOut(SUITES("production"))
        .run("completed").events,
    },
    {
      id: "rollback",
      label: "Smoke test fails → rollback",
      blurb:
        "The billing suite fails on staging; the catch block rolls staging back and rethrows.",
      workflow: "deploy",
      events: new Script()
        .step("build", 40)
        .step("deploy:staging", 5)
        .step("status:staging", 1)
        .fanOut(SUITES("staging"), {
          "smoke:staging:billing": "expected 200, got 502",
        })
        .step("rollback:staging", 8)
        .run("failed", "staging unhealthy").events,
    },
  ],
  "nightly-sync": [
    {
      id: "sync",
      label: "Three sources",
      blurb:
        "Nested loops page through each source; the switch picks the reader; finally always unlocks.",
      workflow: "nightly-sync",
      events: new Script()
        .step("lock", 1)
        .step("pages:postgres", 2)
        .step("dump:0", 4)
        .step("dump:1", 4)
        .step("dump:2", 4)
        .step("pages:s3", 2)
        .step("list:0", 3)
        .step("list:1", 3)
        .step("pages:api", 2)
        .start("fetch:0")
        .fail("fetch:0", "socket hang up")
        .start("fetch:0", "function", 5)
        .done("fetch:0", 3)
        .step("report", 1)
        .step("unlock", 1)
        .run("completed").events,
    },
  ],
  "opaque-gaps": [
    {
      id: "gaps",
      label: "Names it can't place",
      blurb:
        "Steps recorded inside the hidden helper and the scheduler callback have no node to land on — they show up as unmatched.",
      workflow: "importer",
      events: new Script()
        .step("prepare", 1)
        .step("fetch", 3)
        .step("warm-cache", 2)
        .step("csv-import", 5)
        .step("finish", 1)
        .run("completed").events,
    },
  ],
};
