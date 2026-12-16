/**
 * Lay a graph out with ELK (layered, orthogonal edges) for the React Flow
 * renderer. Pure and async: no React here, and ELK is loaded on first use, so
 * importing this costs nothing until a graph is laid out.
 */
import { pushTo } from "../collections.js";
import {
  type ChildLink,
  childLinks,
  type RenderInput,
  truncate,
  units,
} from "../render/common.js";
import type { GraphEdge, GraphNode, Subgraph } from "../schema.js";
import type { NodeNote, SummaryOptions } from "../summarize.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";

export interface Point {
  x: number;
  y: number;
}

export interface LaidOutNode {
  /** Unique across the document (workflow-prefixed in multi-workflow documents). */
  id: string;
  /** The workflow prefix, `""` for a single workflow. */
  unit: string;
  node: GraphNode;
  /** With `summary`, what it folded into this node. */
  notes?: NodeNote[];
  /** Relative to `parent`, or to the origin when there is none. */
  x: number;
  y: number;
  width: number;
  height: number;
  parent?: string;
}

export interface LaidOutGroup {
  id: string;
  kind: "workflow" | "subgraph";
  label: string;
  unit: string;
  subgraph?: Subgraph;
  x: number;
  y: number;
  width: number;
  height: number;
  parent?: string;
}

export interface LaidOutEdge {
  id: string;
  source: string;
  target: string;
  /** The graph edge, or undefined for a link to a child workflow. */
  edge?: GraphEdge;
  unit: string;
  label?: string;
  /** Route in absolute coordinates, start to end. */
  points: Point[];
  labelPosition?: Point;
}

export interface FlowLayout {
  /** Parents come before their children. */
  groups: LaidOutGroup[];
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
  width: number;
  height: number;
  /** The direction it was laid out in. */
  direction: "TD" | "LR";
}

export interface LayoutOptions {
  direction?: "TD" | "LR";
  collapse?: boolean | readonly string[];
  summary?: boolean | SummaryOptions;
  /**
   * Which side a branch's main path leans to (default `start`: left when
   * top-down). The layout puts code that comes first on the start side, so
   * a run of `if (…) return`-style exits pushes the main path diagonally;
   * `end` mirrors the layout across the flow, so the main path runs down the
   * right and the exits peel off to the left.
   */
  lean?: "start" | "end";
  /**
   * How many runs to draw inside each step, by laid-out node id: a step with
   * more than one gets a box per run (`NodeRunState.instances`). Only the
   * count shapes the layout, so a run changing status never moves a node.
   */
  runs?: Readonly<Record<string, number>>;
}

/** Average glyph widths, in px: node text at 12px, edge labels at 10.5px mono. */
const NODE_CHAR_WIDTH = 6.9;
const EDGE_LABEL_CHAR_WIDTH = 6.4;
/** Edge labels: longest text drawn, and the box around it. */
const EDGE_LABEL_MAX_LENGTH = 40;
const EDGE_LABEL_PADDING = 14;
const EDGE_LABEL_HEIGHT = 20;

/** Rough text width, enough to size pills and labels. */
function textWidth(text: string, charWidth = NODE_CHAR_WIDTH): number {
  return Math.ceil(text.length * charWidth);
}

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, n));

/**
 * The box each node type is drawn in. Sizes never depend on run state, so a
 * live overlay restyles nodes without moving them.
 */
/** Each note a summary folded into a node adds a line this tall. */
export const NOTE_LINE_HEIGHT = 17;

/** The boxes a step draws for its runs: per row, row height, and the most drawn. */
export const RUN_TILES_PER_ROW = 3;
export const RUN_TILE_ROW_HEIGHT = 26;
export const RUN_TILES_MAX = 48;

/** Height the run boxes add to a step with `runs` runs (none for one or none). */
export function runTilesHeight(runs: number): number {
  if (runs <= 1) return 0;
  // one more slot for the "+N more" box past the cap
  const shown = Math.min(runs, RUN_TILES_MAX) + (runs > RUN_TILES_MAX ? 1 : 0);
  return Math.ceil(shown / RUN_TILES_PER_ROW) * RUN_TILE_ROW_HEIGHT + 8;
}

export function nodeSize(
  node: GraphNode,
  notes: readonly NodeNote[] = [],
  runs = 0,
): { width: number; height: number } {
  const extra = notes.length * NOTE_LINE_HEIGHT;
  switch (node.type) {
    case "step":
      return { width: 232, height: 64 + extra + runTilesHeight(runs) };
    case "opaque":
      return { width: 248, height: 64 + extra };
    case "call":
      return { width: 232, height: (notes.length > 0 ? 64 : 52) + extra };
    case "start":
      // room for the run-status chip a live overlay adds
      return {
        width: clamp(textWidth(node.label) + 130, 190, 340),
        height: 40,
      };
    case "end":
    case "return":
      return { width: 38, height: 38 };
    case "throw":
      return { width: clamp(textWidth(node.label) + 48, 120, 280), height: 38 };
    default:
      // branch, loop, fork, join, catch, finally: a pill sized to its text
      return { width: clamp(textWidth(node.label) + 52, 72, 260), height: 32 };
  }
}

