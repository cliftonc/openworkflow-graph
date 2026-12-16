import { renderFlow } from "./flow.tsx";
import examplesData from "./generated/examples.json";
import { SCENARIOS } from "./scenarios.ts";
import { type Frame, frames, type Scenario } from "./sim.ts";
import "@fontsource-variable/geist-mono";
import { overlayFromAttempts } from "openworkflow-graph/live";
import { matchSteps, type RunOverlay } from "openworkflow-graph/match";
import {
  collapseSubgraphs,
  summarize,
  toDot,
  toMermaid,
} from "openworkflow-graph/render";
import type {
  GraphDocument,
  GraphNode,
  WorkflowGraph,
} from "openworkflow-graph/schema";

interface Example {
  id: string;
  file: string;
  source: string;
  html: string;
  document: GraphDocument;
  ms: number;
}

const EXAMPLES = examplesData as unknown as Example[];

const META: Record<string, { title: string; sub: string }> = {
  "fulfil-order": {
    title: "Order fulfilment",
    sub: "child workflow · fan-out · try/catch · sleep · signal",
  },
  "agent-pr-review": {
    title: "AI PR-review agent",
    sub: "host steps from JSDoc tags · parallel agents · helper loop",
  },
  "agent-site-review": {
    title: "Agent fan-out, one box per run",
    sub: "summary keeps agent steps · a box per lane · open any one",
  },
  "deploy-pipeline": {
    title: "Progressive deploy",
    sub: "union-typed names · polling loop · allSettled · rollback",
  },
  "nightly-sync": {
    title: "Nightly sync",
    sub: "nested loops · switch · || short-circuit · finally",
  },
  "opaque-gaps": {
    title: "Where it can't see",
    sub: "opaque nodes and names, reported instead of dropped",
  },
};

type Mode = "definition" | "live";
type Renderer = "flow" | "dot" | "mermaid";
type Tab = "source" | "json" | "dot" | "mermaid" | "run";

