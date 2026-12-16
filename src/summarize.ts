/**
 * A summary of a workflow graph, for people.
 *
 * The extracted graph is faithful to the code: every helper call is a frame,
 * every `if` is a branch, every step is a node. That is what step matching
 * and `diffWorkflows` need, and on a real workflow it is far too much to
 * read: most of it is bookkeeping (status messages, `if (!ok) return`
 * guards, helpers wrapping one step). `summarize` derives a smaller graph
 * that keeps the steps and the decisions between them:
 *
 * 1. Steps of the kinds in `hide` are removed, their edges joined up.
 * 2. Branches are folded, repeatedly, until nothing changes:
 *    - a branch whose arms all reach the same node is removed;
 *    - a guard, a branch with one arm straight to a `return` or `throw`, is
 *      folded into the step before it as a note ("stops if …");
 *    - a condition, a branch around a single step whose other arm skips it,
 *      is folded into that step as a note ("only if …").
 * 3. While more than `maxNodes` nodes remain, the largest innermost helper
 *    frame is collapsed into one `call` node noting how many steps it holds,
 *    and step 2 runs again. A frame holding a step of a `keep` kind is never
 *    collapsed. Innermost first keeps the workflow's outline: a
 *    pipeline's stages stay visible while the retry and fan-out machinery
 *    inside one stage becomes a box. The workflow function's own body is
 *    never collapsed.
 * 4. Frames left with fewer than two nodes are dissolved into their parent.
 *
 * The extracted graph is not changed. `mapping` says which shown node stands
 * for each removed one, so a run overlay can be moved onto the summary the
 * way `collapse` moves one onto a collapsed helper.
 */
import type { Graph, GraphEdge, GraphNode, Subgraph } from "./schema.js";

export interface SummaryOptions {
  /** Step kinds to leave out, e.g. `["notify"]`. Default: none. */
  hide?: readonly string[];
  /**
   * While the summary draws more nodes than this, collapse the largest
   * innermost helper frame into one `call` node. Default 30; `0` or
   * `Infinity` turns it off.
   */
  maxNodes?: number;
  /**
   * Step kinds that must stay drawn, e.g. `["agent"]`: a helper frame holding
   * one is never collapsed into a `call` node, so it stays a frame around
   * them (helpers inside it without one still collapse). For steps a reader
   * opens, such as an agent turn with a transcript. Default: none. The
   * summary may then draw more than `maxNodes`.
   */
  keep?: readonly string[];
  /** Fold guards into the step before them. Default true. */
  foldGuards?: boolean;
  /** Fold optional steps' conditions into the step. Default true. */
  foldConditions?: boolean;
}

/**
 * Something the summary folded into a node:
 *
 * - `guard`: the run stops here when `text` holds (a folded early return)
 * - `condition`: the node runs only when `text` holds
 * - `collapsed`: a collapsed helper; `text` says how many steps it holds
 */
export interface NodeNote {
  kind: "guard" | "condition" | "collapsed";
  text: string;
}

export interface GraphSummary {
  graph: Graph;
  /** Notes by node id. */
  notes: Record<string, NodeNote[]>;
  /** Each removed node id, to the id of the shown node that stands for it. */
  mapping: Map<string, string>;
  /**
   * The removed nodes whose run state the stand-in takes on: the steps inside
   * a collapsed helper, and a helper's second copy. A hidden step or a folded
   * branch only moves the run's path: its state would count it as a run of
   * the step beside it.
   */
  carried: Set<string>;
}

const DEFAULT_MAX_NODES = 30;
const TERMINAL = new Set(["return", "throw"]);
/** Edge kinds that carry loop or parallel structure; they win when edges join. */
const STRUCTURAL = new Set(["back", "exit", "loop", "fork", "join", "error"]);

