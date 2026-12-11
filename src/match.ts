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
  node: GraphNode,
  name: string,
  kind: string | undefined,
): Score | undefined {
  const patterns = node.name?.patterns ?? [];
  // OpenWorkflow suffixes repeated names: fetch, fetch:1, fetch:2, …
  const base = name.replace(/:\d+$/, "");
  const kindScore = kind !== undefined && node.kind === kind ? 1 : 0;
  let best: Score | undefined;
  for (const pattern of patterns) {
    const wildcards = pattern.split("*").length - 1;
    const literal = pattern.length - wildcards;
    let tier: number | undefined;
    if (wildcards === 0) {
      tier = pattern === name ? 3 : pattern === base ? 2 : undefined;
    } else if (patternToRegExp(pattern).test(name)) {
      tier = 1;
    } else if (base !== name && patternToRegExp(pattern).test(base)) {
      tier = 0;
    }
    if (tier !== undefined) {
      const candidate: Score = [kindScore, tier, literal, -wildcards];
      if (!best || compare(candidate, best) > 0) {
        best = candidate;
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
 * several nodes still tie, the first is chosen, `ambiguous` is set and the
 * others are listed in `alternatives`.
 */
export function matchSteps(
  input: Graph | WorkflowGraph,
  recorded: readonly RecordedStep[],
): MatchResult {
  const steps = graphOf(input).nodes.filter((n) => n.type === "step");
  const matched: StepMatch[] = [];
  const unmatched: string[] = [];
  for (const entry of recorded) {
    const { name: stepName, kind } =
      typeof entry === "string" ? { name: entry, kind: undefined } : entry;
    let best: Score | undefined;
    let nodes: GraphNode[] = [];
    for (const node of steps) {
      const s = score(node, stepName, kind);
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
    const [node, ...others] = nodes;
    if (node) {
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
 */
export function overlayFromSteps(
  input: Graph | WorkflowGraph,
  stepNames: readonly RecordedStep[],
  options: { parked?: boolean } = {},
): RunOverlay {
  const graph = graphOf(input);
  const { matched } = matchSteps(graph, stepNames);
  const visited = new Set<string>();
  const start = graph.nodes.find((n) => n.type === "start");
  if (start) {
    visited.add(start.id);
  }
  for (const match of matched) {
    visited.add(match.node.id);
  }
  const last = matched.at(-1)?.node.id;
  const overlay: RunOverlay = { visited: [...visited] };
  if (last) {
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
