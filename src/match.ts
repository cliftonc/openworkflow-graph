import type { RunOverlay } from "./overlay.js";
import { nearestReachable, visitedThrough } from "./paths.js";
import type { Graph, GraphNode, WorkflowGraph } from "./schema.js";

/**
 * A step a run recorded: its name, or its name and kind. A kind (e.g. the
 * `kind` of an `@openworkflow-step` tag, or `run`) makes nodes of that kind
 * win over equally named nodes of other kinds.
 */
export type RecordedStep = string | { name: string; kind?: string };

export interface StepMatch {
  /** The recorded step-attempt name. */
  stepName: string;
  /** The recorded kind, when one was given. */
  kind?: string;
  node: GraphNode;
  /** Another node matches the name equally well. */
  ambiguous: boolean;
  /** Ids of the other nodes that match equally well (empty unless ambiguous). */
  alternatives: string[];
}

export interface MatchResult {
  matched: StepMatch[];
  unmatched: string[];
}

function graphOf(input: Graph | WorkflowGraph): Graph {
  return "graph" in input ? input.graph : input;
}

function patternToRegExp(pattern: string): RegExp {
  const source = pattern
    .split("*")
    .map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
    .join("[^]*");
  return new RegExp(`^${source}$`);
}

/** One of a step node's name patterns, prepared for matching. */
interface Pattern {
  text: string;
  wildcards: number;
  /** Literal characters: the pattern's length without its wildcards. */
  literal: number;
  /** Set when the pattern has wildcards. */
  regexp?: RegExp;
}

/** A step node with its patterns compiled, once per `matchSteps` call. */
interface Candidate {
  node: GraphNode;
  patterns: Pattern[];
}

function candidate(node: GraphNode): Candidate {
  const patterns: Pattern[] = [];
  for (const text of node.name?.patterns ?? []) {
    const wildcards = text.split("*").length - 1;
    const pattern: Pattern = {
      text,
      wildcards,
      literal: text.length - wildcards,
    };
    if (wildcards > 0) {
      pattern.regexp = patternToRegExp(text);
    }
    patterns.push(pattern);
  }
  return { node, patterns };
}

/**
 * How well a step name fits a node, compared element by element (higher is
 * better; `undefined` is no match):
 *
 * 1. the kind matches the recorded kind (1) or doesn't (0)
 * 2. exact name (3), exact after dropping a `:N` repeat suffix (2), pattern
 *    (1), pattern after dropping the suffix (0)
 * 3. literal characters in the pattern: the longest literal is most specific
 * 4. fewer `*` wildcards
 */
type Score = [number, number, number, number];

function score(
  { node, patterns }: Candidate,
  name: string,
  /** `name` without OpenWorkflow's repeat suffix. */
  base: string,
  kind: string | undefined,
): Score | undefined {
  const kindScore = kind !== undefined && node.kind === kind ? 1 : 0;
  let best: Score | undefined;
  for (const pattern of patterns) {
    let tier: number | undefined;
    if (!pattern.regexp) {
      tier = pattern.text === name ? 3 : pattern.text === base ? 2 : undefined;
    } else if (pattern.regexp.test(name)) {
      tier = 1;
    } else if (base !== name && pattern.regexp.test(base)) {
      tier = 0;
    }
    if (tier !== undefined) {
      const candidateScore: Score = [
        kindScore,
        tier,
        pattern.literal,
        -pattern.wildcards,
      ];
      if (!best || compare(candidateScore, best) > 0) {
        best = candidateScore;
      }
    }
  }
  return best;
}

function compare(a: Score, b: Score): number {
  for (let i = 0; i < a.length; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

/**
 * Map recorded step attempts onto the graph's step nodes. A node of the
 * recorded kind beats one of another kind; then exact names beat names with
 * OpenWorkflow's `:N` suffix stripped, which beat patterns; among patterns
 * the most specific wins: more literal text, then fewer wildcards. When
 * several nodes still tie (one helper called on two branches), the one
 * nearest the step matched before it wins, trying earlier steps and then the
 * start node when none can be reached, else the first; `ambiguous` is set and
 * the others are listed in `alternatives`.
 */
export function matchSteps(
  input: Graph | WorkflowGraph,
  recorded: readonly RecordedStep[],
): MatchResult {
  const graph = graphOf(input);
  const steps = graph.nodes
    .filter((n) => n.type === "step")
    .map((node) => candidate(node));
  // where the run has been, most recent last: ties go to the node it can reach
  const start = graph.nodes.find((n) => n.type === "start");
  const anchors: string[] = start ? [start.id] : [];
  const matched: StepMatch[] = [];
  const unmatched: string[] = [];
  for (const entry of recorded) {
    const { name: stepName, kind } =
      typeof entry === "string" ? { name: entry, kind: undefined } : entry;
    // OpenWorkflow suffixes repeated names: fetch, fetch:1, fetch:2, …
    const base = stepName.replace(/:\d+$/, "");
    let best: Score | undefined;
    let nodes: GraphNode[] = [];
    for (const step of steps) {
      const { node } = step;
      const s = score(step, stepName, base, kind);
      if (!s) {
        continue;
      }
      const order = best ? compare(s, best) : 1;
      if (order > 0) {
        best = s;
        nodes = [node];
      } else if (order === 0) {
        nodes.push(node);
      }
    }
    if (nodes.length > 1) {
      const ids = new Set(nodes.map((n) => n.id));
      for (let i = anchors.length - 1; i >= 0; i--) {
        const near = nearestReachable(graph, anchors[i] ?? "", ids);
        if (near !== undefined) {
          nodes = [
            ...nodes.filter((n) => n.id === near),
            ...nodes.filter((n) => n.id !== near),
          ];
          break;
        }
      }
    }
    const [node, ...others] = nodes;
    if (node) {
      anchors.push(node.id);
      matched.push({
        stepName,
        ...(kind === undefined ? {} : { kind }),
        node,
        ambiguous: others.length > 0,
        alternatives: others.map((n) => n.id),
      });
    } else {
      unmatched.push(stepName);
    }
  }
  return { matched, unmatched };
}

/**
 * Build a run overlay from the step attempts a run has recorded, in order.
 * The last step is `current`, or `parked` when the run is waiting on it.
 *
 * Besides the start node and the matched steps, the structural nodes between
 * them are marked visited, so the highlighted path is continuous: for each
 * matched step, the shortest path along the graph's edges from the step
 * before it, through branch, loop, fork, join, call, catch and finally nodes
 * only, is marked. When there's no such path (a step in a sibling `fork`
 * branch, say), the earlier steps are tried, most recent first, back to the
 * start node. A step still unreachable that way adds no path.
 */
export function overlayFromSteps(
  input: Graph | WorkflowGraph,
  stepNames: readonly RecordedStep[],
  options: { parked?: boolean } = {},
): RunOverlay {
  const graph = graphOf(input);
  const { matched } = matchSteps(graph, stepNames);
  const reached = matched.map((m) => m.node.id);
  const overlay: RunOverlay = { visited: visitedThrough(graph, reached) };
  const last = reached.at(-1);
  if (last !== undefined) {
    if (options.parked) {
      overlay.parked = last;
    } else {
      overlay.current = last;
    }
  }
  if ("graph" in input && input.name !== null) {
    overlay.workflow = input.name;
  }
  return overlay;
}

export type {
  NodeRunState,
  NodeStatus,
  RunOverlay,
  RunState,
} from "./overlay.js";