export function summarize(
  graph: Graph,
  options: SummaryOptions = {},
): GraphSummary {
  const hide = new Set(options.hide ?? []);
  const keep = new Set(options.keep ?? []);
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES;
  const nodes = new Map(graph.nodes.map((n) => [n.id, { ...n }]));
  let edges: GraphEdge[] = graph.edges.map((e) => ({ ...e }));
  let subgraphs: Subgraph[] = graph.subgraphs.map((s) => ({ ...s }));
  const notes: Record<string, NodeNote[]> = {};
  const removedTo = new Map<string, string>();
  const carried = new Set<string>();

  const incoming = (id: string) => edges.filter((e) => e.to === id);
  const outgoing = (id: string) => edges.filter((e) => e.from === id);
  const note = (id: string, value: NodeNote) => {
    (notes[id] ??= []).push(value);
  };

  /** Remove a node, joining each incoming edge to each outgoing one. */
  const bypass = (id: string) => {
    const ins = incoming(id);
    const outs = outgoing(id);
    edges = edges.filter((e) => e.from !== id && e.to !== id);
    for (const i of ins) {
      for (const o of outs) {
        edges.push(joinEdges(i, o));
      }
    }
    const first = ins[0] ?? outs[0];
    if (first) removedTo.set(id, first === ins[0] ? first.from : first.to);
    nodes.delete(id);
    delete notes[id];
  };

  const foldGuards = options.foldGuards ?? true;
  const foldConditions = options.foldConditions ?? true;

  /** Drop, and fold into notes, the branches a reader doesn't need drawn. */
  const fold = () => {
    let changed = true;
    while (changed) {
      changed = false;
      edges = dedupe(edges);
      for (const node of Array.from(nodes.values())) {
        if (node.type !== "branch" || !nodes.has(node.id)) continue;
        if (foldBranch(node.id)) changed = true;
      }
    }
  };

  const foldBranch = (id: string): boolean => {
    const outs = outgoing(id);
    const targets = [...new Set(outs.map((e) => e.to))];
    if (targets.length <= 1) {
      bypass(id);
      return true;
    }
    if (targets.length !== 2) return false;
    const preds = [...new Set(incoming(id).map((e) => e.from))];
    const [a, b] = targets as [string, string];

    // a guard: one arm goes straight to a return or throw
    if (foldGuards && preds.length === 1) {
      const pred = nodes.get(preds[0] as string);
      const exit = [a, b].find((t) => TERMINAL.has(nodes.get(t)?.type ?? ""));
      const stay = exit === a ? b : a;
      if (
        pred &&
        exit &&
        !TERMINAL.has(nodes.get(stay)?.type ?? "") &&
        (pred.type === "step" || pred.type === "call")
      ) {
        const arm = outs.find((e) => e.to === exit);
        note(pred.id, { kind: "guard", text: arm?.label ?? "…" });
        edges = edges.filter((e) => !(e.from === id && e.to === exit));
        // the arm that goes on is now the plain path
        edges = edges.map((e) => (e.from === id ? plain(e) : e));
        if (incoming(exit).length === 0) {
          nodes.delete(exit);
          removedTo.set(exit, pred.id);
        }
        bypass(id);
        return true;
      }
    }

    // a condition: one arm runs a single step, the other skips it
    if (foldConditions) {
      for (const [step, skip] of [
        [a, b],
        [b, a],
      ] as const) {
        const x = nodes.get(step);
        if (!x || (x.type !== "step" && x.type !== "call")) continue;
        const xIn = [...new Set(incoming(step).map((e) => e.from))];
        const xOut = [...new Set(outgoing(step).map((e) => e.to))];
        if (xIn.length !== 1 || xOut.length !== 1 || xOut[0] !== skip) {
          continue;
        }
        const arm = outs.find((e) => e.to === step);
        note(step, { kind: "condition", text: arm?.label ?? "…" });
        edges = edges.filter((e) => !(e.from === id && e.to === skip));
        edges = edges.map((e) => (e.from === id ? plain(e) : e));
        bypass(id);
        return true;
      }
    }
    return false;
  };

  const frames = new Map(subgraphs.map((s) => [s.id, s]));
  const within = (node: GraphNode, frame: string): boolean => {
    for (let s = node.subgraph ? frames.get(node.subgraph) : undefined; s;) {
      if (s.id === frame) return true;
      s = s.parent ? frames.get(s.parent) : undefined;
    }
    return false;
  };
  /** Steps a call node stands for, by its id. */
  const stepsInside = new Map<string, number>();

  /**
   * The frame to collapse next: of the frames with no frame inside them,
   * the one drawing the most nodes. Never the workflow function's own body.
   */
  const largestInnerFrame = (): string | undefined => {
    const sizes = new Map<string, number>();
    for (const f of frames.values()) {
      let n = 0;
      for (const node of nodes.values()) if (within(node, f.id)) n++;
      if (n > 0) sizes.set(f.id, n);
    }
    // frames of one node or none (left by hidden steps) don't count as inside
    const parents = new Set(
      [...frames.values()]
        .filter((f) => (sizes.get(f.id) ?? 0) > 1)
        .map((f) => f.parent)
        .filter(Boolean),
    );
    // frames holding a step that must stay drawn
    const kept = new Set<string>();
    if (keep.size > 0) {
      for (const node of nodes.values()) {
        if (node.type !== "step" || !keep.has(node.kind ?? "")) continue;
        for (const f of frames.values()) if (within(node, f.id)) kept.add(f.id);
      }
    }
    let best: string | undefined;
    let size = 1; // a frame of one node gains nothing from collapsing
    for (const [id, n] of sizes) {
      const f = frames.get(id);
      if (!f?.parent || parents.has(id) || kept.has(id)) continue;
      if (n > size) {
        best = id;
        size = n;
      }
    }
    return best;
  };

  /** Replace a frame's nodes with one `call` node, id = the frame's id. */
  const collapse = (id: string) => {
    const frame = frames.get(id);
    if (!frame) return;
    let steps = 0;
    const members = new Set<string>();
    for (const node of nodes.values()) {
      if (!within(node, id)) continue;
      members.add(node.id);
      if (node.type === "step") steps++;
      steps += stepsInside.get(node.id) ?? 0;
    }
    for (const m of members) {
      nodes.delete(m);
      delete notes[m];
      removedTo.set(m, id);
      carried.add(m);
    }
    nodes.set(id, {
      id,
      type: "call",
      label: frame.label,
      ...(frame.parent ? { subgraph: frame.parent } : {}),
      span: frame.span,
    });
    stepsInside.set(id, steps);
    note(id, {
      kind: "collapsed",
      text: `${String(steps)} step${steps === 1 ? "" : "s"}`,
    });
    const at = (n: string) => (members.has(n) ? id : n);
    edges = edges
      .map((e) => {
        // an edge leaving the frame from inside it (a loop's exit, a join)
        // describes the frame's internals: from outside it is plain flow
        if (members.has(e.from) && !members.has(e.to)) {
          return { from: id, to: e.to, kind: "next" as const };
        }
        return { ...e, from: at(e.from), to: at(e.to) };
      })
      .filter((e) => e.from !== e.to);
    frames.delete(id);
    subgraphs = subgraphs.filter((s) => s.id !== id);
  };

  /**
   * Draw a helper called at two places once, when both copies hold the same
   * steps in the same shape and lead to the same place: the second copy's
   * callers point at the first. The full graph keeps both, one per call site.
   */
  const order = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const membersOf = (frame: string) =>
    [...nodes.values()]
      .filter((n) => within(n, frame))
      .toSorted((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
  const shape = (n: GraphNode) =>
    `${n.type}|${n.kind ?? ""}|${n.label}|${JSON.stringify(notes[n.id] ?? [])}`;
  const mergeTwins = (): boolean => {
    const list = [...frames.values()];
    for (const [i, a] of list.entries()) {
      const am = membersOf(a.id);
      if (am.length === 0) continue;
      for (const b of list.slice(i + 1)) {
        if (b.label !== a.label || b.parent !== a.parent) continue;
        const bm = membersOf(b.id);
        if (bm.length !== am.length) continue;
        if (bm.some((n, k) => shape(n) !== shape(am[k] as GraphNode))) continue;
        const twin = new Map(bm.map((n, k) => [n.id, (am[k] as GraphNode).id]));
        const inA = new Set(am.map((n) => n.id));
        const aEdges = new Set(
          edges.filter((e) => inA.has(e.from)).map(edgeKey),
        );
        // every edge leaving a node of the copy must leave its twin alike
        const same = edges
          .filter((e) => twin.has(e.from))
          .every((e) =>
            aEdges.has(
              edgeKey({
                ...e,
                from: twin.get(e.from) ?? e.from,
                to: twin.get(e.to) ?? e.to,
              }),
            ),
          );
        if (!same) continue;
        edges = edges.filter((e) => !twin.has(e.from));
        // the edges are this summary's own copies: retarget them in place
        for (const e of edges) e.to = twin.get(e.to) ?? e.to;
        for (const [from, to] of twin) {
          nodes.delete(from);
          delete notes[from];
          removedTo.set(from, to);
          carried.add(from);
        }
        for (const f of Array.from(frames.values())) {
          if (f.id === b.id || f.parent === b.id) frames.delete(f.id);
        }
        subgraphs = subgraphs.filter((f) => frames.has(f.id));
        return true;
      }
    }
    return false;
  };

  // 1. hidden step kinds
  for (const node of Array.from(nodes.values())) {
    if (node.type === "step" && node.kind && hide.has(node.kind)) {
      bypass(node.id);
    }
  }

  // 2. fold branches, then draw twin helpers once, then 3. collapse
  // frames while over budget
  fold();
  while (mergeTwins()) fold();
  if (maxNodes > 0 && Number.isFinite(maxNodes)) {
    while (nodes.size > maxNodes) {
      const frame = largestInnerFrame();
      if (!frame) break;
      collapse(frame);
      fold();
    }
  }
  edges = dedupe(edges);

  // a guard on a node that only leads to the end says nothing: both ways stop
  for (const [id, list] of Object.entries(notes)) {
    const next = outgoing(id).map((e) => nodes.get(e.to)?.type ?? "");
    if (next.length > 0 && next.every((t) => TERMINAL.has(t) || t === "end")) {
      const rest = list.filter((n) => n.kind !== "guard");
      if (rest.length > 0) notes[id] = rest;
      else delete notes[id];
      edges = edges.map((e) => (e.from === id ? plain(e) : e));
    }
  }

  // 4. frames with fewer than two nodes
  const byId = new Map(subgraphs.map((s) => [s.id, s]));
  let dissolved = true;
  while (dissolved) {
    dissolved = false;
    const count = new Map<string, number>();
    for (const node of nodes.values()) {
      if (node.subgraph)
        count.set(node.subgraph, (count.get(node.subgraph) ?? 0) + 1);
    }
    for (const s of byId.values()) {
      if (s.parent) count.set(s.parent, (count.get(s.parent) ?? 0) + 1);
    }
    for (const s of Array.from(byId.values())) {
      if ((count.get(s.id) ?? 0) >= 2) continue;
      for (const node of nodes.values()) {
        if (node.subgraph !== s.id) continue;
        if (s.parent) node.subgraph = s.parent;
        else delete node.subgraph;
      }
      for (const child of byId.values()) {
        if (child.parent !== s.id) continue;
        if (s.parent) child.parent = s.parent;
        else delete child.parent;
      }
      byId.delete(s.id);
      dissolved = true;
    }
  }

  // resolve chains: a removed node may stand in for one removed earlier
  const mapping = new Map<string, string>();
  for (const id of removedTo.keys()) {
    let target = removedTo.get(id);
    const seen = new Set([id]);
    while (target && !nodes.has(target) && !seen.has(target)) {
      seen.add(target);
      target = removedTo.get(target);
    }
    if (target && nodes.has(target)) mapping.set(id, target);
  }

  // source order, a collapsed frame where the first node it replaced was
  const ordered: GraphNode[] = [];
  const placed = new Set<string>();
  for (const n of graph.nodes) {
    const shown = nodes.get(nodes.has(n.id) ? n.id : (mapping.get(n.id) ?? ""));
    if (shown && !placed.has(shown.id)) {
      placed.add(shown.id);
      ordered.push(shown);
    }
  }
  return {
    graph: {
      nodes: ordered,
      edges,
      subgraphs: subgraphs
        .filter((s) => byId.has(s.id))
        .map((s) => byId.get(s.id) ?? s),
    },
    notes,
    mapping,
    carried,
  };
}

/** An edge's identity, for comparing two copies of a helper. */
const edgeKey = (e: GraphEdge): string =>
  `${e.from}>${e.to}|${e.kind}|${e.label ?? ""}`;

/** The edge as plain sequential flow, unless it carries loop or parallel structure. */
function plain(edge: GraphEdge): GraphEdge {
  if (STRUCTURAL.has(edge.kind)) return edge;
  return { from: edge.from, to: edge.to, kind: "next" };
}

/** The edge that replaces `i` then `o` when the node between them goes. */
function joinEdges(i: GraphEdge, o: GraphEdge): GraphEdge {
  const pick = STRUCTURAL.has(o.kind)
    ? o
    : STRUCTURAL.has(i.kind)
      ? i
      : i.kind === "branch"
        ? i
        : o;
  return {
    from: i.from,
    to: o.to,
    kind: pick.kind,
    ...(pick.label === undefined ? {} : { label: pick.label }),
  };
}

/**
 * One edge per (from, to). Two arms of a branch reaching the same node make
 * that edge unconditional; a structural edge (a loop's back edge, …) keeps
 * its kind.
 */
function dedupe(edges: GraphEdge[]): GraphEdge[] {
  const seen = new Map<string, GraphEdge>();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    const key = `${edge.from}\u0000${edge.to}`;
    const previous = seen.get(key);
    if (!previous) {
      seen.set(key, { ...edge });
    } else if (
      previous.label !== edge.label &&
      !STRUCTURAL.has(previous.kind)
    ) {
      if (STRUCTURAL.has(edge.kind)) {
        seen.set(key, { ...edge });
      } else {
        delete previous.label;
        previous.kind = "next";
      }
    }
  }
  return [...seen.values()];
}
