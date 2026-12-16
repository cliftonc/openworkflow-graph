import "@xyflow/react/dist/style.css";
import type { RunInstance, RunOverlay } from "openworkflow-graph/live";
import { WorkflowGraph } from "openworkflow-graph/react";
import type { SummaryOptions } from "openworkflow-graph/render";
import type { GraphDocument, GraphNode } from "openworkflow-graph/schema";
import { createRoot, type Root } from "react-dom/client";

export interface FlowProps {
  graph: GraphDocument;
  overlay?: RunOverlay;
  direction: "TD" | "LR";
  collapse: boolean;
  summary: boolean | SummaryOptions;
  selectedId?: string;
  /** The step name of the selected run box. */
  selectedRun?: string;
  onClick: (id: string) => void;
  /** A run box inside a step with several runs: its node id and step name. */
  onRunClick: (id: string, run: string) => void;
  onEnter: (id: string, x: number, y: number) => void;
  onLeave: () => void;
}

let root: Root | undefined;
let latest: FlowProps | undefined;

// Module-level so their identity never changes: a fresh arrow per render
// would defeat the component's memoised node handlers on every live tick.
const onNodeClick = (_node: GraphNode, id: string): void => latest?.onClick(id);
const onRunClick = (_node: GraphNode, id: string, run: RunInstance): void =>
  latest?.onRunClick(id, run.name);
const onNodeMouseEnter = (
  _node: GraphNode,
  id: string,
  e: { clientX: number; clientY: number },
): void => latest?.onEnter(id, e.clientX, e.clientY);
const onNodeMouseLeave = (): void => latest?.onLeave();

/** Render the React Flow view into `el` (mounting once). */
export function renderFlow(el: HTMLElement, props: FlowProps): void {
  latest = props;
  root ??= createRoot(el);
  root.render(
    <WorkflowGraph
      graph={props.graph}
      direction={props.direction}
      collapse={props.collapse}
      summary={props.summary}
      {...(props.overlay ? { overlay: props.overlay } : {})}
      {...(props.selectedId ? { selectedId: props.selectedId } : {})}
      {...(props.selectedRun ? { selectedRun: props.selectedRun } : {})}
      onNodeClick={onNodeClick}
      onRunClick={onRunClick}
      onNodeMouseEnter={onNodeMouseEnter}
      onNodeMouseLeave={onNodeMouseLeave}
    />,
  );
}
