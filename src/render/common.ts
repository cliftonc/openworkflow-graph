import { pushTo } from "../collections.js";
import {
  mergeNodeStates,
  type NodeRunState,
  type NodeStatus,
  type RunOverlay,
} from "../overlay.js";
import type {
  Graph,
  GraphDocument,
  GraphEdge,
  GraphNode,
  Subgraph,
  WorkflowGraph,
} from "../schema.js";
import { type NodeNote, summarize, type SummaryOptions } from "../summarize.js";

/** Anything a renderer accepts: a whole document, one workflow, or a graph. */
export type RenderInput = GraphDocument | WorkflowGraph | Graph;

export interface RenderOptions {
  /** Highlight what a run has done. */
  overlay?: RunOverlay;
  /**
   * Collapse helper subgraphs into single `call` nodes: `true` for all, or
   * a list of subgraph ids.
   */
  collapse?: boolean | readonly string[];
  /**
   * Draw a summary instead of the whole graph (`summarize()`): `true` for
   * the defaults, or options. Applied before `collapse`.
   */
  summary?: boolean | SummaryOptions;
  /** Truncate label lines to this many characters (default 60). */
  maxLabelLength?: number;
  /** Layout direction (default top-down). */
  direction?: "TD" | "LR";
}

/** One workflow, ready to render, with ids made unique across a document. */
export interface RenderUnit {
  /** Prefix for node and subgraph ids (empty for a single graph). */
  prefix: string;
  title?: string;
  name: string | null;
  graph: Graph;
  overlay?: RunOverlay;
  /** With `summary`, what it folded into each node. */
  notes?: Record<string, NodeNote[]>;
}

/** A link from a `runWorkflow` node to the child workflow's start node. */
export interface ChildLink {
  /** Rendered (prefixed) node ids. */
  from: string;
  to: string;
  /** The `prefix` of the unit each end belongs to. */
  fromUnit: string;
  toUnit: string;
}

/** Label lines are cut to this many characters unless `maxLabelLength` says otherwise. */
export const DEFAULT_MAX_LABEL_LENGTH = 60;

export function units(
  input: RenderInput,
  options: RenderOptions,
): RenderUnit[] {
  const { collapse, overlay, summary } = options;
  const prepare = (
    graph: Graph,
    withOverlay: boolean,
  ): {
    graph: Graph;
    overlay?: RunOverlay;
    notes?: Record<string, NodeNote[]>;
  } => {
    let shown = graph;
    let mapped = overlay && withOverlay ? overlay : undefined;
    const result: {
      graph: Graph;
      overlay?: RunOverlay;
      notes?: Record<string, NodeNote[]>;
    } = { graph };
    if (summary) {
      const s = summarize(shown, summary === true ? {} : summary);
      shown = s.graph;
      result.notes = s.notes;
      if (mapped)
        mapped = remapOverlay(
          mapped,
          (id) => s.mapping.get(id) ?? id,
          (id) => !s.mapping.has(id) || s.carried.has(id),
        );
    }
    if (collapse) {
      const ids = collapse === true ? undefined : collapse;
      if (mapped) {
        const mapping = collapseMapping(shown, ids);
        mapped = remapOverlay(mapped, (id) => mapping.get(id) ?? id);
      }
      shown = collapseSubgraphs(shown, ids);
    }
    result.graph = shown;
    if (mapped) result.overlay = mapped;
    return result;
  };
  if (
    "workflows" in input &&
    input.workflows.length === 1 &&
    input.workflows[0]
  ) {
    return units(input.workflows[0], options);
  }
  if ("workflows" in input) {
    const target = overlay?.workflow ?? input.workflows[0]?.name;
    return input.workflows.map((workflow, i) => ({
      prefix: `w${String(i)}_`,
      title: workflowTitle(workflow),
      name: workflow.name,
      ...prepare(workflow.graph, workflow.name === target),
    }));
  }
  const graph = "graph" in input ? input.graph : input;
  return [
    {
      prefix: "",
      name: "graph" in input ? input.name : null,
      ...prepare(graph, true),
    },
  ];
}

function workflowTitle(workflow: WorkflowGraph): string {
  const name = workflow.name ?? "workflow";
  return workflow.version ? `${name} (v${workflow.version})` : name;
}

/** Links from `runWorkflow` nodes to child workflows in the same document. */
export function childLinks(list: RenderUnit[]): ChildLink[] {
  const starts = new Map<string, { id: string; unit: string }>();
  for (const unit of list) {
    const start = unit.graph.nodes.find((n) => n.type === "start");
    if (unit.name !== null && start && !starts.has(unit.name)) {
      starts.set(unit.name, {
        id: unit.prefix + start.id,
        unit: unit.prefix,
      });
    }
  }
  const links: ChildLink[] = [];
  for (const unit of list) {
    for (const node of unit.graph.nodes) {
      const child = node.workflow?.name;
      const start = child ? starts.get(child) : undefined;
      if (start) {
        links.push({
          from: unit.prefix + node.id,
          to: start.id,
          fromUnit: unit.prefix,
          toUnit: start.unit,
        });
      }
    }
  }
  return links;
}

