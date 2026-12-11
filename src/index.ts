export {
  extract,
  opaqueCount,
  opaqueNameCount,
  type ExtractOptions,
} from "./extract.js";
export {
  matchSteps,
  overlayFromSteps,
  type MatchResult,
  type RecordedStep,
  type RunOverlay,
  type StepMatch,
} from "./match.js";
export {
  collapseSubgraphs,
  toDot,
  toMermaid,
  type RenderInput,
  type RenderOptions,
} from "./render/index.js";
export {
  PARALLEL_TAG,
  STEP_TAG,
  WORKFLOW_TAG,
  parseParallelTag,
  parseStepTag,
  parseWorkflowTag,
  type ParallelTag,
  type StepTag,
  type WorkflowTag,
} from "./tags.js";
export * from "./schema.js";
