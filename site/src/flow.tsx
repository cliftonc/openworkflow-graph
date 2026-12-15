import "@xyflow/react/dist/style.css";
import type { RunOverlay } from "openworkflow-graph/match";
import { WorkflowGraph } from "openworkflow-graph/react";
import type { GraphDocument, GraphNode } from "openworkflow-graph/schema";
import { createRoot, type Root } from "react-dom/client";

export interface FlowProps {
  graph: GraphDocument;
  overlay?: RunOverlay;
  direction: "TD" | "LR";
  collapse: boolean;
  summary: boolean;
  selectedId?: string;
  onClick: (id: string) => void;
  onEnter: (id: string, x: number, y: number) => void;
  onLeave: () => void;
}

let root: Root | undefined;
let latest: FlowProps | undefined;

// Module-level so their identity never changes: a fresh arrow per render
// would defeat the component's memoised node handlers on every live tick.
const onNodeClick = (_node: GraphNode, id: string): void => latest?.onClick(id);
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
      onNodeClick={onNodeClick}
      onNodeMouseEnter={onNodeMouseEnter}
      onNodeMouseLeave={onNodeMouseLeave}
    />,
  );
}
