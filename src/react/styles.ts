/**
 * The component's CSS, injected once on first render so consumers only need
 * React Flow's own stylesheet. Every class is prefixed `owg-`, and colours are
 * CSS variables a host can override on `.owg-root`.
 */
export const CSS = `
.owg-root {
  --owg-font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --owg-mono: ui-monospace, "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace;
  --owg-ink: #17151f;
  --owg-ink-2: #4a4658;
  --owg-ink-3: #8a8699;
  --owg-card: #ffffff;
  --owg-border: #d9d5e3;
  --owg-edge: #a6a1b6;
  --owg-ok: #16a34a;
  --owg-ok-bg: #f0fdf4;
  --owg-run: #f59e0b;
  --owg-run-bg: #fffbeb;
  --owg-retry: #9333ea;
  --owg-retry-bg: #faf5ff;
  --owg-fail: #dc2626;
  --owg-fail-bg: #fef2f2;
  --owg-park: #2563eb;
  --owg-park-bg: #eff6ff;
  --owg-cancel: #737373;
  --owg-cancel-bg: #f5f5f5;
  --owg-select: #7c5cff;
  width: 100%;
  height: 100%;
  font-family: var(--owg-font);
}

.owg-root .react-flow__node {
  font-family: var(--owg-font);
}

/* status owns the surface: border + wash */
.owg-node {
  --s: var(--owg-border);
  --s-bg: var(--owg-card);
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  color: var(--owg-ink);
  background: var(--s-bg);
  border: 1.5px solid var(--s);
  transition: border-color .25s, background-color .25s, box-shadow .25s;
}
.owg-node[data-status="visited"],
.owg-node[data-status="succeeded"] { --s: var(--owg-ok); --s-bg: var(--owg-ok-bg); }
.owg-node[data-status="running"],
.owg-node[data-status="current"] { --s: var(--owg-run); --s-bg: var(--owg-run-bg); border-width: 2px; animation: owg-glow 1.6s ease-in-out infinite; }
.owg-node[data-status="retrying"] { --s: var(--owg-retry); --s-bg: var(--owg-retry-bg); border-style: dashed; border-width: 2px; animation: owg-glow-retry 1.6s ease-in-out infinite; }
.owg-node[data-status="failed"] { --s: var(--owg-fail); --s-bg: var(--owg-fail-bg); border-width: 2px; }
.owg-node[data-status="sleeping"],
.owg-node[data-status="waiting"],
.owg-node[data-status="parked"] { --s: var(--owg-park); --s-bg: var(--owg-park-bg); border-style: dashed; border-width: 2px; }
.owg-node[data-status="canceled"] { --s: var(--owg-cancel); --s-bg: var(--owg-cancel-bg); }
.react-flow__node.selected .owg-node,
.owg-node.owg-selected { box-shadow: 0 0 0 3px color-mix(in srgb, var(--owg-select) 35%, transparent); }

@keyframes owg-glow {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--owg-run) 0%, transparent); }
  50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--owg-run) 22%, transparent); }
}
@keyframes owg-glow-retry {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--owg-retry) 0%, transparent); }
  50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--owg-retry) 20%, transparent); }
}
@keyframes owg-dash { to { stroke-dashoffset: -20; } }

/* step cards: type owns the icon hue */
.owg-step {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 12px;
  box-shadow: 0 1px 2px #1b12450f, 0 4px 12px -6px #1b124526;
}
/* a step with several runs: the header row, then a box per run below */
.owg-step.owg-has-runs { flex-wrap: wrap; align-content: flex-start; row-gap: 6px; }
.owg-runs {
  flex: 0 0 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-auto-rows: 22px;
  gap: 4px;
}
.owg-run {
  --r: var(--owg-border);
  --r-bg: var(--owg-card);
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  padding: 0 5px;
  font: 500 10px/1 var(--owg-mono);
  color: var(--owg-ink-2);
  background: var(--r-bg);
  border: 1px solid var(--r);
  border-radius: 6px;
  cursor: pointer;
}
.owg-run:hover { border-color: var(--owg-select); }
.owg-run-selected { outline: 2px solid var(--owg-select); outline-offset: 0; }
.owg-run-icon { flex: none; color: var(--r); font-weight: 700; }
.owg-run-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.owg-run[data-status="succeeded"] { --r: var(--owg-ok); --r-bg: var(--owg-ok-bg); }
.owg-run[data-status="running"] { --r: var(--owg-run); --r-bg: var(--owg-run-bg); }
.owg-run[data-status="retrying"] { --r: var(--owg-retry); --r-bg: var(--owg-retry-bg); border-style: dashed; }
.owg-run[data-status="failed"] { --r: var(--owg-fail); --r-bg: var(--owg-fail-bg); }
.owg-run[data-status="sleeping"],
.owg-run[data-status="waiting"] { --r: var(--owg-park); --r-bg: var(--owg-park-bg); }
.owg-run[data-status="canceled"] { --r: var(--owg-cancel); --r-bg: var(--owg-cancel-bg); }
.owg-run-more { justify-content: center; cursor: default; color: var(--owg-ink-3); }
.owg-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  color: var(--h);
  background: color-mix(in srgb, var(--h) 12%, white);
}
.owg-icon svg { width: 18px; height: 18px; }
.owg-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.owg-kind {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 650;
  letter-spacing: .06em;
  text-transform: uppercase;
  color: var(--h);
}
.owg-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.owg-title.owg-mono { font-family: var(--owg-mono); font-size: 12.5px; font-weight: 550; }
.owg-sub {
  font-size: 11px;
  color: var(--owg-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.owg-note {
  font-family: var(--owg-mono);
  font-size: 10.5px;
  line-height: 17px;
  height: 17px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--owg-ink-3);
}
.owg-note[data-note="guard"] { color: var(--owg-fail); opacity: .8; }
.owg-note[data-note="condition"] { font-style: italic; }
.owg-note[data-note="collapsed"] { font-family: inherit; font-size: 11px; }
.owg-node[data-status="failed"] .owg-sub { color: var(--owg-fail); }
.owg-node[data-status="retrying"] .owg-sub { color: var(--owg-retry); }
.owg-node[data-status="sleeping"] .owg-sub,
.owg-node[data-status="waiting"] .owg-sub { color: var(--owg-park); }

.owg-badge {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: 600 10px var(--owg-font);
  letter-spacing: 0;
  text-transform: none;
  color: var(--s);
  background: color-mix(in srgb, var(--s) 12%, white);
  border-radius: 99px;
  padding: 1px 7px;
  white-space: nowrap;
}

.owg-opaque { border-style: dashed; --s: #a3a3a3; background: repeating-linear-gradient(-45deg, #fafafa, #fafafa 6px, #f3f3f3 6px, #f3f3f3 12px); }

/* structural pills */
.owg-pill {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
  border-radius: 99px;
  font-size: 12px;
  font-weight: 550;
  color: var(--owg-ink-2);
  white-space: nowrap;
  overflow: hidden;
}
.owg-pill .owg-pill-text { overflow: hidden; text-overflow: ellipsis; font-family: var(--owg-mono); font-size: 11.5px; }
.owg-pill svg { flex: none; width: 14px; height: 14px; color: var(--h, var(--owg-ink-3)); }
.owg-pill.owg-branch { border-radius: 8px; }
.owg-pill.owg-fork, .owg-pill.owg-join { border-radius: 6px; background: color-mix(in srgb, #0891b2 6%, var(--s-bg)); }
.owg-start {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: 99px;
  font-weight: 650;
  font-size: 13px;
  padding: 0 14px;
  background: var(--owg-ink);
  color: #fff;
  border-color: var(--owg-ink);
}
.owg-start[data-status] { background: var(--owg-ink); }
.owg-start .owg-run-dot { width: 8px; height: 8px; border-radius: 50%; background: #a3a3a3; flex: none; }
.owg-start .owg-run-dot[data-run="running"],
.owg-start .owg-run-dot[data-run="pending"] { background: var(--owg-run); animation: owg-glow 1.2s infinite; }
.owg-start .owg-run-dot[data-run="sleeping"] { background: #60a5fa; }
.owg-start .owg-run-dot[data-run="succeeded"],
.owg-start .owg-run-dot[data-run="completed"] { background: #4ade80; }
.owg-start .owg-run-dot[data-run="failed"] { background: #f87171; }
.owg-start .owg-run-status { font-size: 10.5px; font-weight: 500; opacity: .75; }

.owg-end {
  display: grid;
  place-items: center;
  border-radius: 50%;
  border-width: 2px;
}
.owg-end svg { width: 16px; height: 16px; color: var(--owg-ink-3); }
.owg-end[data-status="visited"] svg, .owg-end[data-status="succeeded"] svg { color: var(--owg-ok); }
.owg-throw {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 12px;
  border-radius: 8px;
  --s: var(--owg-fail);
  --s-bg: #fff;
  color: var(--owg-fail);
  font: 550 11.5px var(--owg-mono);
  white-space: nowrap;
  overflow: hidden;
}
.owg-throw span { overflow: hidden; text-overflow: ellipsis; }
.owg-throw svg { flex: none; width: 14px; height: 14px; }

/* groups */
.owg-group {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  border-radius: 16px;
  border: 1.5px dashed #cfc9e0;
  /* groups sit above the edge layer: never fill them */
  background: transparent;
  position: relative;
}
.owg-group.owg-workflow {
  border: 1.5px solid #dcd7ea;
  background: transparent;
}
.owg-group-label {
  position: absolute;
  top: 10px;
  left: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--owg-ink-3);
  white-space: nowrap;
}
.owg-group-label svg { width: 13px; height: 13px; }
.owg-workflow .owg-group-label { font-size: 12.5px; color: var(--owg-ink-2); }
.owg-group-label code { font-family: var(--owg-mono); font-weight: 550; }

/* edges */
.owg-edge-path { fill: none; stroke: var(--owg-edge); stroke-width: 1.5; }
.owg-edge-path[data-kind="error"] { stroke: var(--owg-fail); stroke-dasharray: 5 4; opacity: .7; }
.owg-edge-path[data-kind="back"] { stroke-dasharray: 2 4; stroke-linecap: round; }
.owg-edge-path[data-kind="runs"] { stroke: #6366f1; stroke-dasharray: 6 5; }
.owg-edge-path[data-visited="true"] { stroke: var(--owg-ok); stroke-width: 2.2; opacity: 1; }
.owg-edge-path[data-active="true"] { stroke: var(--owg-run); stroke-width: 2.2; stroke-dasharray: 6 4; animation: owg-dash .6s linear infinite; }
.owg-edge-label {
  position: absolute;
  pointer-events: all;
  font: 500 10.5px var(--owg-mono);
  color: var(--owg-ink-2);
  background: #fff;
  border: 1px solid var(--owg-border);
  border-radius: 6px;
  padding: 1px 6px;
  white-space: nowrap;
}
.owg-edge-label[data-visited="true"] { border-color: color-mix(in srgb, var(--owg-ok) 50%, white); color: var(--owg-ok); }
.owg-edge-label[data-kind="runs"] { color: #4f46e5; border-color: #c7d2fe; }

/* edges are drawn on ELK's absolute routes: never clip them to the layer */
.owg-root .react-flow__edges svg { overflow: visible; }
.owg-root .react-flow__handle { opacity: 0; pointer-events: none; min-width: 0; min-height: 0; width: 1px; height: 1px; border: 0; }
.owg-root .react-flow__minimap { border-radius: 10px; overflow: hidden; border: 1px solid var(--owg-border); }
.owg-root .react-flow__controls { border-radius: 10px; overflow: hidden; box-shadow: 0 4px 14px -6px #1b124540; }
`;

let injected = false;

/** Add the stylesheet to the document once (no-op outside a browser). */
export function injectStyles(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  if (document.getElementById("owg-styles")) return;
  const style = document.createElement("style");
  style.id = "owg-styles";
  style.textContent = CSS;
  document.head.append(style);
}