const S = {
  ex: EXAMPLES[0] as Example,
  mode: "live" as Mode,
  renderer: "flow" as Renderer,
  dir: "TD" as "TD" | "LR",
  collapse: false,
  summary: true,
  /** Summary option: never fold a helper holding an agent step. */
  keepAgents: true,
  tab: "source" as Tab,
  scenario: undefined as Scenario | undefined,
  frames: [] as Frame[],
  frame: 0,
  playing: false,
  selected: undefined as string | undefined,
  /** The step name of the run box picked inside a step, if any. */
  selectedRun: undefined as string | undefined,
  text: "",
  overlay: undefined as RunOverlay | undefined,
};

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id}`);
  return el as T;
};

const canvas = $("canvas");
const viewport = $("viewport");
const tooltip = $("tooltip");
const flowEl = $("flow");

// ───────────── rendering ─────────────

// Graphviz (WebAssembly) loads only when its view is picked
let vizReady: ReturnType<typeof import("@viz-js/viz").instance> | undefined;
const viz = () =>
  (vizReady ??= import("@viz-js/viz").then((m) => m.instance()));
let mermaidReady: Promise<typeof import("mermaid").default> | undefined;

function loadMermaid() {
  mermaidReady ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
        fontSize: "13px",
        primaryColor: "#ffffff",
        primaryBorderColor: "#8a8699",
        primaryTextColor: "#17151f",
        lineColor: "#9a96aa",
        clusterBkg: "#f8f6fd",
        clusterBorder: "#d9d5e3",
        edgeLabelBackground: "#ffffff",
        tertiaryColor: "#ffffff",
      },
      flowchart: {
        curve: "basis",
        padding: 14,
        nodeSpacing: 34,
        rankSpacing: 44,
      },
    });
    return mermaid;
  });
  return mermaidReady;
}

/** node lookup by rendered id (prefixed in multi-workflow documents) */
let nodeIndex = new Map<string, { node: GraphNode; workflow: WorkflowGraph }>();

function buildIndex(): void {
  nodeIndex = new Map();
  const { workflows } = S.ex.document;
  workflows.forEach((workflow, i) => {
    const prefix = workflows.length > 1 ? `w${String(i)}_` : "";
    const opt = summaryOption();
    const shown = opt
      ? summarize(workflow.graph, opt === true ? {} : opt).graph
      : workflow.graph;
    const graph = S.collapse ? collapseSubgraphs(shown) : shown;
    for (const node of graph.nodes) {
      nodeIndex.set(prefix + node.id, { node, workflow });
    }
  });
}

function scenarioWorkflow(): WorkflowGraph | undefined {
  return S.ex.document.workflows.find((w) => w.name === S.scenario?.workflow);
}

function computeOverlay(): RunOverlay | undefined {
  if (S.mode !== "live" || !S.scenario) return undefined;
  const frame = S.frames[S.frame];
  const workflow = scenarioWorkflow();
  if (!frame || !workflow) return undefined;
  return overlayFromAttempts(
    workflow,
    frame.attempts,
    frame.run,
    S.scenario.hostKinds ? { kindOf: () => undefined } : {},
  );
}

let renderToken = 0;

async function render(refit: boolean): Promise<void> {
  const token = ++renderToken;
  S.overlay = computeOverlay();
  const flowMode = S.renderer === "flow";
  canvas.classList.toggle("flow-mode", flowMode);
  if (flowMode) {
    viewport.replaceChildren();
    renderFlow(flowEl, {
      graph: S.ex.document,
      ...(S.overlay ? { overlay: S.overlay } : {}),
      direction: S.dir,
      collapse: S.collapse,
      summary: summaryOption(),
      ...(S.selected ? { selectedId: S.selected } : {}),
      ...(S.selectedRun ? { selectedRun: S.selectedRun } : {}),
      onClick: (id) => select(id),
      onRunClick: (id, run) => selectRun(id, run),
      onEnter: (id, x, y) => showTooltip(id, x, y),
      onLeave: () => (tooltip.hidden = true),
    });
    S.text = "";
    renderPanel();
    renderLiveBar();
    highlightSource();
    return;
  }
  const options = {
    direction: S.dir,
    collapse: S.collapse,
    summary: summaryOption(),
    ...(S.overlay ? { overlay: S.overlay } : {}),
  };
  S.text =
    S.renderer === "dot"
      ? toDot(S.ex.document, options)
      : toMermaid(S.ex.document, options);
  const loading = $("loading");
  const timer = setTimeout(() => (loading.hidden = false), 150);
  let svg: SVGSVGElement;
  try {
    if (S.renderer === "dot") {
      svg = (await viz()).renderSVGElement(S.text);
    } else {
      const mermaid = await loadMermaid();
      const { svg: markup } = await mermaid.render(`m${String(token)}`, S.text);
      // mermaid's html labels aren't well-formed XML: parse as HTML
      const holder = document.createElement("div");
      holder.innerHTML = markup;
      const parsed = holder.querySelector("svg");
      if (!parsed) throw new Error("mermaid returned no svg");
      svg = parsed;
    }
  } finally {
    clearTimeout(timer);
    loading.hidden = true;
  }
  if (token !== renderToken) return;

  // give the svg an intrinsic size from its viewBox, so pan/zoom owns scale
  const vb = svg.viewBox.baseVal;
  if (vb && vb.width > 0) {
    svg.setAttribute("width", String(vb.width));
    svg.setAttribute("height", String(vb.height));
    svg.style.maxWidth = "none";
  }
  viewport.replaceChildren(svg);
  decorate(svg);
  if (refit) fit(false);
  else if (S.mode === "live") follow();
  renderPanel();
  renderLiveBar();
  highlightSource();
}

function renderedId(el: Element): string | undefined {
  if (S.renderer === "dot") {
    return el.querySelector("title")?.textContent ?? undefined;
  }
  return /flowchart-(.+)-\d+$/.exec(el.id)?.[1];
}

function overlayStatus(id: string): string | undefined {
  const entry = nodeIndex.get(id);
  const o = S.overlay;
  if (!entry || !o) return undefined;
  const raw = id.replace(/^w\d+_/, "");
  if (
    entry.workflow.name !== o.workflow &&
    S.ex.document.workflows.length > 1
  ) {
    return undefined;
  }
  return (
    o.states?.[raw]?.status ??
    (o.current === raw ? "running" : o.parked === raw ? "waiting" : undefined)
  );
}

function decorate(svg: SVGSVGElement): void {
  for (const el of svg.querySelectorAll("g.node")) {
    const id = renderedId(el);
    if (!id) continue;
    el.setAttribute("data-id", id);
    const status = overlayStatus(id);
    if (status) el.classList.add(`live-${status}`);
    if (id === S.selected) el.classList.add("sel");
  }
  // graphviz draws a white page; let the dotted canvas show through
  svg.querySelector("g.graph > polygon")?.setAttribute("fill", "transparent");
}

// ───────────── pan & zoom ─────────────

const tf = { x: 0, y: 0, k: 1 };

function apply(animate: boolean): void {
  viewport.classList.toggle("animate", animate);
  viewport.style.transform = `translate(${String(tf.x)}px, ${String(tf.y)}px) scale(${String(tf.k)})`;
}

function fit(animate = true): void {
  const svg = viewport.querySelector("svg");
  if (!svg) return;
  const w = Number(svg.getAttribute("width")) || 1;
  const h = Number(svg.getAttribute("height")) || 1;
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const pad = 32;
  const whole = Math.min((cw - pad * 2) / w, (ch - pad * 2) / h);
  // never shrink below readable: a tall graph fits its width and scrolls
  const readable = Math.min((cw - pad * 2) / w, 0.9);
  tf.k = Math.min(Math.max(whole, readable), 1.5);
  tf.x = (cw - w * tf.k) / 2;
  tf.y = h * tf.k + pad * 2 > ch ? pad : (ch - h * tf.k) / 2;
  apply(animate);
}

/** Keep the run's active node in view while a live run plays. */
function follow(): void {
  const active = [
    ...viewport.querySelectorAll(
      ".live-running, .live-retrying, .live-waiting, .live-sleeping, .live-failed",
    ),
  ].at(-1);
  if (!active) return;
  const box = active.getBoundingClientRect();
  const view = canvas.getBoundingClientRect();
  const margin = 60;
  const inside =
    box.top >= view.top + margin &&
    box.bottom <= view.bottom - margin &&
    box.left >= view.left + margin &&
    box.right <= view.right - margin;
  if (inside) return;
  tf.x += view.left + view.width / 2 - (box.left + box.width / 2);
  tf.y += view.top + view.height / 2 - (box.top + box.height / 2);
  apply(true);
}

canvas.addEventListener(
  "wheel",
  (e) => {
    if (S.renderer === "flow") return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const k = Math.min(4, Math.max(0.15, tf.k * factor));
    tf.x = px - ((px - tf.x) * k) / tf.k;
    tf.y = py - ((py - tf.y) * k) / tf.k;
    tf.k = k;
    apply(false);
  },
  { passive: false },
);

let drag: { x: number; y: number; moved: boolean } | undefined;
canvas.addEventListener("pointerdown", (e) => {
  if (S.renderer === "flow") return;
  drag = { x: e.clientX, y: e.clientY, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (S.renderer === "flow") return;
  if (drag) {
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      drag.moved = true;
      canvas.classList.add("dragging");
      tooltip.hidden = true;
    }
    if (drag.moved) {
      tf.x += dx;
      tf.y += dy;
      drag.x = e.clientX;
      drag.y = e.clientY;
      apply(false);
    }
    return;
  }
  hover(e);
});
canvas.addEventListener("pointerup", (e) => {
  if (S.renderer === "flow") return;
  const wasDrag = drag?.moved;
  drag = undefined;
  canvas.classList.remove("dragging");
  if (!wasDrag) click(e);
});
canvas.addEventListener("pointerleave", () => (tooltip.hidden = true));
$("fit").addEventListener("click", () => fit());
new ResizeObserver(() => fit(false)).observe(canvas);

// ───────────── hover & select ─────────────

function nodeAt(e: PointerEvent): string | undefined {
  const target = document.elementFromPoint(e.clientX, e.clientY);
  return target?.closest("g.node")?.getAttribute("data-id") ?? undefined;
}

function hover(e: PointerEvent): void {
  const id = nodeAt(e);
  if (!id) {
    tooltip.hidden = true;
    return;
  }
  showTooltip(id, e.clientX, e.clientY);
}

function showTooltip(id: string, clientX: number, clientY: number): void {
  const entry = nodeIndex.get(id);
  if (!entry) {
    tooltip.hidden = true;
    return;
  }
  const { node } = entry;
  const raw = id.replace(/^w\d+_/, "");
  const sameWorkflow =
    S.ex.document.workflows.length === 1 ||
    entry.workflow.name === S.overlay?.workflow;
  const live = sameWorkflow ? S.overlay?.states?.[raw] : undefined;
  const rows: [string, string][] = [];
  if (node.name) {
    rows.push([
      "name",
      node.name.type === "literal"
        ? node.name.text
        : `${node.name.patterns.join(" | ") || node.name.text} (${node.name.type})`,
    ]);
  }
  if (node.reason) rows.push(["why", node.reason]);
  if (node.callee) rows.push(["callee", node.callee]);
  if (node.workflow?.name) rows.push(["runs", node.workflow.name]);
  rows.push(["source", `${node.span.file}:${String(node.span.line)}`]);
  if (live) {
    rows.push(["attempts", String(live.attempts)]);
    if (live.runs > 1)
      rows.push([
        "names",
        `${String(live.succeeded)}/${String(live.runs)} succeeded`,
      ]);
    if (live.detail) rows.push(["detail", live.detail]);
    if (live.startedAt) {
      const end = live.finishedAt
        ? Date.parse(live.finishedAt)
        : S.frames[S.frame]?.at.getTime();
      rows.push(["took", duration((end ?? 0) - Date.parse(live.startedAt))]);
    }
    if (live.childRunIds?.length)
      rows.push(["child run", live.childRunIds.join(", ")]);
  }
  tooltip.innerHTML = `
    <div class="t-title">${esc(node.label)}</div>
    <div class="t-kind">${esc(node.type)}${node.kind ? ` · ${esc(node.kind)}` : ""}${node.subgraph ? " · in helper" : ""}</div>
    <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    ${live ? `<span class="pill s-${live.status}">${live.status}</span>` : ""}`;
  tooltip.hidden = false;
  const rect = canvas.getBoundingClientRect();
  let x = clientX - rect.left + 16;
  let y = clientY - rect.top + 16;
  const tw = tooltip.offsetWidth;
  const th = tooltip.offsetHeight;
  if (x + tw > rect.width - 8) x = clientX - rect.left - tw - 16;
  if (y + th > rect.height - 8) y = rect.height - th - 8;
  tooltip.style.left = `${String(x)}px`;
  tooltip.style.top = `${String(y)}px`;
}

function click(e: PointerEvent): void {
  const id = nodeAt(e);
  if (id) select(id);
  else if (S.selected) select(S.selected);
}

/** A run box inside a step: select its step and show that run's attempts. */
function selectRun(id: string, run: string): void {
  const same = S.selectedRun === run;
  S.selectedRun = same ? undefined : run;
  S.selected = same ? undefined : id;
  if (S.renderer === "flow") void render(false);
  if (S.selectedRun) {
    S.tab = "run";
    renderPanel();
  }
}

function select(id: string): void {
  S.selectedRun = undefined;
  S.selected = id === S.selected ? undefined : id;
  if (S.renderer === "flow") void render(false);
  for (const el of viewport.querySelectorAll("g.node")) {
    el.classList.toggle("sel", el.getAttribute("data-id") === S.selected);
  }
  if (S.selected && S.tab !== "source") {
    S.tab = "source";
    renderPanel();
  }
  highlightSource(true);
}

function highlightSource(scroll = false): void {
  if (S.tab !== "source") return;
  const lines = [...$("panel-body").querySelectorAll<HTMLElement>(".line")];
  for (const line of lines) {
    line.classList.remove("hl", "hl-live");
    line.style.removeProperty("--hl");
  }
  // live: tint the lines of nodes that are running, parked or failing
  if (S.overlay?.states) {
    const workflow = scenarioWorkflow();
    for (const [id, state] of Object.entries(S.overlay.states)) {
      if (state.status === "succeeded") continue;
      const node = workflow?.graph.nodes.find((n) => n.id === id);
      if (!node) continue;
      for (let l = node.span.line; l <= node.span.endLine; l++) {
        const el = lines[l - 1];
        if (!el) continue;
        el.classList.add("hl-live");
        el.style.setProperty("--hl", STATUS_COLOR[state.status] ?? "#999");
      }
    }
  }
  const entry = S.selected ? nodeIndex.get(S.selected) : undefined;
  if (entry) {
    const { span } = entry.node;
    for (let l = span.line; l <= span.endLine; l++)
      lines[l - 1]?.classList.add("hl");
    if (scroll)
      lines[span.line - 1]?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
  }
}

const STATUS_COLOR: Record<string, string> = {
  running: "#f59e0b",
  retrying: "#7b1fa2",
  failed: "#c0392b",
  sleeping: "#1565c0",
  waiting: "#1565c0",
  canceled: "#616161",
};

// ───────────── left panel ─────────────

function renderTabs(): void {
  const tabs: [Tab, string][] = [
    ["source", S.ex.file],
    ["json", "Graph JSON"],
    ["dot", "DOT"],
    ["mermaid", "Mermaid"],
  ];
  if (S.mode === "live") tabs.push(["run", "Run data"]);
  if (!tabs.some(([t]) => t === S.tab)) S.tab = "source";
  $("tabs").innerHTML = tabs
    .map(
      ([t, label]) =>
        `<button class="tab" role="tab" data-tab="${t}" aria-selected="${String(S.tab === t)}">${esc(label)}${
          t === "run"
            ? `<span class="badge">${String(S.frames[S.frame]?.attempts.length ?? 0)}</span>`
            : ""
        }</button>`,
    )
    .join("");
}

$("tabs").addEventListener("click", (e) => {
  const tab = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")
    ?.dataset.tab;
  if (!tab) return;
  S.tab = tab as Tab;
  renderPanel();
});

let lastAttemptCount = 0;

function renderPanel(): void {
  renderTabs();
  const body = $("panel-body");
  const scroll = body.scrollTop;
  switch (S.tab) {
    case "source":
      if (body.dataset.view !== `source:${S.ex.id}`) {
        body.innerHTML = S.ex.html;
        body.scrollTop = 0;
      }
      highlightSource();
      break;
    case "json":
      if (body.dataset.view !== `json:${S.ex.id}`) {
        body.innerHTML = `<pre class="plain">${jsonHtml(S.ex.document)}</pre>`;
        body.scrollTop = 0;
      }
      break;
    case "dot":
    case "mermaid": {
      const text =
        S.tab === S.renderer
          ? S.text
          : (S.tab === "dot" ? toDot : toMermaid)(S.ex.document, {
              direction: S.dir,
              collapse: S.collapse,
              summary: summaryOption(),
              ...(S.overlay ? { overlay: S.overlay } : {}),
            });
      body.innerHTML = `<pre class="plain">${esc(text)}</pre>`;
      body.scrollTop = scroll;
      break;
    }
    case "run":
      body.innerHTML = runDataHtml();
      body.scrollTop = scroll;
      break;
  }
  body.dataset.view = `${S.tab}:${S.ex.id}`;
  renderStats();
}

function runDataHtml(): string {
  const frame = S.frames[S.frame];
  const workflow = scenarioWorkflow();
  if (!frame || !workflow) return "";
  const names = [...new Set(frame.attempts.map((a) => a.stepName))];
  const { unmatched } = matchSteps(workflow, names);
  const fresh = frame.attempts.length > lastAttemptCount;
  lastAttemptCount = frame.attempts.length;
  const rows = frame.attempts
    .map((a, i) => {
      const status =
        a.status === "running" &&
        (a.kind === "sleep" || a.kind === "signal-wait")
          ? a.kind === "sleep"
            ? "sleeping"
            : "waiting"
          : a.status;
      const isFresh = fresh && i === frame.attempts.length - 1;
      const picked = S.selectedRun === a.stepName;
      return `<tr class="${isFresh ? "fresh" : ""}${picked ? " picked" : ""}"><td>${String(a.stepIndex)}</td><td>${esc(a.stepName)}</td><td>${esc(a.kind)}</td><td><span class="pill s-${status}">${esc(a.status)}</span></td></tr>`;
    })
    .join("");
  return `<div class="rundata">
    <p>The rows <code>backend.listStepAttempts()</code> returns for this run, frame ${String(S.frame)} of ${String(S.frames.length - 1)}. The graph is <code>overlayFromAttempts(graph, attempts, run)</code> over them.</p>
    ${S.selectedRun ? `<div class="picked-run">Run box <code>${esc(S.selectedRun)}</code> picked: its attempts are highlighted below. A host opens that run's transcript or log here.</div>` : ""}
    ${unmatched.length ? `<div class="unmatched"><b>Unmatched:</b> ${unmatched.map((n) => `<code>${esc(n)}</code>`).join(", ")} — recorded steps with no node to land on.</div>` : ""}
    <h4>step attempts</h4>
    <table class="attempts"><thead><tr><th>#</th><th>stepName</th><th>kind</th><th>status</th></tr></thead><tbody>${rows || `<tr><td colspan="4">— none yet —</td></tr>`}</tbody></table>
    <h4>overlay</h4>
    <pre class="plain" style="padding:0">${jsonHtml(S.overlay ?? {})}</pre>
  </div>`;
}

function renderStats(): void {
  const doc = S.ex.document;
  const sum = (f: (w: WorkflowGraph) => number) =>
    doc.workflows.reduce((n, w) => n + f(w), 0);
  const opaque = sum((w) => w.stats.opaque);
  const opaqueNames = sum((w) => w.stats.opaqueNames);
  const warn = opaque + opaqueNames > 0;
  $("stats").innerHTML = `
    <span><b>${String(doc.workflows.length)}</b> workflow${doc.workflows.length > 1 ? "s" : ""}</span>
    <span><b>${String(sum((w) => w.stats.steps))}</b> steps</span>
    <span><b>${String(sum((w) => w.stats.nodes))}</b> nodes</span>
    <span class="${warn ? "warn" : ""}"><b>${String(opaque)}</b> opaque · <b>${String(opaqueNames)}</b> opaque names</span>
    <span>extracted at build time in <b>${String(S.ex.ms)}ms</b></span>`;
}

// ───────────── live bar ─────────────

function renderLiveBar(): void {
  const live = $("live");
  live.hidden = S.mode !== "live";
  if (S.mode !== "live") return;
  const list = SCENARIOS[S.ex.id] ?? [];
  $("scenarios").innerHTML = list
    .map(
      (s) =>
        `<button class="scenario" data-s="${s.id}" aria-pressed="${String(s.id === S.scenario?.id)}">${esc(s.label)}</button>`,
    )
    .join("");
  $("blurb").textContent = S.scenario?.blurb ?? "";
  const scrub = $<HTMLInputElement>("scrub");
  scrub.max = String(Math.max(0, S.frames.length - 1));
  scrub.value = String(S.frame);
  const frame = S.frames[S.frame];
  const prev = S.frames[S.frame - 1];
  $("clock").textContent = frame ? clock(frame.at) : "";
  const status = frame?.run.status ?? "";
  const pill = $("run-status");
  pill.className = `pill s-${status}`;
  pill.textContent = status;
  const gap = frame && prev ? frame.at.getTime() - prev.at.getTime() : 0;
  $("note").innerHTML = frame
    ? `${esc(frame.note)}${gap >= 3_600_000 ? `<span class="jump">⏩ +${duration(gap)} later</span>` : ""}`
    : "";
  $("play").textContent = S.playing
    ? "❚❚"
    : S.frame >= S.frames.length - 1
      ? "↻"
      : "▶";
}

$("scenarios").addEventListener("click", (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>("[data-s]")?.dataset
    .s;
  const scenario = SCENARIOS[S.ex.id]?.find((s) => s.id === id);
  if (scenario) {
    selectScenario(scenario);
    play();
  }
});

function selectScenario(scenario: Scenario | undefined): void {
  stop();
  S.scenario = scenario;
  S.frames = scenario ? frames(scenario) : [];
  S.frame = 0;
  lastAttemptCount = 0;
}

let timer: ReturnType<typeof setInterval> | undefined;

function play(): void {
  if (S.frame >= S.frames.length - 1) S.frame = 0;
  S.playing = true;
  clearInterval(timer);
  void render(false);
  timer = setInterval(() => {
    if (S.frame >= S.frames.length - 1) {
      stop();
      renderLiveBar();
      return;
    }
    S.frame += 1;
    void render(false);
  }, 1000);
}

function stop(): void {
  S.playing = false;
  clearInterval(timer);
}

function seek(frame: number): void {
  stop();
  S.frame = Math.max(0, Math.min(S.frames.length - 1, frame));
  void render(false);
}

$("play").addEventListener("click", () => {
  if (S.playing) {
    stop();
    renderLiveBar();
  } else play();
});
$("restart").addEventListener("click", () => seek(0));
$("back").addEventListener("click", () => seek(S.frame - 1));
$("fwd").addEventListener("click", () => seek(S.frame + 1));
$<HTMLInputElement>("scrub").addEventListener("input", (e) =>
  seek(Number((e.target as HTMLInputElement).value)),
);

// ───────────── toolbar & examples ─────────────

function segment(id: string, value: string, onPick: (v: string) => void): void {
  const el = $(id);
  const sync = (v: string) => {
    for (const b of el.querySelectorAll("button"))
      b.setAttribute("aria-pressed", String(b.dataset.v === v));
  };
  sync(value);
  el.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest("button")?.dataset.v;
    if (!v) return;
    sync(v);
    onPick(v);
  });
}

segment("mode", S.mode, (v) => {
  S.mode = v as Mode;
  if (S.mode === "live") {
    selectScenario(SCENARIOS[S.ex.id]?.[0]);
    play();
  } else {
    stop();
    void render(false);
  }
});
segment("renderer", S.renderer, (v) => {
  S.renderer = v as Renderer;
  void render(true);
});
segment("direction", S.dir, (v) => {
  S.dir = v as "TD" | "LR";
  void render(true);
});

$<HTMLInputElement>("collapse").addEventListener("change", (e) => {
  S.collapse = (e.target as HTMLInputElement).checked;
  S.selected = undefined;
  buildIndex();
  void render(true);
});

/** The summary the site draws: agent steps kept unless the toggle is off. */
function summaryOption(): boolean | { keep: string[] } {
  if (!S.summary) return false;
  return S.keepAgents ? { keep: ["agent"] } : true;
}

$<HTMLInputElement>("keep-agents").addEventListener("change", (e) => {
  S.keepAgents = (e.target as HTMLInputElement).checked;
  S.selected = undefined;
  S.selectedRun = undefined;
  buildIndex();
  void render(true);
});

$<HTMLInputElement>("summary").addEventListener("change", (e) => {
  S.summary = (e.target as HTMLInputElement).checked;
  S.selected = undefined;
  buildIndex();
  void render(true);
});

function syncCollapse(): void {
  const has = S.ex.document.workflows.some((w) => w.graph.subgraphs.length > 0);
  const input = $<HTMLInputElement>("collapse");
  input.disabled = !has;
  if (!has) {
    input.checked = false;
    S.collapse = false;
  }
  $("collapse-wrap").classList.toggle("disabled", !has);
}

function renderExamples(): void {
  $("examples").innerHTML = EXAMPLES.map((ex) => {
    const meta = META[ex.id] ?? { title: ex.id, sub: "" };
    const n = EXAMPLES.indexOf(ex) + 1;
    return `<button class="example" role="tab" data-ex="${ex.id}" aria-pressed="${String(ex.id === S.ex.id)}" aria-selected="${String(ex.id === S.ex.id)}"><i class="num">${String(n)}</i><span class="ex-text"><b>${esc(meta.title)}</b><span>${esc(meta.sub)}</span></span></button>`;
  }).join("");
}

$("examples").addEventListener("click", (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>("[data-ex]")
    ?.dataset.ex;
  const ex = EXAMPLES.find((x) => x.id === id);
  if (!ex || ex === S.ex) return;
  selectExample(ex);
});

function selectExample(ex: Example, autoplay = true): void {
  S.ex = ex;
  S.selected = undefined;
  history.replaceState(null, "", `#${ex.id}`);
  renderExamples();
  syncCollapse();
  buildIndex();
  selectScenario(SCENARIOS[ex.id]?.[0]);
  const start = async () => {
    await render(true);
    if (S.mode === "live" && autoplay) setTimeout(play, 500);
  };
  void start();
}

