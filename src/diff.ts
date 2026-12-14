/**
 * Compare two graphs of the same workflow and say whether the change is safe
 * for runs that were parked under the old code.
 *
 * OpenWorkflow replays a run from the top and memoizes steps by name. A run
 * survives a deploy only while it is parked (sleeping or waiting for a
 * signal), so what matters is what a parked run has already recorded: the
 * steps that can run BEFORE a park point. Changes after every park point are
 * new to a resumed run and need no ceremony.
 *
 * - `fail`: a step that can run before a park point was removed (without a
 *   `renamedFrom` on its replacement) or changed kind. A parked run recorded
 *   it, and resumed code no longer asks for it the same way.
 * - `warn`: a step was added before a park point, or the flow (edges,
 *   conditions, order) before a park point changed. A resumed run can take a
 *   new path, running steps its history lacks.
 * - `info`: everything else that changed, including every change in a
 *   workflow with no park point at all.
 *
 * Reads only the JSON, so it is safe in a browser.
 */
import { toMermaid } from "./render/mermaid.js";
import type { GraphNode, StepName, WorkflowGraph } from "./schema.js";

export type DiffSeverity = "info" | "warn" | "fail";

export type ChangeType =
  | "added"
  | "removed"
  | "renamed"
  | "kind-changed"
  | "flow-changed"
  | "version-changed";

export interface GraphChange {
  type: ChangeType;
  severity: DiffSeverity;
  /** The step's name (its patterns joined by `|`), for step changes. */
  step?: string;
  /** For `renamed`: the name the step was renamed from. */
  from?: string;
  /** For `kind-changed`: the kinds before and after. */
  kinds?: { before: string[]; after: string[] };
  /** Park points the step (or the changed flow) can run before. */
  parkPoints: string[];
  message: string;
}

export interface GraphDiff {
  workflow: string | null;
  /**
   * `unchanged` when nothing in the flow changed, else the worst severity:
   * `changed` (info only), `warn` or `fail`.
   */
  verdict: "unchanged" | "changed" | "warn" | "fail";
  changes: GraphChange[];
  /** The park points of each graph, by name. */
  parkPoints: { before: string[]; after: string[] };
}

export interface DiffOptions {
  /**
   * Step kinds at which a run parks. Default: OpenWorkflow's `sleep` and
   * `waitForSignal`. A host adds the kinds of its own tagged steps that park,
   * such as an approval gate.
   */
  parkKinds?: readonly string[];
}

export const DEFAULT_PARK_KINDS: readonly string[] = ["sleep", "waitForSignal"];

/** A step's identity across versions: its name, independent of layout. */
function stepKey(name: StepName | undefined): string {
  if (!name) {
    return "";
  }
  return name.patterns.length > 0
    ? name.patterns.toSorted().join("|")
    : name.text;
}

const isStep = (node: GraphNode): boolean => node.type === "step";

interface Analysis {
  graph: WorkflowGraph;
  nodes: Map<string, GraphNode>;
  /** step key → the kinds it appears with */
  steps: Map<string, Set<string>>;
  /** step key → node ids */
  stepNodes: Map<string, string[]>;
  /** node id → names of the park points reachable from it (itself included) */
  parksAhead: Map<string, string[]>;
  parkNames: string[];
  renamedFrom: Map<string, string>;
}

