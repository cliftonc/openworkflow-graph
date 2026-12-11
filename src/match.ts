import type { Graph, GraphNode, WorkflowGraph } from "./schema.js";

export interface StepMatch {
  /** The recorded step-attempt name. */
  stepName: string;
  node: GraphNode;
  /** Another node matches the name equally well. */
  ambiguous: boolean;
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

/** How well a step name fits a node: higher is better, 0 is no match. */
function score(node: GraphNode, name: string): number {
  const patterns = node.name?.patterns ?? [];
  // OpenWorkflow suffixes repeated names: fetch, fetch:1, fetch:2, …
  const base = name.replace(/:\d+$/, "");
  let best = 0;
  for (const pattern of patterns) {
    const literal = pattern.replaceAll("*", "").length;
    if (!pattern.includes("*")) {
      if (pattern === name) {
        best = Math.max(best, 3_000_000 + literal);
      } else if (pattern === base) {
        best = Math.max(best, 2_000_000 + literal);
      }
    } else if (patternToRegExp(pattern).test(name)) {
      best = Math.max(best, 1_000_000 + literal);
    } else if (base !== name && patternToRegExp(pattern).test(base)) {
      best = Math.max(best, literal);
    }
  }
  return best;
}

/**
 * Map recorded step-attempt names onto the graph's step nodes. Exact names
 * beat names with OpenWorkflow's `:N` suffix stripped, which beat patterns;
 * among patterns the one with more literal text wins.
 */
export function matchSteps(
  input: Graph | WorkflowGraph,
  stepNames: readonly string[],
): MatchResult {
  const steps = graphOf(input).nodes.filter((n) => n.type === "step");
  const matched: StepMatch[] = [];
  const unmatched: string[] = [];
  for (const stepName of stepNames) {
    let best: GraphNode | undefined;
    let bestScore = 0;
    let ties = 0;
    for (const node of steps) {
      const s = score(node, stepName);
      if (s > bestScore) {
        best = node;
        bestScore = s;
        ties = 0;
      } else if (s > 0 && s === bestScore) {
        ties += 1;
      }
    }
    if (best) {
      matched.push({ stepName, node: best, ambiguous: ties > 0 });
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
  stepNames: readonly string[],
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