let elkInstance:
  Promise<{ layout(graph: ElkNode): Promise<ElkNode> }> | undefined;

function loadElk() {
  elkInstance ??= import("elkjs/lib/elk.bundled.js").then((mod) => {
    const ELK = (
      mod as unknown as {
        default: new () => { layout(graph: ElkNode): Promise<ElkNode> };
      }
    ).default;
    return new ELK();
  });
  return elkInstance;
}

const GROUP_PADDING = "[top=40,left=18,bottom=18,right=18]";

const rootOptions = (direction: "TD" | "LR" | undefined) => ({
  "elk.algorithm": "layered",
  "elk.direction": direction === "LR" ? "RIGHT" : "DOWN",
  "elk.hierarchyHandling": "INCLUDE_CHILDREN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.json.edgeCoords": "ROOT",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  // loops are cycles: reverse the edge that goes back in source order
  "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
  "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
  "elk.layered.spacing.nodeNodeBetweenLayers": "46",
  "elk.layered.spacing.edgeNodeBetweenLayers": "22",
  "elk.spacing.nodeNode": "34",
  "elk.spacing.edgeNode": "18",
  "elk.spacing.edgeEdge": "12",
  "elk.spacing.edgeLabel": "4",
  "elk.spacing.componentComponent": "60",
  "elk.edgeLabels.placement": "CENTER",
});

type Unit = ReturnType<typeof units>[number];
type Elk = Awaited<ReturnType<typeof loadElk>>;

/** One workflow, laid out on its own, in its own coordinates. */
async function layoutUnit(
  elk: Elk,
  unit: Unit,
  options: LayoutOptions,
  padded: boolean,
): Promise<FlowLayout> {
  const root: ElkNode = {
    id: "__root",
    layoutOptions: {
      ...rootOptions(options.direction),
      ...(padded ? { "elk.padding": GROUP_PADDING } : {}),
    },
    children: [],
    edges: [],
  };
  const nodeMeta = new Map<
    string,
    { unit: string; node: GraphNode; notes?: NodeNote[] }
  >();
  const groupMeta = new Map<
    string,
    Omit<LaidOutGroup, "x" | "y" | "width" | "height" | "parent">
  >();
  const edgeMeta = new Map<
    string,
    Omit<LaidOutEdge, "points" | "labelPosition">
  >();

  // helper subgraphs nest by `parent`
  const subgraphs = new Map(unit.graph.subgraphs.map((g) => [g.id, g]));
  const elkGroups = new Map<string, ElkNode>();
  const groupFor = (id: string | undefined): ElkNode => {
    if (!id) return root;
    const existing = elkGroups.get(id);
    if (existing) return existing;
    const subgraph = subgraphs.get(id);
    if (!subgraph) return root;
    const group: ElkNode = {
      id: unit.prefix + subgraph.id,
      layoutOptions: { "elk.padding": GROUP_PADDING },
      children: [],
    };
    elkGroups.set(id, group);
    groupFor(subgraph.parent).children?.push(group);
    groupMeta.set(group.id, {
      id: group.id,
      kind: "subgraph",
      label: subgraph.label,
      unit: unit.prefix,
      subgraph,
    });
    return group;
  };
  // A group is created when its first node is reached, so ELK's children
  // stay in source order: the layout's model-order strategies read that
  // order, and a group listed before the start node is placed above it.
  for (const node of unit.graph.nodes) {
    const id = unit.prefix + node.id;
    const constraint =
      node.type === "start"
        ? "FIRST"
        : node.type === "end"
          ? "LAST"
          : undefined;
    groupFor(node.subgraph).children?.push({
      id,
      ...nodeSize(node, unit.notes?.[node.id], options.runs?.[id] ?? 0),
      ...(constraint
        ? {
            layoutOptions: {
              "elk.layered.layering.layerConstraint": constraint,
            },
          }
        : {}),
    });
    const notes = unit.notes?.[node.id];
    nodeMeta.set(id, { unit: unit.prefix, node, ...(notes ? { notes } : {}) });
  }
  const reversed = new Set<string>();
  unit.graph.edges.forEach((edge, i) => {
    const id = `${unit.prefix}e${String(i)}`;
    // A loop's back edge is handed to ELK pointing forward, so its cycle
    // breaking never has to guess which edge of a loop goes back: left to
    // itself it could reverse an edge inside the body and draw the loop
    // upside down. The route is flipped again once it is laid out.
    const back = edge.kind === "back";
    const elkEdge: ElkExtendedEdge = {
      id,
      sources: [unit.prefix + (back ? edge.to : edge.from)],
      targets: [unit.prefix + (back ? edge.from : edge.to)],
    };
    if (back) reversed.add(id);
    if (edge.label !== undefined) {
      const text = truncate(edge.label, EDGE_LABEL_MAX_LENGTH);
      elkEdge.labels = [
        {
          text,
          width: textWidth(text, EDGE_LABEL_CHAR_WIDTH) + EDGE_LABEL_PADDING,
          height: EDGE_LABEL_HEIGHT,
        },
      ];
    }
    root.edges?.push(elkEdge);
    edgeMeta.set(id, {
      id,
      source: unit.prefix + edge.from,
      target: unit.prefix + edge.to,
      edge,
      unit: unit.prefix,
      ...(edge.label === undefined
        ? {}
        : { label: elkEdge.labels?.[0]?.text ?? edge.label }),
    });
  });

  const laid = await elk.layout(root);
  const result: FlowLayout = {
    groups: [],
    nodes: [],
    edges: [],
    width: laid.width ?? 0,
    height: laid.height ?? 0,
    direction: options.direction ?? "TD",
  };
  const walk = (elkNode: ElkNode, parent: string | undefined) => {
    for (const child of elkNode.children ?? []) {
      const box = {
        x: child.x ?? 0,
        y: child.y ?? 0,
        width: child.width ?? 0,
        height: child.height ?? 0,
      };
      const group = groupMeta.get(child.id);
      if (group) {
        result.groups.push({ ...group, ...box, ...(parent ? { parent } : {}) });
        walk(child, child.id);
        continue;
      }
      const meta = nodeMeta.get(child.id);
      if (meta) {
        result.nodes.push({
          id: child.id,
          ...meta,
          ...box,
          ...(parent ? { parent } : {}),
        });
      }
    }
  };
  walk(laid, undefined);

  const collectEdges = (elkNode: ElkNode) => {
    for (const edge of elkNode.edges ?? []) {
      const meta = edgeMeta.get(edge.id);
      if (!meta) continue;
      const points: Point[] = [];
      for (const section of edge.sections ?? []) {
        if (points.length === 0) points.push(section.startPoint);
        points.push(...(section.bendPoints ?? []), section.endPoint);
      }
      if (reversed.has(edge.id)) points.reverse();
      const label = edge.labels?.[0];
      result.edges.push({
        ...meta,
        points,
        ...(label?.x === undefined || label.y === undefined
          ? {}
          : {
              labelPosition: {
                x: label.x + (label.width ?? 0) / 2,
                y: label.y + (label.height ?? 0) / 2,
              },
            }),
      });
    }
    for (const child of elkNode.children ?? []) collectEdges(child);
  };
  collectEdges(laid);
  if (options.lean === "end") mirror(result);
  return result;
}