function analyse(
  graph: WorkflowGraph,
  parkKinds: ReadonlySet<string>,
): Analysis {
  const nodes = new Map(graph.graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, string[]>();
  for (const edge of graph.graph.edges) {
    const list = out.get(edge.from) ?? [];
    list.push(edge.to);
    out.set(edge.from, list);
  }
  const steps = new Map<string, Set<string>>();
  const stepNodes = new Map<string, string[]>();
  const renamedFrom = new Map<string, string>();
  const parks: GraphNode[] = [];
  for (const node of graph.graph.nodes) {
    if (!isStep(node)) {
      continue;
    }
    const key = stepKey(node.name);
    const kinds = steps.get(key) ?? new Set<string>();
    kinds.add(node.kind ?? "step");
    steps.set(key, kinds);
    stepNodes.set(key, [...(stepNodes.get(key) ?? []), node.id]);
    if (node.renamedFrom) {
      renamedFrom.set(stepKey(node.renamedFrom), key);
    }
    if (parkKinds.has(node.kind ?? "")) {
      parks.push(node);
    }
  }
  // Forward reachability from each node, following every edge (back and
  // error edges included: a loop can come round to a park point).
  const parksAhead = new Map<string, string[]>();
  for (const node of graph.graph.nodes) {
    const seen = new Set<string>([node.id]);
    const queue = [node.id];
    const found = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift() as string;
      const current = nodes.get(id);
      if (current && isStep(current) && parkKinds.has(current.kind ?? "")) {
        found.add(stepKey(current.name));
      }
      for (const next of out.get(id) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    parksAhead.set(node.id, [...found].toSorted());
  }
  return {
    graph,
    nodes,
    steps,
    stepNodes,
    parksAhead,
    parkNames: [...new Set(parks.map((p) => stepKey(p.name)))].toSorted(),
    renamedFrom,
  };
}

/** The park points any node of `key` can run before. */
function parksBefore(a: Analysis, key: string): string[] {
  const all = new Set<string>();
  for (const id of a.stepNodes.get(key) ?? []) {
    for (const park of a.parksAhead.get(id) ?? []) {
      all.add(park);
    }
  }
  return [...all].toSorted();
}

/**
 * A layout-free description of a node: what it is, never where. `alias`
 * maps an accepted rename's new name back to its old one, so a rename alone
 * leaves the flow unchanged.
 */
function nodeKey(
  node: GraphNode | undefined,
  alias: ReadonlyMap<string, string>,
): string {
  if (!node) {
    return "?";
  }
  if (node.type !== "step") {
    return `${node.type}:${node.label}`;
  }
  const key = stepKey(node.name);
  return `step:${node.kind ?? "step"}:${alias.get(key) ?? key}`;
}

/** The flow as a sorted multiset of edges, optionally only between nodes that precede a park point. */
function flowSignature(
  a: Analysis,
  prePark: boolean,
  alias: ReadonlyMap<string, string> = new Map(),
): string[] {
  const keep = (id: string) =>
    !prePark || (a.parksAhead.get(id)?.length ?? 0) > 0;
  const key = (id: string) => nodeKey(a.nodes.get(id), alias);
  return a.graph.graph.edges
    .filter((e) => keep(e.from) && keep(e.to))
    .map(
      (e) =>
        `${key(e.from)} -${e.kind}${e.label === undefined ? "" : `[${e.label}]`}-> ${key(e.to)}`,
    )
    .toSorted();
}

const sameList = (x: readonly string[], y: readonly string[]) =>
  x.length === y.length && x.every((v, i) => v === y[i]);

const quote = (s: string) => `\`${s}\``;
const list = (names: readonly string[]) => names.map(quote).join(", ");
const SEVERITY_ORDER: Record<DiffSeverity, number> = {
  info: 0,
  warn: 1,
  fail: 2,
};

/**
 * Compare `before` and `after`, two graphs of one workflow. Node ids and
 * source spans are ignored: moving code around changes nothing.
 */
export function diffWorkflows(
  before: WorkflowGraph,
  after: WorkflowGraph,
  options: DiffOptions = {},
): GraphDiff {
  const parkKinds = new Set(options.parkKinds ?? DEFAULT_PARK_KINDS);
  const a = analyse(before, parkKinds);
  const b = analyse(after, parkKinds);
  const name = after.name ?? before.name;
  const changes: GraphChange[] = [];
  const add = (change: GraphChange) => changes.push(change);

  if ((before.version ?? "") !== (after.version ?? "")) {
    add({
      type: "version-changed",
      severity: "info",
      parkPoints: [],
      message: `version ${quote(before.version ?? "(none)")} → ${quote(after.version ?? "(none)")}: parked runs stay on the old version's code`,
    });
  }

  /** new name → old name, for every rename `renamedFrom` makes safe */
  const renames = new Map<string, string>();
  for (const [key, kinds] of a.steps) {
    if (b.steps.has(key)) {
      const kindsAfter = b.steps.get(key) as Set<string>;
      const x = [...kinds].toSorted();
      const y = [...kindsAfter].toSorted();
      if (!sameList(x, y)) {
        const parks = parksBefore(a, key);
        add({
          type: "kind-changed",
          severity: parks.length > 0 ? "fail" : "info",
          step: key,
          kinds: { before: x, after: y },
          parkPoints: parks,
          message:
            parks.length > 0
              ? `step ${quote(key)} changed kind (${x.join(", ")} → ${y.join(", ")}) but can run before park point ${list(parks)}. Rename it, or bump the workflow version.`
              : `step ${quote(key)} changed kind (${x.join(", ")} → ${y.join(", ")})`,
        });
      }
      continue;
    }
    const target = b.renamedFrom.get(key);
    if (target !== undefined) {
      renames.set(target, key);
      add({
        type: "renamed",
        severity: "info",
        step: target,
        from: key,
        parkPoints: [],
        message: `step ${quote(key)} renamed to ${quote(target)} (renamedFrom keeps its recorded history)`,
      });
      continue;
    }
    const parks = parksBefore(a, key);
    add({
      type: "removed",
      severity: parks.length > 0 ? "fail" : "info",
      step: key,
      parkPoints: parks,
      message:
        parks.length > 0
          ? `step ${quote(key)} removed but reachable before park point ${list(parks)}. Add renamedFrom to the step that replaces it, or bump the workflow version.`
          : `step ${quote(key)} removed`,
    });
  }

  for (const key of b.steps.keys()) {
    if (a.steps.has(key) || renames.has(key)) {
      continue;
    }
    const parks = parksBefore(b, key);
    add({
      type: "added",
      severity: parks.length > 0 ? "warn" : "info",
      step: key,
      parkPoints: parks,
      message:
        parks.length > 0
          ? `step ${quote(key)} added before park point ${list(parks)}: a run parked there runs it on resume. It must be idempotent and make sense mid-run, or bump the workflow version.`
          : `step ${quote(key)} added`,
    });
  }

  const preParkChanged = !sameList(
    flowSignature(a, true),
    flowSignature(b, true, renames),
  );
  // A step change before a park point already explains a changed pre-park
  // flow; report the flow on its own only when no step change does.
  const stepsExplainIt = changes.some((c) => c.severity !== "info");
  if (preParkChanged && !stepsExplainIt) {
    const parks = [...new Set([...a.parkNames, ...b.parkNames])].toSorted();
    add({
      type: "flow-changed",
      severity: "warn",
      parkPoints: parks,
      message: `the flow before park point ${list(parks)} changed (edges, conditions or order): a resumed run can take a path its history lacks. Check it, or bump the workflow version.`,
    });
  } else if (
    changes.length === 0 &&
    !sameList(flowSignature(a, false), flowSignature(b, false, renames))
  ) {
    add({
      type: "flow-changed",
      severity: "info",
      parkPoints: [],
      message: "flow changed",
    });
  }

  const worst = changes.reduce<DiffSeverity | undefined>(
    (w, c) =>
      w === undefined || SEVERITY_ORDER[c.severity] > SEVERITY_ORDER[w]
        ? c.severity
        : w,
    undefined,
  );
  return {
    workflow: name,
    verdict:
      worst === undefined ? "unchanged" : worst === "info" ? "changed" : worst,
    changes,
    parkPoints: { before: a.parkNames, after: b.parkNames },
  };
}

/**
 * A Markdown report: one line when the change is quiet, the changes plus
 * before/after Mermaid diagrams on a warn or a fail.
 */
export function diffToMarkdown(
  diff: GraphDiff,
  before: WorkflowGraph,
  after: WorkflowGraph,
): string {
  const title = diff.workflow ?? "(unnamed workflow)";
  if (diff.verdict === "unchanged") {
    return `**${title}**: flow unchanged\n`;
  }
  if (diff.verdict === "changed") {
    return `**${title}**: flow changed (${String(diff.changes.length)} change(s), none before a park point)\n`;
  }
  const icon = diff.verdict === "fail" ? "❌" : "⚠️";
  const lines = [`### ${icon} ${title}: ${diff.verdict}`, ""];
  for (const change of diff.changes.toSorted(
    (x, y) => SEVERITY_ORDER[y.severity] - SEVERITY_ORDER[x.severity],
  )) {
    lines.push(`- **${change.severity}** ${change.message}`);
  }
  lines.push(
    "",
    "<details><summary>Before</summary>",
    "",
    "```mermaid",
    toMermaid(before).trimEnd(),
    "```",
    "",
    "</details>",
    "",
    "<details><summary>After</summary>",
    "",
    "```mermaid",
    toMermaid(after).trimEnd(),
    "```",
    "",
    "</details>",
    "",
  );
  return lines.join("\n");
}
