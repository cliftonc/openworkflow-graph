import { Node } from "ts-morph";

/** The JSDoc tag that marks a host function as a durable step. */
export const STEP_TAG = "openworkflow-step";

/**
 * A parsed `@openworkflow-step kind=<kind> name=<argIndex>[.<property>…]`.
 */
export interface StepTag {
  kind: string;
  /** Index of the argument that holds the step name. */
  nameArgument?: number;
  /** Property path into that argument, e.g. `["name"]` for `name=0.name`. */
  namePath: string[];
}

const TAG_PATTERN = new RegExp(String.raw`@${STEP_TAG}\b([^\n@]*)`);

/** Parse the tag out of a comment, or return `undefined` if it isn't there. */
export function parseStepTag(comment: string): StepTag | undefined {
  const match = TAG_PATTERN.exec(comment);
  if (!match) {
    return undefined;
  }
  const tag: StepTag = { kind: "step", namePath: [] };
  const body = (match[1] ?? "").replaceAll(/\*\/.*$/g, "");
  for (const token of body.trim().split(/\s+/)) {
    const [key, value] = token.split("=", 2);
    if (key === "kind" && value) {
      tag.kind = value;
    } else if (key === "name" && value) {
      const [index, ...path] = value.split(".");
      const parsed = Number(index);
      if (Number.isInteger(parsed) && parsed >= 0) {
        tag.nameArgument = parsed;
        tag.namePath = path;
      }
    }
  }
  return tag;
}

/** The JSDoc tag that marks a host function as a workflow definition. */
export const WORKFLOW_TAG = "openworkflow-workflow";

/**
 * A parsed `@openworkflow-workflow spec=<path> fn=<path>`. Paths are an
 * argument index then property names: `fn=0.run` is the `run` method of the
 * first argument. Defaults match OpenWorkflow's `defineWorkflow(spec, fn)`.
 */
export interface WorkflowTag {
  spec: string[];
  fn: string[];
}

const WORKFLOW_TAG_PATTERN = new RegExp(
  String.raw`@${WORKFLOW_TAG}\b([^\n@]*)`,
);

export function parseWorkflowTag(comment: string): WorkflowTag | undefined {
  const match = WORKFLOW_TAG_PATTERN.exec(comment);
  if (!match) {
    return undefined;
  }
  const tag: WorkflowTag = { spec: ["0"], fn: ["1"] };
  const body = (match[1] ?? "").replaceAll(/\*\/.*$/g, "");
  for (const token of body.trim().split(/\s+/)) {
    const [key, value] = token.split("=", 2);
    if (
      (key === "spec" || key === "fn") &&
      value &&
      /^\d+(\.[\w$]+)*$/.test(value)
    ) {
      tag[key] = value.split(".");
    }
  }
  return tag;
}

/** The workflow tag on any declaration of the symbol a callee refers to. */
export function findWorkflowTag(callee: Node): WorkflowTag | undefined {
  let symbol = callee.getSymbol();
  if (symbol?.isAlias()) {
    symbol = symbol.getAliasedSymbol() ?? symbol;
  }
  for (const declaration of symbol?.getDeclarations() ?? []) {
    for (const comment of commentsOf(declaration)) {
      const tag = parseWorkflowTag(comment);
      if (tag) {
        return tag;
      }
    }
  }
  return undefined;
}

/** The comments that document a declaration. */
function commentsOf(declaration: Node): string[] {
  let node = declaration;
  if (Node.isVariableDeclaration(node)) {
    node = node.getVariableStatement() ?? node;
  }
  const comments = node.getLeadingCommentRanges().map((r) => r.getText());
  if (Node.isJSDocable(node)) {
    comments.push(...node.getJsDocs().map((doc) => doc.getText()));
  }
  return comments;
}

/** The step tag on one declaration, if it has one. */
export function findStepTagOnDeclaration(
  declaration: Node,
): StepTag | undefined {
  for (const comment of commentsOf(declaration)) {
    const tag = parseStepTag(comment);
    if (tag) {
      return tag;
    }
  }
  return undefined;
}

/** The step tag on any declaration of the symbol a callee refers to. */
export function findStepTag(callee: Node): StepTag | undefined {
  let symbol = callee.getSymbol();
  if (symbol?.isAlias()) {
    symbol = symbol.getAliasedSymbol() ?? symbol;
  }
  for (const declaration of symbol?.getDeclarations() ?? []) {
    const tag = findStepTagOnDeclaration(declaration);
    if (tag) {
      return tag;
    }
  }
  return undefined;
}
