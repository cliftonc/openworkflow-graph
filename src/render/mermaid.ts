import type { GraphNode, Subgraph } from "../schema.js";
import {
  COLORS,
  childLinks,
  edgeVisited,
  labelLines,
  nesting,
  overlayState,
  type RenderInput,
  type RenderOptions,
  type RenderUnit,
  truncate,
  units,
} from "./common.js";

/**
 * Escape text for a double-quoted Mermaid string. Mermaid decodes `#name;`
 * and `#code;` entities inside labels, so `#` itself is escaped first.
 */
function escape(text: string): string {
  return text
    .replaceAll("#", "#35;")
    .replaceAll('"', "#quot;")
    .replaceAll("<", "#lt;")
    .replaceAll(">", "#gt;")
    .replaceAll("|", "#124;")
    .replaceAll("`", "#96;")
    .replaceAll(/\r?\n/g, " ");
}

function quote(lines: string[]): string {
  return `"${lines.map((line) => escape(line)).join("<br/>")}"`;
}

const STEP_SHAPES: Record<string, [string, string]> = {
  run: ["(", ")"],
  runWorkflow: ["[[", "]]"],
  sleep: ["[/", "\\]"],
  sendSignal: [">", "]"],
  waitForSignal: ["[\\", "\\]"],
};

function brackets(node: GraphNode): [string, string] {
  switch (node.type) {
    case "start":
      return ["([", "])"];
    case "end":
    case "return":
      return ["(((", ")))"];
    case "branch":
      return ["{", "}"];
    case "loop":
      return ["{{", "}}"];
    case "fork":
    case "join":
      return ["[/", "/]"];
    case "catch":
    case "finally":
      return ["[\\", "/]"];
    case "call":
      return ["[[", "]]"];
    case "step":
      return Object.hasOwn(STEP_SHAPES, node.kind ?? "")
        ? (STEP_SHAPES[node.kind ?? ""] ?? ["[", "]"])
        : ["[", "]"];
    default:
      return ["[", "]"];
  }
}

const CLASS_DEFS: Record<string, string> = {
  opaque: `fill:#f4f4f4,stroke:${COLORS.muted},stroke-dasharray:4 3`,
  throw: `stroke:${COLORS.error},color:${COLORS.error}`,
  host: "stroke-width:2px",
  visited: `fill:${COLORS.visited.fill},stroke:${COLORS.visited.stroke}`,
  current: `fill:${COLORS.current.fill},stroke:${COLORS.current.stroke},stroke-width:3px`,
  parked: `fill:${COLORS.parked.fill},stroke:${COLORS.parked.stroke},stroke-width:2px,stroke-dasharray:5 3`,
};

function nodeClass(unit: RenderUnit, node: GraphNode): string | undefined {
  const state = overlayState(unit.overlay, node.id);
  if (state) {
    return state;
  }
  if (node.type === "opaque") {
    return "opaque";
  }
  if (node.type === "throw") {
    return "throw";
  }
  if (node.type === "step" && !Object.hasOwn(STEP_SHAPES, node.kind ?? "")) {
    return "host";
  }
  return undefined;
}

function renderContents(
  unit: RenderUnit,
  key: string,
  tree: ReturnType<typeof nesting>,
  max: number,
  indent: string,
  lines: string[],
): void {
  for (const node of tree.nodes.get(key) ?? []) {
    const [open, close] = brackets(node);
    lines.push(
      `${indent}${unit.prefix}${node.id}${open}${quote(labelLines(node, max))}${close}`,
    );
  }
  for (const subgraph of tree.subgraphs.get(key) ?? []) {
    renderSubgraph(unit, subgraph, tree, max, indent, lines);
  }
}

function renderSubgraph(
  unit: RenderUnit,
  subgraph: Subgraph,
  tree: ReturnType<typeof nesting>,
  max: number,
  indent: string,
  lines: string[],
): void {
  lines.push(
    `${indent}subgraph ${unit.prefix}${subgraph.id} [${quote([truncate(subgraph.label, max)])}]`,
  );
  renderContents(unit, subgraph.id, tree, max, `${indent}  `, lines);
  lines.push(`${indent}end`);
}

/**
 * Render as a Mermaid `flowchart`. Helper subgraphs become `subgraph`
 * blocks; a document renders each workflow as a subgraph, with dotted links
 * from `runWorkflow` steps to the child workflows it contains.
 */
export function toMermaid(
  input: RenderInput,
  options: RenderOptions = {},
): string {
  const max = options.maxLabelLength ?? 60;
  const list = units(input, options);
  const lines = [`flowchart ${options.direction ?? "TD"}`];
  for (const unit of list) {
    const tree = nesting(unit.graph);
    if (unit.title === undefined) {
      renderContents(unit, "", tree, max, "  ", lines);
    } else {
      lines.push(`  subgraph ${unit.prefix}workflow [${quote([unit.title])}]`);
      renderContents(unit, "", tree, max, "    ", lines);
      lines.push("  end");
    }
  }
  const visitedLinks: number[] = [];
  const errorLinks: number[] = [];
  let index = 0;
  for (const unit of list) {
    for (const edge of unit.graph.edges) {
      const arrow = edge.kind === "error" ? "-.->" : "-->";
      const text =
        edge.label === undefined
          ? ""
          : `|${quote([truncate(edge.label, max)])}|`;
      lines.push(
        `  ${unit.prefix}${edge.from} ${arrow}${text} ${unit.prefix}${edge.to}`,
      );
      if (edgeVisited(unit.overlay, edge)) {
        visitedLinks.push(index);
      } else if (edge.kind === "error") {
        errorLinks.push(index);
      }
      index += 1;
    }
  }
  for (const link of childLinks(list)) {
    lines.push(`  ${link.from} -.->|"runs"| ${link.to}`);
    index += 1;
  }
  const classes = new Map<string, string[]>();
  for (const unit of list) {
    for (const node of unit.graph.nodes) {
      const name = nodeClass(unit, node);
      if (name) {
        classes.set(name, [
          ...(classes.get(name) ?? []),
          unit.prefix + node.id,
        ]);
      }
    }
  }
  for (const [name, ids] of classes) {
    lines.push(
      `  classDef ${name} ${CLASS_DEFS[name] ?? ""}`,
      `  class ${ids.join(",")} ${name}`,
    );
  }
  if (errorLinks.length > 0) {
    lines.push(`  linkStyle ${errorLinks.join(",")} stroke:${COLORS.error}`);
  }
  if (visitedLinks.length > 0) {
    lines.push(
      `  linkStyle ${visitedLinks.join(",")} stroke:${COLORS.visited.stroke},stroke-width:2px`,
    );
  }
  return `${lines.join("\n")}\n`;
}
