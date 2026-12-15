/**
 * Turn a layout and a run overlay into React Flow's nodes and edges. Kept
 * apart from the component so the part that runs on every overlay change is
 * plain data in, plain data out.
 */
import type { RunOverlay } from "../overlay.js";
import {
  badgeLines,
  DEFAULT_MAX_LABEL_LENGTH,
  type OverlayState,
  overlayState,
} from "../render/common.js";
import type { GraphNode } from "../schema.js";
import type { NodeNote } from "../summarize.js";
import type { FlowLayout, Point } from "./layout.js";
import { type Edge, MarkerType, type Node } from "@xyflow/react";

export interface FlowNodeData extends Record<string, unknown> {
  node: GraphNode;
  /** With `summary`, what it folded into this node. */
  notes?: NodeNote[];
  status?: OverlayState;
  badge?: string;
  detail?: string;
  /** On a start node, the run's status. */
  run?: string;
  direction: "TD" | "LR";
  selected: boolean;
}

export interface GroupData extends Record<string, unknown> {
  label: string;
  kind: "workflow" | "subgraph";
}

export interface EdgeData extends Record<string, unknown> {
  points: Point[];
  labelPosition?: Point;
  label?: string;
  /** The graph edge's kind, or `runs` for a link to a child workflow. */
  kind: string;
  visited: boolean;
  active: boolean;
}

export type StepNode = Node<FlowNodeData, "owgNode">;
export type GroupNode = Node<GroupData, "owgGroup">;
export type FlowEdge = Edge<EdgeData, "owgEdge">;

export interface FlowElements {
  /** Groups first, parents before children, then the graph's nodes. */
  nodes: (StepNode | GroupNode)[];
  edges: FlowEdge[];
  /** The node to keep in view: the last one running, parked or failed. */
  activeId: string | undefined;
  /** The layout these were built from. */
  layout: FlowLayout;
}

/** States that mean the run is executing the node. */
const ACTIVE = new Set<OverlayState>(["running", "retrying", "current"]);
/** States worth keeping in view: where the run is, or where it stopped. */
const FOLLOWED = new Set<OverlayState>([
  ...ACTIVE,
  "sleeping",
  "waiting",
  "parked",
  "failed",
]);

// stacking: group frames, then edges, then nodes
const GROUP_Z = 0;
const EDGE_Z = 1;
const NODE_Z = 2;
const ARROW_SIZE = 14;

/** Arrowhead colours; the lines themselves are coloured by the stylesheet. */
function edgeColor(kind: string, visited: boolean, active: boolean): string {
  if (active) return "#f59e0b";
  if (visited) return "#16a34a";
  if (kind === "error") return "#dc2626";
  if (kind === "runs") return "#6366f1";
  return "#a6a1b6";
}

function groupNodes(layout: FlowLayout): GroupNode[] {
  return layout.groups.map((group) => ({
    id: group.id,
    type: "owgGroup",
    position: { x: group.x, y: group.y },
    width: group.width,
    height: group.height,
    style: { width: group.width, height: group.height },
    data: { label: group.label, kind: group.kind },
    selectable: false,
    draggable: false,
    zIndex: GROUP_Z,
    ...(group.parent ? { parentId: group.parent } : {}),
  }));
}

function sameNodeData(a: FlowNodeData, b: FlowNodeData): boolean {
  return (
    a.node === b.node &&
    a.notes === b.notes &&
    a.status === b.status &&
    a.badge === b.badge &&
    a.detail === b.detail &&
    a.run === b.run &&
    a.direction === b.direction &&
    a.selected === b.selected
  );
}

/**
 * Build React Flow's nodes and edges. `overlays` holds each workflow's
 * overlay by unit prefix (see `units()`).
 *
 * Pass the last result as `previous`: every node and edge whose look hasn't
 * changed is returned as the same object, and the arrays themselves when
 * nothing has, so a live overlay that ticks once a second re-renders only
 * the nodes whose state moved.
 */
export function flowElements(
  layout: FlowLayout,
  overlays: ReadonlyMap<string, RunOverlay | undefined>,
  selectedId: string | undefined,
  previous?: FlowElements,
): FlowElements {
  const reuse = previous?.layout === layout ? previous : undefined;
  const groupCount = layout.groups.length;
  let changed = reuse === undefined;

  const nodes: (StepNode | GroupNode)[] = reuse
    ? reuse.nodes.slice(0, groupCount)
    : groupNodes(layout);
  const statusById = new Map<string, OverlayState | undefined>();
  let activeId: string | undefined;
  for (const [i, laid] of layout.nodes.entries()) {
    const overlay = overlays.get(laid.unit);
    const status = overlayState(overlay, laid.node.id);
    statusById.set(laid.id, status);
    const data: FlowNodeData = {
      node: laid.node,
      ...(laid.notes ? { notes: laid.notes } : {}),
      direction: layout.direction,
      selected: laid.id === selectedId,
    };
    if (status) data.status = status;
    if (laid.node.type === "start") {
      if (overlay?.run) data.run = overlay.run.status;
    } else {
      const [badge, detail] = badgeLines(
        overlay,
        laid.node,
        DEFAULT_MAX_LABEL_LENGTH,
      );
      if (badge) data.badge = badge;
      if (badge && detail) data.detail = detail;
    }
    if (status && FOLLOWED.has(status)) activeId = laid.id;

    const before = reuse?.nodes[groupCount + i] as StepNode | undefined;
    if (before && sameNodeData(before.data, data)) {
      nodes.push(before);
      continue;
    }
    changed = true;
    nodes.push({
      id: laid.id,
      type: "owgNode",
      position: { x: laid.x, y: laid.y },
      width: laid.width,
      height: laid.height,
      style: { width: laid.width, height: laid.height },
      data,
      draggable: false,
      zIndex: NODE_Z,
      ...(laid.parent ? { parentId: laid.parent } : {}),
    });
  }

  const edges: FlowEdge[] = layout.edges.map((laid, i) => {
    const to = statusById.get(laid.target);
    const visited =
      statusById.get(laid.source) !== undefined && to !== undefined;
    const active = visited && ACTIVE.has(to);
    const before = reuse?.edges[i];
    if (
      before?.data &&
      before.data.visited === visited &&
      before.data.active === active
    ) {
      return before;
    }
    changed = true;
    const kind = laid.edge?.kind ?? "runs";
    const data: EdgeData = { points: laid.points, kind, visited, active };
    if (laid.label) data.label = laid.label;
    if (laid.labelPosition) data.labelPosition = laid.labelPosition;
    return {
      id: laid.id,
      source: laid.source,
      target: laid.target,
      type: "owgEdge",
      data,
      zIndex: EDGE_Z,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: ARROW_SIZE,
        height: ARROW_SIZE,
        color: edgeColor(kind, visited, active),
      },
    };
  });

  if (reuse && !changed && reuse.activeId === activeId) {
    return reuse;
  }
  return { nodes, edges, activeId, layout };
}
