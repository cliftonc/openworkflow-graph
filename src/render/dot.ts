import type { GraphEdge, GraphNode, Subgraph } from "../schema.js";
import {
  badgeLines,
  COLORS,
  DEFAULT_MAX_LABEL_LENGTH,
  EMPHASIS,
  childLinks,
  edgeVisited,
  labelLines,
  nesting,
  overlayState,
  STATE_COLORS,
  type RenderInput,
  type RenderOptions,
  type RenderUnit,
  truncate,
  units,
} from "./common.js";

/** Quote a string as a DOT ID or label. */
function quote(text: string): string {
  return `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', String.raw`\"`)
    .replaceAll(/\r?\n/g, String.raw`\n`)}"`;
}

/** A DOT label from display lines. */
function label(lines: string[]): string {
  return quote(lines.join("\n"));
}

function attributes(attrs: Record<string, string | undefined>): string {
  const parts = Object.entries(attrs)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${value}`);
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

const STEP_SHAPES: Record<string, { shape: string; style?: string }> = {
  run: { shape: "box", style: "rounded" },
  runWorkflow: { shape: "box3d" },
  sleep: { shape: "box", style: "rounded,dashed" },
  sendSignal: { shape: "cds" },
  waitForSignal: { shape: "invhouse" },
};

function nodeShape(node: GraphNode): { shape: string; style: string[] } {
  switch (node.type) {
    case "start":
      return { shape: "oval", style: ["filled"] };
    case "end":
    case "return":
      return { shape: "doublecircle", style: [] };
    case "throw":
      return { shape: "octagon", style: [] };
    case "branch":
      return { shape: "diamond", style: [] };
    case "loop":
      return { shape: "hexagon", style: [] };
    case "fork":
    case "join":
      return { shape: "parallelogram", style: [] };
    case "catch":
    case "finally":
      return { shape: "trapezium", style: [] };
    case "opaque":
      return { shape: "note", style: ["dashed"] };
    case "call":
      return { shape: "component", style: [] };
    case "step": {
      const known = STEP_SHAPES[node.kind ?? ""];
      if (known) {
        return {
          shape: known.shape,
          style: known.style ? known.style.split(",") : [],
        };
      }
      // host steps declared with @openworkflow-step
      return { shape: "box", style: ["rounded", "bold"] };
    }
  }
}

function renderNode(
  unit: RenderUnit,
  node: GraphNode,
  max: number,
  indent: string,
): string {
  const { shape, style } = nodeShape(node);
  let fillcolor = node.type === "start" ? '"#eeeeee"' : undefined;
  let color = node.type === "throw" ? quote(COLORS.error) : undefined;
  let penwidth: string | undefined;
  const state = overlayState(unit.overlay, node.id);
  if (state) {
    const colors = STATE_COLORS[state];
    fillcolor = quote(colors.fill);
    color = quote(colors.stroke);
    if (!style.includes("filled")) {
      style.push("filled");
    }
    if (EMPHASIS[state] === "thick") {
      penwidth = "3";
    }
    if (EMPHASIS[state] === "dashed") {
      style.push("dashed");
      penwidth = "2";
    }
  }
  if (node.type === "opaque") {
    color ??= quote(COLORS.muted);
  }
  return `${indent}${quote(unit.prefix + node.id)}${attributes({
    label: label([
      ...labelLines(node, max),
      ...badgeLines(unit.overlay, node, max),
    ]),
    shape,
    style: style.length > 0 ? quote([...new Set(style)].join(",")) : undefined,
    fillcolor,
    color,
    penwidth,
  })};`;
}

function renderEdge(unit: RenderUnit, edge: GraphEdge, max: number): string {
  const visited = edgeVisited(unit.overlay, edge);
  return `  ${quote(unit.prefix + edge.from)} -> ${quote(unit.prefix + edge.to)}${attributes(
    {
      label:
        edge.label === undefined
          ? undefined
          : label([truncate(edge.label, max)]),
      style:
        edge.kind === "error"
          ? "dashed"
          : edge.kind === "back"
            ? "bold"
            : undefined,
      color: visited
        ? quote(COLORS.visitedEdge)
        : edge.kind === "error"
          ? quote(COLORS.error)
          : undefined,
      penwidth: visited ? "2" : undefined,
    },
  )};`;
}

function renderCluster(
  unit: RenderUnit,
  subgraph: Subgraph,
  tree: ReturnType<typeof nesting>,
  max: number,
  indent: string,
): string[] {
  const lines = [
    `${indent}subgraph ${quote(`cluster_${unit.prefix}${subgraph.id}`)} {`,
    `${indent}  label=${label([subgraph.label])};`,
    `${indent}  style="rounded,dashed";`,
    `${indent}  color=${quote(COLORS.muted)};`,
  ];
  lines.push(...renderContents(unit, subgraph.id, tree, max, `${indent}  `));
  lines.push(`${indent}}`);
  return lines;
}

function renderContents(
  unit: RenderUnit,
  key: string,
  tree: ReturnType<typeof nesting>,
  max: number,
  indent: string,
): string[] {
  const lines: string[] = [];
  for (const node of tree.nodes.get(key) ?? []) {
    lines.push(renderNode(unit, node, max, indent));
  }
  for (const subgraph of tree.subgraphs.get(key) ?? []) {
    lines.push(...renderCluster(unit, subgraph, tree, max, indent));
  }
  return lines;
}

/**
 * Render as a Graphviz `digraph`. Helper subgraphs become `cluster_*`
 * subgraphs; a document renders each workflow as a cluster, with dashed
 * edges from `runWorkflow` steps to the child workflows it contains.
 */
export function toDot(input: RenderInput, options: RenderOptions = {}): string {
  const max = options.maxLabelLength ?? DEFAULT_MAX_LABEL_LENGTH;
  const list = units(input, options);
  const single = list.length === 1 && list[0]?.prefix === "";
  const name = single ? (list[0]?.name ?? "workflow") : "workflows";
  const lines = [
    `digraph ${quote(name)} {`,
    `  rankdir=${options.direction === "LR" ? "LR" : "TB"};`,
    `  node [fontname="Helvetica", fontsize=10];`,
    `  edge [fontname="Helvetica", fontsize=9];`,
  ];
  for (const unit of list) {
    const tree = nesting(unit.graph);
    if (unit.title === undefined) {
      lines.push(...renderContents(unit, "", tree, max, "  "));
    } else {
      lines.push(
        `  subgraph ${quote(`cluster_${unit.prefix}workflow`)} {`,
        `    label=${label([unit.title])};`,
        ...renderContents(unit, "", tree, max, "    "),
        "  }",
      );
    }
  }
  for (const unit of list) {
    for (const edge of unit.graph.edges) {
      lines.push(renderEdge(unit, edge, max));
    }
  }
  for (const link of childLinks(list)) {
    lines.push(
      `  ${quote(link.from)} -> ${quote(link.to)} [style=dashed, color=${quote(COLORS.muted)}, label="runs"];`,
    );
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}
