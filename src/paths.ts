import { pushTo } from "./collections.js";
import type { EdgeKind, Graph, NodeType } from "./schema.js";

/** Structural nodes a run passes through on its way between two steps. */
const PASSABLE = new Set<NodeType>([
  "branch",
  "loop",
  "fork",
  "join",
  "call",
  "catch",
  "finally",
]);

/** Where a run that completes normally stops. */
const ENDS = new Set<NodeType>(["end", "return"]);

/** The graph as the path searches read it: successors and node types by id. */
interface Routes {
  outgoing: ReadonlyMap<string, readonly string[]>;
  types: ReadonlyMap<string, NodeType>;
}

function routes(graph: Graph, skip?: ReadonlySet<EdgeKind>): Routes {
  const outgoing = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (!skip?.has(edge.kind)) {
      pushTo(outgoing, edge.from, edge.to);
    }
  }
  return { outgoing, types: new Map(graph.nodes.map((n) => [n.id, n.type])) };
}

/**
 * Breadth-first from `from` through structural nodes to the first node
 * `isTarget` accepts. Returns the nodes strictly between the two, or
 * `undefined` when no target can be reached through structural nodes alone.
 * `from` itself can be the target, which asks for a cycle.
 */
function search(
  { outgoing, types }: Routes,
  from: string,
  isTarget: (id: string) => boolean,
): { target: string; between: string[] } | undefined {
  const previous = new Map<string, string>();
  const queue: string[] = [from];
  const seen = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i] ?? "";
    for (const next of outgoing.get(id) ?? []) {
      if (isTarget(next)) {
        const between: string[] = [];
        for (let at = id; at !== from; at = previous.get(at) ?? from) {
          between.push(at);
        }
        return { target: next, between: between.toReversed() };
      }
      const type = types.get(next);
      if (!seen.has(next) && type !== undefined && PASSABLE.has(type)) {
        seen.add(next);
        previous.set(next, id);
        queue.push(next);
      }
    }
  }
  return undefined;
}

/**
 * The nodes a run visited, given the step nodes it reached, in order: the
 * start node, the steps, and the structural nodes between them. For each
 * step, the shortest path from the step before it is marked; when there is
 * none (a step in a sibling `fork` branch, say), the earlier steps are
 * tried, most recent first, back to the start node. Back and error edges
 * count, so a loop's next iteration goes through its head and a `catch` is
 * marked when its handler ran.
 */
export function visitedThrough(
  graph: Graph,
  reached: readonly string[],
): string[] {
  const index = routes(graph);
  const start = graph.nodes.find((n) => n.type === "start");
  const anchors: string[] = start ? [start.id] : [];
  const visited = new Set(anchors);
  for (const target of reached) {
    // a fan-out reaches the same node many times: try each anchor once
    const tried = new Set<string>();
    for (let i = anchors.length - 1; i >= 0; i--) {
      const anchor = anchors[i] ?? "";
      if (tried.has(anchor)) {
        continue;
      }
      tried.add(anchor);
      const path = search(index, anchor, (id) => id === target);
      if (path) {
        for (const id of path.between) {
          visited.add(id);
        }
        break;
      }
    }
    anchors.push(target);
    visited.add(target);
  }
  return [...visited];
}

const NOT_COMPLETING = new Set<EdgeKind>(["error", "back"]);

/**
 * The structural path from `from` (default: the start node) to the nearest
 * `end` or `return` node, that node included; empty when there is none.
 */
export function pathToEnd(graph: Graph, from: string | undefined): string[] {
  const start = from ?? graph.nodes.find((n) => n.type === "start")?.id;
  if (start === undefined) {
    return [];
  }
  const index = routes(graph, NOT_COMPLETING);
  const found = search(index, start, (id) => {
    const type = index.types.get(id);
    return id !== start && type !== undefined && ENDS.has(type);
  });
  return found ? [...found.between, found.target] : [];
}

/**
 * Of `candidates`, the one nearest `from` along the graph's edges, through
 * nodes of any type; `undefined` when none can be reached. Breaks a tie
 * between nodes that share a step name (one helper called on two branches)
 * by where the run was before.
 */
export function nearestReachable(
  graph: Graph,
  from: string,
  candidates: ReadonlySet<string>,
): string | undefined {
  const { outgoing } = routes(graph);
  const queue: string[] = [from];
  const seen = new Set<string>([from]);
  for (let i = 0; i < queue.length; i++) {
    for (const next of outgoing.get(queue[i] ?? "") ?? []) {
      if (candidates.has(next)) return next;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return undefined;
}