/** An overlay with each node id moved by `map`; nodes landing together merge. */
function remapOverlay(
  overlay: RunOverlay,
  map: (id: string) => string,
  carries: (id: string) => boolean = () => true,
): RunOverlay {
  const result: RunOverlay = {};
  if (overlay.visited) {
    result.visited = [...new Set(overlay.visited.map(map))];
  }
  if (overlay.current) {
    result.current = map(overlay.current);
  }
  if (overlay.parked) {
    result.parked = map(overlay.parked);
  }
  if (overlay.workflow) {
    result.workflow = overlay.workflow;
  }
  if (overlay.run) {
    result.run = overlay.run;
  }
  if (overlay.states) {
    // a node standing for several shows the most pressing state among them
    const states: Record<string, NodeRunState> = {};
    for (const [id, state] of Object.entries(overlay.states)) {
      if (!carries(id)) continue;
      const target = map(id);
      const previous = states[target];
      states[target] = previous ? mergeNodeStates(previous, state) : state;
    }
    result.states = states;
  }
  return result;
}

/** Which collapsed subgraph replaces each node. */
function collapseMapping(
  graph: Graph,
  ids: readonly string[] | undefined,
): Map<string, string> {
  const byId = new Map(graph.subgraphs.map((s) => [s.id, s]));
  const selected = new Set(ids ?? graph.subgraphs.map((s) => s.id));
  // the outermost selected ancestor wins
  const outermost = (id: string | undefined): string | undefined => {
    let found: string | undefined;
    for (let s = id ? byId.get(id) : undefined; s;) {
      if (selected.has(s.id)) {
        found = s.id;
      }
      s = s.parent ? byId.get(s.parent) : undefined;
    }
    return found;
  };
  const mapping = new Map<string, string>();
  for (const node of graph.nodes) {
    const target = outermost(node.subgraph);
    if (target) {
      mapping.set(node.id, target);
    }
  }
  return mapping;
}

/**
 * Replace helper subgraphs with single `call` nodes (id = subgraph id).
 * Collapses every subgraph by default, or only `ids`; collapsing a subgraph
 * also hides the subgraphs inside it.
 */
export function collapseSubgraphs(
  graph: Graph,
  ids?: readonly string[],
): Graph {
  const mapping = collapseMapping(graph, ids);
  if (mapping.size === 0) {
    return graph;
  }
  const collapsed = new Set(mapping.values());
  const byId = new Map(graph.subgraphs.map((s) => [s.id, s]));
  const nodes: GraphNode[] = [];
  const emitted = new Set<string>();
  for (const node of graph.nodes) {
    const target = mapping.get(node.id);
    if (!target) {
      nodes.push(node);
    } else if (!emitted.has(target)) {
      emitted.add(target);
      const subgraph = byId.get(target);
      if (subgraph) {
        nodes.push({
          id: subgraph.id,
          type: "call",
          label: subgraph.label,
          ...(subgraph.parent ? { subgraph: subgraph.parent } : {}),
          span: subgraph.span,
        });
      }
    }
  }
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const edge of graph.edges) {
    const from = mapping.get(edge.from) ?? edge.from;
    const to = mapping.get(edge.to) ?? edge.to;
    if (from === to && collapsed.has(from)) {
      continue;
    }
    const key = JSON.stringify([from, to, edge.kind, edge.label]);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    edges.push({ ...edge, from, to });
  }
  const hidden = (s: Subgraph): boolean => {
    for (let current: Subgraph | undefined = s; current;) {
      if (collapsed.has(current.id)) {
        return true;
      }
      current = current.parent ? byId.get(current.parent) : undefined;
    }
    return false;
  };
  return {
    nodes,
    edges,
    subgraphs: graph.subgraphs.filter((s) => !hidden(s)),
  };
}

