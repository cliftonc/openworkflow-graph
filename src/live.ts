/**
 * Live run state: turn the step attempts an OpenWorkflow backend recorded
 * for a run into an overlay with a status per node. Browser-safe; import as
 * `openworkflow-graph/live`.
 */
import { pushTo } from "./collections.js";
import { matchSteps, type RecordedStep } from "./match.js";
import {
  mergeNodeStates,
  type NodeRunState,
  type NodeStatus,
  type RunInstance,
  type RunOverlay,
} from "./overlay.js";
import { pathToEnd, visitedThrough } from "./paths.js";
import type { Graph, WorkflowGraph } from "./schema.js";

/**
 * The fields of OpenWorkflow's `StepAttempt` this reads. Rows from
 * `backend.listStepAttempts()` fit as they are; dates may also be ISO strings
 * (e.g. after a JSON round trip through an API).
 */
export interface AttemptRecord {
  stepName: string;
  /** OpenWorkflow's step kind: `function`, `sleep`, `workflow`, `signal-send`, `signal-wait`. */
  kind: string;
  /** `running`, `succeeded`/`completed`, or `failed`. */
  status: string;
  stepIndex?: number | null;
  context?: unknown;
  error?: unknown;
  childWorkflowRunId?: string | null;
  startedAt?: Date | string | null;
  finishedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

/** The fields of OpenWorkflow's `WorkflowRun` this reads. */
export interface RunRecord {
  /** `pending`, `running`, `sleeping`, `succeeded`/`completed`, `failed`, `canceled`. */
  status: string;
  error?: unknown;
}

export interface LiveOverlayOptions {
  /**
   * The graph kind to prefer when matching an attempt, so a host that
   * records its own steps through `step.run` can name the tagged kind. The
   * default maps OpenWorkflow's kinds to the graph's (`function` → `run`,
   * `workflow` → `runWorkflow`, …).
   */
  kindOf?: (attempt: AttemptRecord) => string | undefined;
  /** In a multi-workflow document, the workflow the run belongs to. */
  workflow?: string;
}

const KINDS: Record<string, string> = {
  function: "run",
  sleep: "sleep",
  workflow: "runWorkflow",
  "signal-send": "sendSignal",
  "signal-wait": "waitForSignal",
};

/** Run and attempt statuses that mean success: backends differ on the word. */
const SUCCEEDED = new Set(["succeeded", "completed"]);
/** Run statuses after which nothing is retried. */
const TERMINAL = new Set([...SUCCEEDED, "failed", "canceled"]);

function iso(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return typeof value === "string" ? value : value.toISOString();
}

function time(value: Date | string | null | undefined): number {
  const text = iso(value);
  return text === undefined ? Number.POSITIVE_INFINITY : Date.parse(text);
}

/** A one-line message from a serialized error. */
export function errorMessage(error: unknown): string | undefined {
  if (error === null || error === undefined) {
    return undefined;
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error === "object" && "message" in error) {
    const { message } = error as { message: unknown };
    if (typeof message === "string") {
      return message;
    }
  }
  return JSON.stringify(error);
}

function contextField(context: unknown, field: string): string | undefined {
  if (typeof context === "object" && context !== null && field in context) {
    const value = (context as Record<string, unknown>)[field];
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

/** The status of one step name, from its attempts in order. */
function nameStatus(
  attempts: readonly AttemptRecord[],
  run: RunRecord | undefined,
): { status: NodeStatus; detail?: string } {
  const latest = attempts.at(-1);
  if (latest && SUCCEEDED.has(latest.status)) {
    return { status: "succeeded" };
  }
  if (latest?.status === "failed") {
    const message = errorMessage(latest.error);
    // a failed attempt in a run that's still going will be retried
    const status =
      run === undefined || TERMINAL.has(run.status) ? "failed" : "retrying";
    return message === undefined ? { status } : { status, detail: message };
  }
  if (run?.status === "canceled") {
    return { status: "canceled" };
  }
  if (latest?.kind === "sleep") {
    const until = contextField(latest.context, "resumeAt");
    return until === undefined
      ? { status: "sleeping" }
      : { status: "sleeping", detail: `until ${until}` };
  }
  if (latest?.kind === "signal-wait") {
    const signal = contextField(latest.context, "signal");
    return signal === undefined
      ? { status: "waiting" }
      : { status: "waiting", detail: `signal ${signal}` };
  }
  return { status: "running" };
}

/** What one step name's attempts, in order, say about its node. */
function nameState(
  attempts: readonly AttemptRecord[],
  run: RunRecord | undefined,
): NodeRunState {
  const { status, detail } = nameStatus(attempts, run);
  const state: NodeRunState = {
    status,
    attempts: attempts.length,
    runs: 1,
    succeeded: status === "succeeded" ? 1 : 0,
  };
  if (detail !== undefined) {
    state.detail = detail;
  }
  let startedAt: string | undefined;
  let finishedAt: string | undefined;
  let finished = true;
  const childRunIds: string[] = [];
  for (const attempt of attempts) {
    const started = iso(attempt.startedAt);
    if (started !== undefined && (!startedAt || started < startedAt)) {
      startedAt = started;
    }
    const ended = iso(attempt.finishedAt);
    if (ended === undefined) {
      finished = false;
    } else if (!finishedAt || ended > finishedAt) {
      finishedAt = ended;
    }
    if (typeof attempt.childWorkflowRunId === "string") {
      childRunIds.push(attempt.childWorkflowRunId);
    }
  }
  if (startedAt !== undefined) {
    state.startedAt = startedAt;
  }
  if (finished && finishedAt !== undefined) {
    state.finishedAt = finishedAt;
  }
  if (childRunIds.length > 0) {
    state.childRunIds = childRunIds;
  }
  return state;
}

/** One step name's state as the instance a node shows for it. */
function instanceOf(name: string, state: NodeRunState): RunInstance {
  const instance: RunInstance = {
    name,
    status: state.status,
    attempts: state.attempts,
  };
  if (state.detail !== undefined) instance.detail = state.detail;
  if (state.startedAt !== undefined) instance.startedAt = state.startedAt;
  if (state.finishedAt !== undefined) instance.finishedAt = state.finishedAt;
  return instance;
}

/**
 * Build a live overlay from a run's step attempts, as returned by
 * OpenWorkflow's `backend.listStepAttempts({ workflowRunId })`, and,
 * optionally, the run from `backend.getWorkflowRun()`.
 *
 * Each attempt's step name is matched to a node as in `matchSteps`. A node
 * gets a `NodeRunState`: its status (the most pressing over the step names
 * matched to it, so a fan-out with one failed item is `failed`), how many
 * attempts and distinct names it has, and a short `detail`. The path
 * between nodes is marked visited as in `overlayFromSteps`. When the run has
 * succeeded, the path from the last step to the end is marked too.
 *
 * Call it again with fresh attempts to redraw a run as it progresses.
 */
export function overlayFromAttempts(
  input: Graph | WorkflowGraph,
  attempts: readonly AttemptRecord[],
  run?: RunRecord,
  options: LiveOverlayOptions = {},
): RunOverlay {
  const graph = "graph" in input ? input.graph : input;
  const kindOf = options.kindOf ?? ((a: AttemptRecord) => KINDS[a.kind]);
  const ordered = attempts
    .map((attempt, i) => ({ attempt, i }))
    .toSorted(
      (a, b) =>
        (a.attempt.stepIndex ?? Number.POSITIVE_INFINITY) -
          (b.attempt.stepIndex ?? Number.POSITIVE_INFINITY) ||
        time(a.attempt.createdAt) - time(b.attempt.createdAt) ||
        a.i - b.i,
    )
    .map(({ attempt }) => attempt);

  // attempts per step name, names in the order they first ran
  const byName = new Map<string, AttemptRecord[]>();
  for (const attempt of ordered) {
    pushTo(byName, attempt.stepName, attempt);
  }
  const recorded: RecordedStep[] = [...byName].map(([name, list]) => {
    const kind = list[0] ? kindOf(list[0]) : undefined;
    return kind === undefined ? name : { name, kind };
  });

  const { matched } = matchSteps(graph, recorded);
  const states: Record<string, NodeRunState> = {};
  for (const match of matched) {
    const base = nameState(byName.get(match.stepName) ?? [], run);
    const own: NodeRunState = {
      ...base,
      instances: [instanceOf(match.stepName, base)],
    };
    const previous = states[match.node.id];
    states[match.node.id] = previous ? mergeNodeStates(previous, own) : own;
  }

  const reached = matched.map((m) => m.node.id);
  const visited = new Set(visitedThrough(graph, reached));
  const overlay: RunOverlay = { states };

  const last = reached.at(-1);
  const lastStatus = last === undefined ? undefined : states[last]?.status;
  if (last !== undefined && lastStatus !== undefined) {
    if (lastStatus === "sleeping" || lastStatus === "waiting") {
      overlay.parked = last;
    } else if (lastStatus === "running" || lastStatus === "retrying") {
      overlay.current = last;
    }
  }

  if (run && SUCCEEDED.has(run.status)) {
    for (const id of pathToEnd(graph, last)) {
      visited.add(id);
    }
  }
  overlay.visited = [...visited];

  if (run) {
    const message = errorMessage(run.error);
    overlay.run =
      message === undefined
        ? { status: run.status }
        : { status: run.status, error: message };
  }
  const workflow =
    options.workflow ?? ("graph" in input ? input.name : undefined);
  if (typeof workflow === "string") {
    overlay.workflow = workflow;
  }
  return overlay;
}

export { worseStatus } from "./overlay.js";
export type {
  NodeRunState,
  NodeStatus,
  RunInstance,
  RunOverlay,
  RunState,
} from "./overlay.js";
