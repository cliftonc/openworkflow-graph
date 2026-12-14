/**
 * The canonical JSON output of `openworkflow-graph`. Renderers and the step
 * matcher read only this shape, so a host can store the JSON and render it
 * later without the source code.
 */

/** Version of the JSON document shape. Bumped on breaking changes. */
export const SCHEMA_VERSION = 1;

/** A position in a source file. Lines and columns start at 1. */
export interface SourceSpan {
  /** Path relative to the extraction root, with `/` separators. */
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** The step kinds of OpenWorkflow's `StepApi`. */
export type BuiltinStepKind =
  "run" | "runWorkflow" | "sleep" | "sendSignal" | "waitForSignal";

/**
 * The structural role of a node.
 *
 * - `start` / `end`: entry and normal completion of the workflow function
 * - `step`: a durable step (`kind` says which)
 * - `branch`: `if`, `switch`, `?:`, `&&`, `||` or `??`
 * - `loop`: the head of a `for`, `for…of`, `for…in`, `while` or `do…while`
 * - `fork` / `join`: parallel fan-out and fan-in
 * - `catch` / `finally`: entry to an error handler
 * - `return` / `throw`: terminal nodes
 * - `opaque`: code the extractor saw but couldn't represent
 * - `call`: a collapsed helper subgraph (only produced by `collapseSubgraphs`)
 */
export type NodeType =
  | "start"
  | "end"
  | "step"
  | "branch"
  | "loop"
  | "fork"
  | "join"
  | "catch"
  | "finally"
  | "return"
  | "throw"
  | "opaque"
  | "call";

/**
 * A step name as written in the source.
 *
 * - `literal`: a known string, `patterns` holds it
 * - `pattern`: a template or alternatives; `*` in `patterns` matches any text
 * - `opaque`: computed at runtime; `patterns` is empty
 */
export interface StepName {
  type: "literal" | "pattern" | "opaque";
  /** Display text: the literal, the patterns joined by `|`, or the source. */
  text: string;
  patterns: string[];
}

/** The child workflow started by a `runWorkflow` step. */
export interface ChildWorkflowRef {
  /** The child's workflow name, or `null` when it can't be determined. */
  name: string | null;
  /** Where the child workflow is defined, when the extractor found it. */
  span?: SourceSpan;
}

export interface GraphNode {
  /** Unique within the workflow graph. */
  id: string;
  type: NodeType;
  /**
   * For `step` nodes, the step kind: one of {@link BuiltinStepKind}, or the
   * `kind` of an `@openworkflow-step` tag.
   */
  kind?: string;
  /** Short display label. */
  label: string;
  /** For `step` nodes, the durable step name. */
  name?: StepName;
  /** For `runWorkflow` steps, the child workflow. */
  workflow?: ChildWorkflowRef;
  /** For `step` nodes created by an `@openworkflow-step` tag, the callee. */
  callee?: string;
  /**
   * For `step` nodes whose `@openworkflow-step` tag has a `renamedFrom`
   * option: the step's previous name, when the call passes one. A host that
   * looks up recorded history under it makes the rename replay-safe, so
   * `diffWorkflows` treats the old name as renamed rather than removed.
   */
  renamedFrom?: StepName;
  /** For `opaque` nodes, why the code couldn't be represented. */
  reason?: string;
  /** The innermost subgraph that contains this node. */
  subgraph?: string;
  span: SourceSpan;
}

/**
 * - `next`: sequential flow
 * - `branch`: one arm of a branch; `label` is the condition
 * - `loop`: from a loop head into its body
 * - `back`: from the end of a loop body back to its head
 * - `exit`: leaving a loop, including `break`
 * - `fork` / `join`: into and out of a parallel branch
 * - `error`: a thrown error, to a `catch` or `finally` node
 */
export type EdgeKind =
  "next" | "branch" | "loop" | "back" | "exit" | "fork" | "join" | "error";

export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  /** Condition source text or a short description. */
  label?: string;
}

/** A helper function or method call, inlined at its call site. */
export interface Subgraph {
  id: string;
  kind: "call";
  /** The called function, e.g. `fixIssue()` or `Repo.sync()`. */
  label: string;
  /** The enclosing subgraph, for helpers that call helpers. */
  parent?: string;
  /** The call site. */
  span: SourceSpan;
  /** The called function's declaration. */
  definition: SourceSpan;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  subgraphs: Subgraph[];
}

export interface WorkflowStats {
  nodes: number;
  edges: number;
  steps: number;
  /** Nodes of type `opaque`. */
  opaque: number;
  /** Step nodes whose name is `opaque`. */
  opaqueNames: number;
}

export interface WorkflowGraph {
  /** The workflow name, or `null` when it isn't a literal. */
  name: string | null;
  version?: string;
  file: string;
  span: SourceSpan;
  graph: Graph;
  stats: WorkflowStats;
}

export interface Diagnostic {
  level: "error" | "warning";
  message: string;
  span?: SourceSpan;
}

export interface GraphDocument {
  schemaVersion: typeof SCHEMA_VERSION;
  workflows: WorkflowGraph[];
  diagnostics: Diagnostic[];
}
