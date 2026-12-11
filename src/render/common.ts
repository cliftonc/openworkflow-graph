import type { RunOverlay } from "../match.js";
import type {
  Graph,
  GraphDocument,
  GraphEdge,
  GraphNode,
  Subgraph,
  WorkflowGraph,
} from "../schema.js";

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
}

/** A link from a `runWorkflow` node to the child workflow's start node. */
export interface ChildLink {
  from: string;
  to: string;
}

export function units(
  input: RenderInput,
  options: RenderOptions,
): RenderUnit[] {
  const { collapse, overlay } = options;
  const prepare = (
    graph: Graph,
    withOverlay: boolean,
  ): { graph: Graph; overlay?: RunOverlay } => {
    const result: { graph: Graph; overlay?: RunOverlay } = {
      graph: collapse
        ? collapseSubgraphs(graph, collapse === true ? undefined : collapse)
        : graph,
    };
    if (overlay && withOverlay) {
      result.overlay = collapse
        ? mapOverlay(graph, overlay, collapse)
        : overlay;
    }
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
  const starts = new Map<string, string>();
  for (const unit of list) {
    const start = unit.graph.nodes.find((n) => n.type === "start");
    if (unit.name !== null && start && !starts.has(unit.name)) {
      starts.set(unit.name, unit.prefix + start.id);
    }
  }
  const links: ChildLink[] = [];
  for (const unit of list) {
    for (const node of unit.graph.nodes) {
      const child = node.workflow?.name;
      const to = child ? starts.get(child) : undefined;
      if (to) {
        links.push({ from: unit.prefix + node.id, to });
      }
    }
  }
  return links;
}

function mapOverlay(
  graph: Graph,
  overlay: RunOverlay,
  collapse: true | readonly string[],
): RunOverlay {
  const mapping = collapseMapping(
    graph,
    collapse === true ? undefined : collapse,
  );
  const map = (id: string): string => mapping.get(id) ?? id;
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
    nodes.set(key, [...(nodes.get(key) ?? []), node]);
  }
  for (const subgraph of graph.subgraphs) {
    const key =
      subgraph.parent && known.has(subgraph.parent) ? subgraph.parent : "";
    subgraphs.set(key, [...(subgraphs.get(key) ?? []), subgraph]);
  }
  return { nodes, subgraphs };
}

/** The overlay state of a node, if any. */
export function overlayState(
  overlay: RunOverlay | undefined,
  id: string,
): "current" | "parked" | "visited" | undefined {
  if (!overlay) {
    return undefined;
  }
  if (overlay.current === id) {
    return "current";
  }
  if (overlay.parked === id) {
    return "parked";
  }
  return overlay.visited?.includes(id) ? "visited" : undefined;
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

export const COLORS = {
  visited: { fill: "#d1f2d9", stroke: "#2e7d32" },
  current: { fill: "#fff3b0", stroke: "#f57f17" },
  parked: { fill: "#ffe0b2", stroke: "#e65100" },
  error: "#c0392b",
  muted: "#888888",
};
