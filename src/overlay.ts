/**
 * The run overlay: what a run has done, for the renderers to draw on a
 * graph. `overlayFromSteps` (`./match`) and `overlayFromAttempts` (`./live`)
 * build one; a host can also build its own from node ids.
 */

/**
 * The live status of a node, from its step attempts. `retrying` is a failed
 * attempt in a run that will try again; `sleeping` and `waiting` are a run
 * parked on `sleep` or `waitForSignal`.
 */
export type NodeStatus =
  | "succeeded"
  | "running"
  | "retrying"
  | "failed"
  | "sleeping"
  | "waiting"
  | "canceled";

/** Which status wins when several step names share a node: lower is more pressing. */
const STATUS_RANK: Record<NodeStatus, number> = {
  failed: 0,
  retrying: 1,
  running: 2,
  waiting: 3,
  sleeping: 4,
  canceled: 5,
  succeeded: 6,
};

/** The more pressing of two statuses: failed, retrying, running, waiting, sleeping, canceled, succeeded. */
export function worseStatus(a: NodeStatus, b: NodeStatus): NodeStatus {
  return STATUS_RANK[a] <= STATUS_RANK[b] ? a : b;
}

/**
 * One step name drawn on a node: a fan-out item, a loop iteration, a retry
 * named apart. A node with several shows each as its own box, so a host can
 * open the one it wants (a transcript, a log) by its step name.
 */
export interface RunInstance {
  /** The recorded step name. */
  name: string;
  status: NodeStatus;
  /** Attempts recorded under this name. */
  attempts: number;
  /** A short note: the error, what a sleep waits until, which signal. */
  detail?: string;
  startedAt?: string;
  finishedAt?: string;
}

/** What a run's step attempts say about one node. */
export interface NodeRunState {
  status: NodeStatus;
  /** Step attempts recorded against the node, retries included. */
  attempts: number;
  /**
   * Distinct step names matched to the node: loop iterations and fan-out
   * items each record their own name.
   */
  runs: number;
  /** How many of those step names have succeeded. */
  succeeded: number;
  /** A short note: the error, what a sleep waits until, which signal. */
  detail?: string;
  /** ISO time the first attempt started. */
  startedAt?: string;
  /** ISO time the last attempt finished, once every attempt has. */
  finishedAt?: string;
  /** Child run ids of `runWorkflow` steps. */
  childRunIds?: readonly string[];
  /**
   * Each step name matched to the node, in the order they were recorded.
   * Renderers draw a box per instance when a node has more than one.
   */
  instances?: readonly RunInstance[];
}

/**
 * Combine the states of two step names drawn on one node (a fan-out's items,
 * a loop's iterations, or the steps inside a collapsed helper), `b` being
 * the later. The more pressing status wins and brings its detail; counts
 * add up; the node started with its first attempt, and has finished only
 * when both have.
 */
export function mergeNodeStates(
  a: NodeRunState,
  b: NodeRunState,
): NodeRunState {
  const status = worseStatus(a.status, b.status);
  const merged: NodeRunState = {
    status,
    attempts: a.attempts + b.attempts,
    runs: a.runs + b.runs,
    succeeded: a.succeeded + b.succeeded,
  };
  // on a tie the later detail wins
  const detail =
    (b.status === status ? b.detail : undefined) ??
    (a.status === status ? a.detail : undefined);
  if (detail !== undefined) {
    merged.detail = detail;
  }
  const startedAt =
    a.startedAt !== undefined && b.startedAt !== undefined
      ? a.startedAt < b.startedAt
        ? a.startedAt
        : b.startedAt
      : (a.startedAt ?? b.startedAt);
  if (startedAt !== undefined) {
    merged.startedAt = startedAt;
  }
  if (a.finishedAt !== undefined && b.finishedAt !== undefined) {
    merged.finishedAt =
      a.finishedAt > b.finishedAt ? a.finishedAt : b.finishedAt;
  }
  if (a.childRunIds || b.childRunIds) {
    merged.childRunIds = [...(a.childRunIds ?? []), ...(b.childRunIds ?? [])];
  }
  if (a.instances || b.instances) {
    merged.instances = [...(a.instances ?? []), ...(b.instances ?? [])];
  }
  return merged;
}

/** The run itself, as drawn on the start node. */
export interface RunState {
  status: string;
  /** The run's error message, when it failed. */
  error?: string;
}

/** What a run has done so far, for renderers to highlight. */
export interface RunOverlay {
  /** Node ids the run has passed through. */
  visited?: readonly string[];
  /** The node the run is executing now. */
  current?: string;
  /** The node the run is parked on (sleeping or waiting for a signal). */
  parked?: string;
  /** In a multi-workflow document, which workflow the ids belong to. */
  workflow?: string;
  /**
   * Live per-node status, keyed by node id. Renderers draw a node's status
   * and a badge from it in place of the plain visited/current/parked look.
   */
  states?: Readonly<Record<string, NodeRunState>>;
  /** The run's own status. */
  run?: RunState;
}
