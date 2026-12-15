/**
 * An interactive React Flow renderer. Import as `openworkflow-graph/react`.
 * Needs the optional peers `react`, `@xyflow/react` and `elkjs`; nothing else
 * in the package loads them.
 */
export { WorkflowGraph, type WorkflowGraphProps } from "./WorkflowGraph.js";
export type { FlowNodeData } from "./elements.js";
export {
  layoutGraph,
  nodeSize,
  type FlowLayout,
  type LaidOutEdge,
  type LaidOutGroup,
  type LaidOutNode,
  type LayoutOptions,
  type Point,
} from "./layout.js";
export type { NodeNote, SummaryOptions } from "../summarize.js";
export { CSS as WORKFLOW_GRAPH_CSS } from "./styles.js";