/**
 * Mirror a laid-out unit across the flow direction (left-right when top-down,
 * top-bottom when left-right). Nodes and groups are relative to their parent,
 * so each is flipped within its parent's box; edges are absolute.
 */
function mirror(layout: FlowLayout): void {
  const across = layout.direction === "LR" ? "y" : "x";
  const extent = across === "x" ? "width" : "height";
  const size = new Map<string, number>(
    layout.groups.map((g) => [g.id, g[extent]]),
  );
  const flip = (box: {
    x: number;
    y: number;
    width: number;
    height: number;
    parent?: string;
  }) => {
    const outer =
      box.parent === undefined
        ? layout[extent]
        : (size.get(box.parent) ?? layout[extent]);
    box[across] = outer - box[across] - box[extent];
  };
  for (const group of layout.groups) flip(group);
  for (const node of layout.nodes) flip(node);
  const point = (p: Point) => {
    p[across] = layout[extent] - p[across];
  };
  for (const edge of layout.edges) {
    for (const p of edge.points) point(p);
    if (edge.labelPosition) point(edge.labelPosition);
  }
}

/** Parents before the workflows they run, otherwise in source order. */
function workflowOrder(list: Unit[], links: readonly ChildLink[]): Unit[] {
  const byPrefix = new Map(list.map((u) => [u.prefix, u]));
  const children = new Map<Unit, Unit[]>();
  const hasParent = new Set<Unit>();
  for (const link of links) {
    const from = byPrefix.get(link.fromUnit);
    const to = byPrefix.get(link.toUnit);
    if (!from || !to || from === to) continue;
    pushTo(children, from, to);
    hasParent.add(to);
  }
  const ordered = new Set<Unit>();
  const visit = (unit: Unit) => {
    if (ordered.has(unit)) return;
    ordered.add(unit);
    for (const child of children.get(unit) ?? []) visit(child);
  };
  for (const unit of list) if (!hasParent.has(unit)) visit(unit);
  for (const unit of list) visit(unit); // cycles of runWorkflow
  return [...ordered];
}