/** The lines of a node's display label. */
export function labelLines(node: GraphNode, max: number): string[] {
  const lines: string[] = [];
  switch (node.type) {
    case "step":
      lines.push(node.label, `«${node.kind ?? "step"}»`);
      if (node.kind === "runWorkflow" && node.workflow?.name) {
        if (node.workflow.name !== node.label) {
          lines.push(`→ ${node.workflow.name}`);
        }
      }
      break;
    case "opaque":
      lines.push(node.label, "«opaque»");
      break;
    case "call":
      lines.push(node.label, "«call»");
      break;
    default:
      lines.push(node.label);
  }
  return lines.map((line) => truncate(line, max));
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

/** Children of each subgraph (and of the top level, key `""`). */
export function nesting(graph: Graph): {
  nodes: Map<string, GraphNode[]>;
  subgraphs: Map<string, Subgraph[]>;
} {
  const nodes = new Map<string, GraphNode[]>();
  const subgraphs = new Map<string, Subgraph[]>();
  const known = new Set(graph.subgraphs.map((s) => s.id));
  for (const node of graph.nodes) {
    const key = node.subgraph && known.has(node.subgraph) ? node.subgraph : "";
    pushTo(nodes, key, node);
  }
  for (const subgraph of graph.subgraphs) {
    const key =
      subgraph.parent && known.has(subgraph.parent) ? subgraph.parent : "";
    pushTo(subgraphs, key, subgraph);
  }
  return { nodes, subgraphs };
}

/** How the overlay draws a node: a live status, or the plain run path. */
export type OverlayState = NodeStatus | "current" | "parked" | "visited";

/** `visited` as a set, built once per overlay however many nodes ask. */
const visitedSets = new WeakMap<readonly string[], ReadonlySet<string>>();

function isVisited(visited: readonly string[], id: string): boolean {
  let set = visitedSets.get(visited);
  if (!set) {
    set = new Set(visited);
    visitedSets.set(visited, set);
  }
  return set.has(id);
}

/** The overlay state of a node, if any. A live status wins. */
export function overlayState(
  overlay: RunOverlay | undefined,
  id: string,
): OverlayState | undefined {
  if (!overlay) {
    return undefined;
  }
  const live = overlay.states?.[id];
  if (live) {
    return live.status;
  }
  if (overlay.current === id) {
    return "current";
  }
  if (overlay.parked === id) {
    return "parked";
  }
  return overlay.visited && isVisited(overlay.visited, id)
    ? "visited"
    : undefined;
}

/** Is the edge on the run's path (both ends reached)? */
export function edgeVisited(
  overlay: RunOverlay | undefined,
  edge: GraphEdge,
): boolean {
  return (
    overlayState(overlay, edge.from) !== undefined &&
    overlayState(overlay, edge.to) !== undefined
  );
}

/** Extra label lines for a node's live state, e.g. `✓ ×3` or `↻ attempt 2`. */
export function badgeLines(
  overlay: RunOverlay | undefined,
  node: GraphNode,
  max: number,
): string[] {
  if (node.type === "start" && overlay?.run) {
    const lines = [`● ${overlay.run.status}`];
    if (overlay.run.error !== undefined) {
      lines.push(overlay.run.error);
    }
    return lines.map((line) => truncate(line, max));
  }
  const state = overlay?.states?.[node.id];
  if (!state) {
    return [];
  }
  const lines = [badge(state)];
  if (state.detail !== undefined) {
    lines.push(state.detail);
  }
  return lines.map((line) => truncate(line, max));
}

function badge(state: NodeRunState): string {
  const many = state.runs > 1;
  const retries =
    state.attempts > state.runs ? ` (${String(state.attempts)} attempts)` : "";
  switch (state.status) {
    case "succeeded":
      return many ? `✓ ×${String(state.runs)}${retries}` : `✓${retries}`;
    case "running":
      return many
        ? `▶ ${String(state.succeeded)}/${String(state.runs)} done`
        : state.attempts > 1
          ? `▶ attempt ${String(state.attempts)}`
          : "▶ running";
    case "retrying":
      return `↻ retrying${retries}`;
    case "failed":
      return many
        ? `✕ failed (${String(state.succeeded)}/${String(state.runs)} ok)`
        : `✕ failed${retries}`;
    case "sleeping":
      return "⏸ sleeping";
    case "waiting":
      return "⏳ waiting";
    case "canceled":
      return "⊘ canceled";
  }
}

/** Fill and border for each overlay state. */
export const STATE_COLORS: Record<
  OverlayState,
  { fill: string; stroke: string }
> = {
  visited: { fill: "#d1f2d9", stroke: "#2e7d32" },
  current: { fill: "#fff3b0", stroke: "#f57f17" },
  parked: { fill: "#ffe0b2", stroke: "#e65100" },
  succeeded: { fill: "#d1f2d9", stroke: "#2e7d32" },
  running: { fill: "#fff3b0", stroke: "#f57f17" },
  retrying: { fill: "#f3e5f5", stroke: "#7b1fa2" },
  failed: { fill: "#fdecea", stroke: "#c0392b" },
  sleeping: { fill: "#e3f2fd", stroke: "#1565c0" },
  waiting: { fill: "#e3f2fd", stroke: "#1565c0" },
  canceled: { fill: "#eeeeee", stroke: "#616161" },
};

export const COLORS = {
  error: "#c0392b",
  muted: "#888888",
  /** Edges between two nodes the run reached. */
  visitedEdge: STATE_COLORS.visited.stroke,
};

/** States drawn with a thick border, and with a dashed one. */
export const EMPHASIS: Record<OverlayState, "thick" | "dashed" | undefined> = {
  visited: undefined,
  succeeded: undefined,
  current: "thick",
  running: "thick",
  failed: "thick",
  parked: "dashed",
  retrying: "dashed",
  sleeping: "dashed",
  waiting: "dashed",
  canceled: undefined,
};
