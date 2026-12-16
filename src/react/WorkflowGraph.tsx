import type { RunInstance, RunOverlay } from "../overlay.js";
import {
  type OverlayState,
  type RenderInput,
  units,
} from "../render/common.js";
import type { GraphNode } from "../schema.js";
import type { NodeNote, SummaryOptions } from "../summarize.js";
import {
  type FlowEdge,
  flowElements,
  type FlowElements,
  type FlowNodeData,
  type GroupNode,
  runLabels,
  type StepNode,
} from "./elements.js";
import { Icon, stepKind } from "./icons.js";
import {
  type FlowLayout,
  layoutGraph,
  type Point,
  RUN_TILES_MAX,
} from "./layout.js";
import { injectStyles } from "./styles.js";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  type EdgeProps,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  type NodeMouseHandler,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import {
  createContext,
  type CSSProperties,
  memo,
  type MouseEvent,
  type ReactElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export interface WorkflowGraphProps {
  /**
   * A graph document, one workflow, or a bare graph. Keep the same object
   * between renders: a new one is laid out again.
   */
  graph: RenderInput;
  /** A run overlay: `overlayFromAttempts()` for live state, or `overlayFromSteps()`. */
  overlay?: RunOverlay;
  /** Layout direction (default top-down). */
  direction?: "TD" | "LR";
  /** Collapse helper subgraphs into single nodes: `true` for all, or ids. */
  collapse?: boolean | readonly string[];
  /**
   * Draw a summary (`summarize()`): hidden step kinds, guards and conditions
   * folded into notes, large helpers collapsed. `true` for the defaults.
   */
  summary?: boolean | SummaryOptions;
  /**
   * Which side the main path leans to: `start` (default, left when top-down)
   * or `end`, which mirrors the layout so exits peel off to the left.
   */
  lean?: "start" | "end";
  /** The rendered id of the selected node (`n3`, or `w1_n3` in a document). */
  selectedId?: string;
  /** The step name of the selected run, drawn selected among its step's run boxes. */
  selectedRun?: string;
  onNodeClick?: (node: GraphNode, id: string, event: MouseEvent) => void;
  /**
   * A click on one run of a step that has several (a fan-out item, a loop
   * iteration): each gets its own box inside the step. Without it the boxes
   * still show each run's status, and a click goes to `onNodeClick`.
   */
  onRunClick?: (
    node: GraphNode,
    id: string,
    run: RunInstance,
    event: MouseEvent,
  ) => void;
  onNodeMouseEnter?: (node: GraphNode, id: string, event: MouseEvent) => void;
  onNodeMouseLeave?: (node: GraphNode, id: string, event: MouseEvent) => void;
  /** Pan to keep the running or parked node in view as the overlay changes (default true). */
  followActive?: boolean;
  /** Show a minimap (default true) and zoom controls (default true). */
  minimap?: boolean;
  controls?: boolean;
  /** Called when the layout fails, e.g. ELK couldn't be loaded (default: `console.error`). */
  onLayoutError?: (error: unknown) => void;
  className?: string;
  style?: CSSProperties;
}

type NodeHandler = NonNullable<WorkflowGraphProps["onNodeClick"]>;

// corner radius of the edge routes, in px
const EDGE_CORNER_RADIUS = 10;
// the viewport: margin kept around a fitted graph, the zoom below which a
// tall graph is fitted to its width instead, and the most a small one grows
const FIT_PADDING = 28;
const FIT_READABLE_ZOOM = 0.8;
const FIT_MAX_ZOOM = 1.1;
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2.5;
// an active node this close to the edge of the view is panned back in
const FOLLOW_MARGIN = 48;

/** A path through the points with rounded corners. */
function roundedPath(points: Point[], radius = EDGE_CORNER_RADIUS): string {
  const [first, ...rest] = points;
  if (!first) return "";
  let d = `M ${String(first.x)} ${String(first.y)}`;
  for (let i = 0; i < rest.length; i++) {
    const p = rest[i] as Point;
    const prev = (i === 0 ? first : rest[i - 1]) as Point;
    const next = rest[i + 1];
    if (!next) {
      d += ` L ${String(p.x)} ${String(p.y)}`;
      break;
    }
    const inLen = Math.hypot(p.x - prev.x, p.y - prev.y);
    const outLen = Math.hypot(next.x - p.x, next.y - p.y);
    const r = Math.min(radius, inLen / 2, outLen / 2);
    const a = {
      x: p.x - ((p.x - prev.x) / (inLen || 1)) * r,
      y: p.y - ((p.y - prev.y) / (inLen || 1)) * r,
    };
    const b = {
      x: p.x + ((next.x - p.x) / (outLen || 1)) * r,
      y: p.y + ((next.y - p.y) / (outLen || 1)) * r,
    };
    d += ` L ${String(a.x)} ${String(a.y)} Q ${String(p.x)} ${String(p.y)} ${String(b.x)} ${String(b.y)}`;
  }
  return d;
}

function Handles({ direction }: { direction: "TD" | "LR" }): ReactElement {
  return (
    <>
      <Handle
        type="target"
        position={direction === "LR" ? Position.Left : Position.Top}
        isConnectable={false}
      />
      <Handle
        type="source"
        position={direction === "LR" ? Position.Right : Position.Bottom}
        isConnectable={false}
      />
    </>
  );
}

/** A folded note as the node shows it. */
function noteText(note: NodeNote): string {
  switch (note.kind) {
    case "guard":
      return `stops if ${note.text}`;
    case "condition":
      return `only if ${note.text}`;
    case "collapsed":
      return `${note.text} inside`;
  }
}

function stepSubtitle(data: FlowNodeData): string {
  const { node } = data;
  if (data.detail) return data.detail;
  if (node.type === "opaque") return node.reason ?? "can't be followed";
  if (node.workflow?.name && node.workflow.name !== node.label)
    return `→ ${node.workflow.name}`;
  if (node.name?.type === "opaque") return "name only known at runtime";
  if (node.name?.type === "pattern") {
    const patterns = node.name.patterns.join(" | ");
    if (patterns !== node.label) return patterns;
  }
  if (node.callee) return node.callee;
  return "";
}

type RunHandler = NonNullable<WorkflowGraphProps["onRunClick"]>;
/** The host's run click handler: through context, so node data stays plain. */
const RunClickContext = createContext<RunHandler | undefined>(undefined);

const RUN_STATUS_ICON: Record<string, string> = {
  succeeded: "✓",
  failed: "✕",
  retrying: "↻",
  running: "…",
  waiting: "⏸",
  sleeping: "⏸",
  canceled: "–",
};

function RunTiles({
  data,
  id,
}: {
  data: FlowNodeData;
  id: string;
}): ReactElement | null {
  const onRun = useContext(RunClickContext);
  const runs = data.runs;
  if (!runs) return null;
  const shown = runs.slice(0, RUN_TILES_MAX);
  const labels = runLabels(shown.map((r) => r.name));
  return (
    <div className="owg-runs nodrag nopan">
      {shown.map((run, i) => (
        <button
          key={run.name}
          type="button"
          className={`owg-run${data.selectedRun === run.name ? " owg-run-selected" : ""}`}
          data-status={run.status}
          title={`${run.name} — ${run.status}${run.attempts > 1 ? ` (${String(run.attempts)} attempts)` : ""}${run.detail ? `: ${run.detail}` : ""}`}
          onClick={
            onRun
              ? (event) => {
                  event.stopPropagation();
                  onRun(data.node, id, run, event);
                }
              : undefined
          }
        >
          <span className="owg-run-icon">
            {RUN_STATUS_ICON[run.status] ?? ""}
          </span>
          <span className="owg-run-label">{labels[i]}</span>
        </button>
      ))}
      {runs.length > shown.length ? (
        <span className="owg-run owg-run-more">
          +{String(runs.length - shown.length)}
        </span>
      ) : null}
    </div>
  );
}

const FlowNode = memo(function FlowNode({
  id,
  data,
}: NodeProps<StepNode>): ReactElement {
  const { node, status, direction, selected } = data;
  const cls = (extra: string) =>
    `owg-node ${extra}${selected ? " owg-selected" : ""}`;
  switch (node.type) {
    case "step":
    case "opaque":
    case "call": {
      const kind =
        node.type === "opaque"
          ? { icon: "eyeOff", hue: "#737373", label: "opaque" }
          : node.type === "call"
            ? { icon: "fn", hue: "#0891b2", label: "helper" }
            : stepKind(node.kind);
      const sub = stepSubtitle(data);
      return (
        <div
          className={cls(
            `owg-step${node.type === "opaque" ? " owg-opaque" : ""}${data.runs ? " owg-has-runs" : ""}`,
          )}
          data-status={status}
          style={{ "--h": kind.hue } as CSSProperties}
          title={sub || node.label}
        >
          <Handles direction={direction} />
          <div className="owg-icon">
            <Icon name={kind.icon} />
          </div>
          <div className="owg-body">
            <div className="owg-kind">
              {kind.label}
              {data.badge ? (
                <span className="owg-badge">{data.badge}</span>
              ) : null}
            </div>
            <div
              className={`owg-title${node.type === "opaque" ? " owg-mono" : ""}`}
            >
              {node.label}
            </div>
            {sub ? <div className="owg-sub">{sub}</div> : null}
            {data.notes?.map((n, i) => (
              <div
                key={i}
                className="owg-note"
                data-note={n.kind}
                title={noteText(n)}
              >
                {noteText(n)}
              </div>
            ))}
          </div>
          <RunTiles data={data} id={id} />
        </div>
      );
    }
    case "start":
      return (
        <div className={cls("owg-start")} data-status={status}>
          <Handles direction={direction} />
          <span className="owg-run-dot" data-run={data.run} />
          <span>{node.label}</span>
          {data.run ? <span className="owg-run-status">{data.run}</span> : null}
        </div>
      );
    case "end":
    case "return":
      return (
        <div className={cls("owg-end")} data-status={status} title={node.label}>
          <Handles direction={direction} />
          <Icon name={node.type === "end" ? "check" : "stop"} />
        </div>
      );
    case "throw":
      return (
        <div
          className={cls("owg-throw")}
          data-status={status}
          title={node.label}
        >
          <Handles direction={direction} />
          <Icon name="alert" />
          <span>{node.label}</span>
        </div>
      );
    default: {
      const icon =
        node.type === "branch"
          ? "branch"
          : node.type === "loop"
            ? "repeat"
            : node.type === "fork"
              ? "split"
              : node.type === "join"
                ? "merge"
                : node.type === "catch"
                  ? "shield"
                  : "broom";
      const hue =
        node.type === "loop"
          ? "#ca8a04"
          : node.type === "fork" || node.type === "join"
            ? "#0891b2"
            : node.type === "catch"
              ? "#dc2626"
              : "#7c3aed";
      return (
        <div
          className={cls(`owg-pill owg-${node.type}`)}
          data-status={status}
          style={{ "--h": hue } as CSSProperties}
          title={node.label}
        >
          <Handles direction={direction} />
          <Icon name={icon} />
          <span className="owg-pill-text">{node.label}</span>
        </div>
      );
    }
  }
});

const FlowGroup = memo(function FlowGroup({
  data,
}: NodeProps<GroupNode>): ReactElement {
  const each = data.label.startsWith("each ");
  return (
    <div
      className={`owg-group${data.kind === "workflow" ? " owg-workflow" : ""}`}
    >
      <div className="owg-group-label">
        <Icon
          name={data.kind === "workflow" ? "workflow" : each ? "split" : "fn"}
        />
        {data.kind === "workflow" || each ? (
          <span>{data.label}</span>
        ) : (
          <code>{data.label}</code>
        )}
      </div>
    </div>
  );
});

const FlowEdgeView = memo(function FlowEdgeView({
  id,
  data,
  markerEnd,
}: EdgeProps<FlowEdge>): ReactElement | null {
  if (!data) return null;
  const path = roundedPath(data.points);
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        className="owg-edge-path"
        data-kind={data.kind}
        data-visited={String(data.visited)}
        data-active={String(data.active)}
        {...(markerEnd ? { markerEnd } : {})}
      />
      {data.label && data.labelPosition ? (
        <EdgeLabelRenderer>
          <div
            className="owg-edge-label nodrag nopan"
            data-kind={data.kind}
            data-visited={String(data.visited)}
            style={{
              transform: `translate(-50%, -50%) translate(${String(data.labelPosition.x)}px, ${String(data.labelPosition.y)}px)`,
            }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});

// module constants: React Flow remounts every node when these change identity
const nodeTypes = { owgNode: FlowNode, owgGroup: FlowGroup };
const edgeTypes = { owgEdge: FlowEdgeView };

const MINIMAP_COLORS: Partial<Record<OverlayState, string>> = {
  succeeded: "#86efac",
  visited: "#bbf7d0",
  running: "#fbbf24",
  current: "#fbbf24",
  retrying: "#c084fc",
  failed: "#f87171",
  sleeping: "#93c5fd",
  waiting: "#93c5fd",
  parked: "#93c5fd",
  canceled: "#d4d4d4",
};

type AnyNode = StepNode | GroupNode;

const NO_NODES: AnyNode[] = [];
const NO_EDGES: FlowEdge[] = [];

const minimapNodeColor = (n: AnyNode): string => {
  if (n.type === "owgGroup") return "rgba(124,92,255,0.06)";
  const { status } = n.data as FlowNodeData;
  return (status && MINIMAP_COLORS[status]) ?? "#e4e1ec";
};
const minimapNodeStroke = (n: AnyNode): string =>
  n.type === "owgGroup" ? "#d9d5e3" : "transparent";

/** Adapt a host's handler to React Flow's, for graph nodes only. */
function nodeHandler(
  fn: NodeHandler | undefined,
): NodeMouseHandler<AnyNode> | undefined {
  return fn
    ? (event, node) => {
        if (node.type === "owgNode")
          fn((node.data as FlowNodeData).node, node.id, event);
      }
    : undefined;
}

function Graph(props: WorkflowGraphProps): ReactElement {
  const {
    graph,
    overlay,
    direction = "TD",
    collapse = false,
    summary = true,
    lean = "start",
    selectedId,
    selectedRun,
    followActive = true,
    minimap = true,
    controls = true,
  } = props;
  injectStyles();
  const [layout, setLayout] = useState<FlowLayout | undefined>();
  const collapseKey = Array.isArray(collapse)
    ? collapse.join(",")
    : String(collapse);
  // options compared by value: a new object with the same content keeps the layout
  const summaryKey = JSON.stringify(summary);

  const onLayoutError = useRef(props.onLayoutError);
  onLayoutError.current = props.onLayoutError;

  // overlays mapped per workflow (and through collapse) by the shared
  // renderer logic, and how many run boxes each step draws
  const { overlays, runs } = useMemo(() => {
    const map = new Map<string, RunOverlay | undefined>();
    const counts: Record<string, number> = {};
    for (const unit of units(graph, {
      collapse,
      summary,
      ...(overlay ? { overlay } : {}),
    })) {
      map.set(unit.prefix, unit.overlay);
      for (const node of unit.graph.nodes) {
        if (node.type !== "step") continue;
        const n = unit.overlay?.states?.[node.id]?.instances?.length ?? 0;
        if (n > 1) counts[unit.prefix + node.id] = n;
      }
    }
    return { overlays: map, runs: counts };
  }, [graph, overlay, collapseKey, summaryKey]);
  // the layout reads the counts by value: only a new run moves anything
  const runsKey = JSON.stringify(runs);

  // layout depends on the graph's shape and each step's run count, never on
  // run status
  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        const next = await layoutGraph(graph, {
          direction,
          collapse,
          summary,
          lean,
          runs,
        });
        if (alive) setLayout(next);
      } catch (error) {
        if (!alive) return;
        if (onLayoutError.current) onLayoutError.current(error);
        else console.error("openworkflow-graph: layout failed", error);
      }
    };
    void run();
    return () => {
      alive = false;
    };
    // `collapse` and `summary` are compared by value, through their keys
  }, [graph, direction, collapseKey, summaryKey, lean, runsKey]);

  // the last elements, so unchanged nodes and edges keep their identity
  const built = useRef<FlowElements | undefined>(undefined);
  const elements = useMemo(() => {
    built.current = layout
      ? flowElements(layout, overlays, selectedId, built.current, selectedRun)
      : undefined;
    return built.current;
  }, [layout, overlays, selectedId, selectedRun]);
  const activeId = elements?.activeId;

  const flow = useReactFlow();
  const container = useRef<HTMLDivElement>(null);

  // fit when the layout changes: the whole graph when it fits at a readable
  // zoom, otherwise its width, top-aligned, to scroll through
  useEffect(() => {
    if (!layout) return;
    const frame = requestAnimationFrame(() => {
      const cw = container.current?.clientWidth ?? 0;
      const ch = container.current?.clientHeight ?? 0;
      if (cw === 0 || ch === 0 || layout.width === 0) return;
      const pad = FIT_PADDING;
      const whole = Math.min(
        (cw - pad * 2) / layout.width,
        (ch - pad * 2) / layout.height,
      );
      const byWidth = Math.min((cw - pad * 2) / layout.width, 1);
      const zoom = Math.min(
        FIT_MAX_ZOOM,
        Math.max(whole, Math.min(byWidth, FIT_READABLE_ZOOM)),
      );
      const x = (cw - layout.width * zoom) / 2;
      const y =
        layout.height * zoom + pad * 2 > ch
          ? pad
          : (ch - layout.height * zoom) / 2;
      void flow.setViewport({ x, y, zoom }, { duration: 250 });
    });
    return () => cancelAnimationFrame(frame);
  }, [layout, flow]);

  // follow the active node when it leaves the viewport
  const lastActive = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!followActive || !activeId || activeId === lastActive.current) return;
    lastActive.current = activeId;
    const internal = flow.getInternalNode(activeId);
    if (!internal) return;
    const { x, y } = internal.internals.positionAbsolute;
    const w = internal.measured.width ?? 0;
    const h = internal.measured.height ?? 0;
    const { x: vx, y: vy, zoom } = flow.getViewport();
    const left = x * zoom + vx;
    const top = y * zoom + vy;
    const width = container.current?.clientWidth ?? 0;
    const height = container.current?.clientHeight ?? 0;
    const margin = FOLLOW_MARGIN;
    const inside =
      left >= margin &&
      top >= margin &&
      left + w * zoom <= width - margin &&
      top + h * zoom <= height - margin;
    if (!inside) {
      void flow.setCenter(x + w / 2, y + h / 2, { zoom, duration: 400 });
    }
  }, [activeId, followActive, flow]);

  const { onNodeClick, onNodeMouseEnter, onNodeMouseLeave, onRunClick } = props;
  const onClick = useMemo(() => nodeHandler(onNodeClick), [onNodeClick]);
  const onEnter = useMemo(
    () => nodeHandler(onNodeMouseEnter),
    [onNodeMouseEnter],
  );
  const onLeave = useMemo(
    () => nodeHandler(onNodeMouseLeave),
    [onNodeMouseLeave],
  );

  return (
    <RunClickContext.Provider value={onRunClick}>
      <div
        ref={container}
        className={`owg-root${props.className ? ` ${props.className}` : ""}`}
        style={props.style}
      >
        <ReactFlow<AnyNode, FlowEdge>
          nodes={elements?.nodes ?? NO_NODES}
          edges={elements?.edges ?? NO_EDGES}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesFocusable={false}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          {...(onClick ? { onNodeClick: onClick } : {})}
          {...(onEnter ? { onNodeMouseEnter: onEnter } : {})}
          {...(onLeave ? { onNodeMouseLeave: onLeave } : {})}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={18}
            size={1.2}
            color="#d6d2e2"
          />
          {controls ? <Controls showInteractive={false} /> : null}
          {minimap ? (
            <MiniMap
              pannable
              zoomable
              maskColor="rgba(245,244,248,0.7)"
              nodeColor={minimapNodeColor}
              nodeStrokeColor={minimapNodeStroke}
              nodeBorderRadius={6}
            />
          ) : null}
        </ReactFlow>
      </div>
    </RunClickContext.Provider>
  );
}

/**
 * An interactive OpenWorkflow graph: ELK layout, a card per step kind, and a
 * live run overlay drawn as status. Needs React Flow's stylesheet:
 * `import "@xyflow/react/dist/style.css"`.
 */
export function WorkflowGraph(props: WorkflowGraphProps): ReactElement {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}