$("download").addEventListener("click", () => {
  const svg = viewport.querySelector("svg");
  if (!svg) return;
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], {
    type: "image/svg+xml",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${S.ex.id}${S.mode === "live" ? `-${S.scenario?.id ?? "live"}-${String(S.frame)}` : ""}.svg`;
  a.click();
  URL.revokeObjectURL(a.href);
});

const INSTALL: Record<string, string> = {
  npm: "npm i -D openworkflow-graph",
  pnpm: "pnpm add -D openworkflow-graph",
  bun: "bun add -d openworkflow-graph",
};
let pm = "npm";

$("install").addEventListener("click", (e) => {
  const tab = (e.target as HTMLElement).closest<HTMLElement>("[data-pm]");
  if (!tab?.dataset.pm) return;
  pm = tab.dataset.pm;
  for (const b of $("install").querySelectorAll("[data-pm]")) {
    b.setAttribute("aria-selected", String(b === tab));
  }
  const [cmd, ...rest] = (INSTALL[pm] ?? "").split(" ");
  $("install-cmd").innerHTML =
    `<span class="pm">${esc(cmd ?? "")}</span> ${esc(rest.join(" "))}`;
});

$("copy-install").addEventListener("click", async () => {
  await navigator.clipboard.writeText(INSTALL[pm] ?? "");
  const button = $("copy-install");
  button.textContent = "copied ✓";
  setTimeout(() => (button.textContent = "copy"), 1400);
});

document.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).closest("input, textarea")) return;
  if (S.mode !== "live") return;
  if (e.key === " ") {
    e.preventDefault();
    $("play").click();
  } else if (e.key === "ArrowRight") seek(S.frame + 1);
  else if (e.key === "ArrowLeft") seek(S.frame - 1);
});

// ───────────── column splitter ─────────────

const SPLIT_KEY = "openworkflow-graph:split";
const workbench = document.querySelector<HTMLElement>(".workbench");

function setSplit(px: number, save: boolean): void {
  if (!workbench) return;
  const total = workbench.clientWidth;
  const clamped = Math.round(Math.min(total - 420, Math.max(280, px)));
  workbench.style.setProperty("--left", `${String(clamped)}px`);
  if (save) localStorage.setItem(SPLIT_KEY, String(clamped / total));
}

{
  const saved = Number(localStorage.getItem(SPLIT_KEY));
  if (workbench && saved > 0 && saved < 1)
    setSplit(saved * workbench.clientWidth, false);
  const splitter = $("splitter");
  let dragging = false;
  splitter.addEventListener("pointerdown", (e) => {
    dragging = true;
    splitter.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
  });
  splitter.addEventListener("pointermove", (e) => {
    if (!dragging || !workbench) return;
    setSplit(e.clientX - workbench.getBoundingClientRect().left, false);
  });
  splitter.addEventListener("pointerup", () => {
    if (!dragging || !workbench) return;
    dragging = false;
    document.body.classList.remove("resizing");
    const left =
      workbench.querySelector<HTMLElement>(".code-panel")?.offsetWidth ?? 0;
    setSplit(left, true);
    if (S.renderer !== "flow") fit(false);
  });
  splitter.addEventListener("dblclick", () => {
    localStorage.removeItem(SPLIT_KEY);
    workbench?.style.removeProperty("--left");
  });
  splitter.addEventListener("keydown", (e) => {
    if (!workbench || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const left =
      workbench.querySelector<HTMLElement>(".code-panel")?.offsetWidth ?? 0;
    setSplit(left + (e.key === "ArrowLeft" ? -40 : 40), true);
  });
}

// ───────────── legend ─────────────

const LEGEND: {
  label: string;
  sub: string;
  f: string;
  s: string;
  style?: string;
}[] = [
  {
    label: "Succeeded",
    sub: "✓, ✓ ×n for fan-out items",
    f: "#d1f2d9",
    s: "#2e7d32",
  },
  {
    label: "Running",
    sub: "▶, or ▶ attempt n",
    f: "#fff3b0",
    s: "#f57f17",
    style: "thick",
  },
  {
    label: "Retrying",
    sub: "failed, run will try again",
    f: "#f3e5f5",
    s: "#7b1fa2",
    style: "dashed",
  },
  {
    label: "Failed",
    sub: "✕ with the error",
    f: "#fdecea",
    s: "#c0392b",
    style: "thick",
  },
  {
    label: "Sleeping / waiting",
    sub: "parked: until …, signal …",
    f: "#e3f2fd",
    s: "#1565c0",
    style: "dashed",
  },
  {
    label: "On the path",
    sub: "branches, loops, joins passed",
    f: "#d1f2d9",
    s: "#2e7d32",
  },
  {
    label: "Opaque",
    sub: "can't be followed, says why",
    f: "#f4f4f4",
    s: "#888888",
    style: "dashed",
  },
];

$("legend").innerHTML = LEGEND.map(
  (l) =>
    `<div class="item"><span class="sw ${l.style ?? ""}" style="--f:${l.f};--s:${l.s}"></span><span>${esc(l.label)}<small>${esc(l.sub)}</small></span></div>`,
).join("");

// ───────────── helpers ─────────────

function esc(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function jsonHtml(value: unknown): string {
  return esc(JSON.stringify(value, null, 2)).replaceAll(
    /(&quot;(?:[^&]|&(?!quot;))*&quot;)(\s*:)?|\b(-?\d+(?:\.\d+)?)\b|\b(true|false|null)\b/g,
    (
      m,
      str: string | undefined,
      colon: string | undefined,
      num: string | undefined,
      lit: string | undefined,
    ) => {
      if (str)
        return colon
          ? `<span class="j-key">${str}</span>${colon}`
          : `<span class="j-str">${str}</span>`;
      if (num) return `<span class="j-num">${num}</span>`;
      if (lit) return `<span class="j-lit">${lit}</span>`;
      return m;
    },
  );
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  if (s < 3600) return `${String(Math.floor(s / 60))}m ${String(s % 60)}s`;
  if (s < 86_400) return `${String(Math.round(s / 360) / 10)}h`;
  return `${String(Math.round(s / 8640) / 10)}d`;
}

function clock(date: Date): string {
  return date.toLocaleString("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

// ───────────── boot ─────────────

// ?renderer=mermaid&mode=definition&dir=LR make a view shareable
const params = new URLSearchParams(location.search);
const r = params.get("renderer");
if (r === "mermaid" || r === "dot") S.renderer = r;
if (params.get("mode") === "definition") S.mode = "definition";
if (params.get("dir") === "LR") S.dir = "LR";
for (const [id, v] of [
  ["renderer", S.renderer],
  ["mode", S.mode],
  ["direction", S.dir],
] as const) {
  for (const b of $(id).querySelectorAll("button"))
    b.setAttribute("aria-pressed", String(b.dataset.v === v));
}

const initial =
  EXAMPLES.find((x) => `#${x.id}` === location.hash) ?? EXAMPLES[0];
if (initial) selectExample(initial);