const WORKFLOW_GAP = 96;

/**
 * Lay out a document, workflow or graph. Each workflow of a document is laid
 * out on its own; they are then placed side by side (stacked for `LR`),
 * parents before the workflows they run, with a `runs` connector from each
 * `runWorkflow` step to the child's start.
 */
export async function layoutGraph(
  input: RenderInput,
  options: LayoutOptions = {},
): Promise<FlowLayout> {
  const list = units(input, {
    ...(options.collapse ? { collapse: options.collapse } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
  });
  const elk = await loadElk();
  const [only] = list;
  if (list.length === 1 && only && only.title === undefined) {
    return layoutUnit(elk, only, options, false);
  }

  const links = childLinks(list);
  const ordered = workflowOrder(list, links);
  const laidOut = await Promise.all(
    ordered.map((unit) => layoutUnit(elk, unit, options, true)),
  );
  const across = options.direction !== "LR"; // side by side when top-down
  const result: FlowLayout = {
    groups: [],
    nodes: [],
    edges: [],
    width: 0,
    height: 0,
    direction: options.direction ?? "TD",
  };
  const origin = new Map<string, Point>();
  let offset = 0;
  ordered.forEach((unit, i) => {
    const part = laidOut[i];
    if (!part) return;
    const id = `${unit.prefix}__workflow`;
    const at = across ? { x: offset, y: 0 } : { x: 0, y: offset };
    origin.set(unit.prefix, at);
    result.groups.push({
      id,
      kind: "workflow",
      label: unit.title ?? "",
      unit: unit.prefix,
      ...at,
      width: part.width,
      height: part.height,
    });
    for (const group of part.groups) {
      result.groups.push({ ...group, parent: group.parent ?? id });
    }
    for (const node of part.nodes) {
      result.nodes.push({ ...node, parent: node.parent ?? id });
    }
    for (const edge of part.edges) {
      const shift = (p: Point) => ({ x: p.x + at.x, y: p.y + at.y });
      result.edges.push({
        ...edge,
        points: edge.points.map(shift),
        ...(edge.labelPosition
          ? { labelPosition: shift(edge.labelPosition) }
          : {}),
      });
    }
    offset += (across ? part.width : part.height) + WORKFLOW_GAP;
    result.width = across
      ? offset - WORKFLOW_GAP
      : Math.max(result.width, part.width);
    result.height = across
      ? Math.max(result.height, part.height)
      : offset - WORKFLOW_GAP;
  });

  // `runs` connectors, drawn orthogonally through the gap before the child
  const nodesById = new Map(result.nodes.map((n) => [n.id, n]));
  const groupsById = new Map(result.groups.map((g) => [g.id, g]));
  const absolute = (id: string) => {
    const node = nodesById.get(id);
    if (!node) return undefined;
    let { x, y } = node;
    for (let parent = node.parent; parent;) {
      const group = groupsById.get(parent);
      if (!group) break;
      x += group.x;
      y += group.y;
      parent = group.parent;
    }
    return { x, y, width: node.width, height: node.height };
  };
  links.forEach((link, i) => {
    const from = absolute(link.from);
    const to = absolute(link.to);
    const childAt = origin.get(link.toUnit);
    if (!from || !to || !childAt) return;
    let points: Point[];
    let labelPosition: Point;
    if (across) {
      const startY = from.y + from.height / 2;
      const endY = to.y + to.height / 2;
      const forward = to.x > from.x;
      const sx = forward ? from.x + from.width : from.x;
      const ex = forward ? to.x : to.x + to.width;
      const parentAt = origin.get(link.fromUnit);
      // forward: through the gap before the child; back: before the parent
      const lane = forward
        ? childAt.x - WORKFLOW_GAP / 2
        : (parentAt?.x ?? from.x) - WORKFLOW_GAP / 2;
      points = [
        { x: sx, y: startY },
        { x: lane, y: startY },
        { x: lane, y: endY },
        { x: ex, y: endY },
      ];
      labelPosition = { x: lane, y: (startY + endY) / 2 };
    } else {
      const startX = from.x + from.width / 2;
      const endX = to.x + to.width / 2;
      const lane = childAt.y - WORKFLOW_GAP / 2;
      points = [
        { x: startX, y: from.y + from.height },
        { x: startX, y: lane },
        { x: endX, y: lane },
        { x: endX, y: to.y },
      ];
      labelPosition = { x: (startX + endX) / 2, y: lane };
    }
    result.edges.push({
      id: `__runs${String(i)}`,
      source: link.from,
      target: link.to,
      unit: "",
      label: "runs",
      points,
      labelPosition,
    });
  });
  return result;
}
