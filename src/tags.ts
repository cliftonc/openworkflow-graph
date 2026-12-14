import { Node } from "ts-morph";

/** The JSDoc tag that marks a host function as a durable step. */
export const STEP_TAG = "openworkflow-step";

/**
 * A parsed `@openworkflow-step kind=<kind> name=<argIndex>[.<property>…]
 * recorded=<template> fn=<argIndex> renamedFrom=<argIndex>[.<property>…]`.
 */
export interface StepTag {
  kind: string;
  /** Index of the argument that holds the step name. */
  nameArgument?: number;
  /** Property path into that argument, e.g. `["name"]` for `name=0.name`. */
  namePath: string[];
  /**
   * The name the host records, with `{name}` standing for the name argument:
   * `recorded="notify:{name}"`. Without it the name is recorded as written.
   */
  recorded?: string;
  /**
   * Index of a callback argument whose body runs inside the step, e.g.
   * `fn=1` for `ctx.phase(name, async () => …)`. Its steps are drawn nested.
   */
  callbackArgument?: number;
  /**
   * Index of the argument that holds the step's previous name, when a host
   * lets a renamed step keep its recorded history:
   * `renamedFrom=2.renamedFrom` for `ctx.step(name, fn, { renamedFrom })`.
   */
  renamedFromArgument?: number;
  /** Property path into that argument; set with `renamedFromArgument`. */
  renamedFromPath?: string[];
}

/** `key=value` pairs; a value may be quoted with `"` or `'`. */
function tagOptions(body: string): Map<string, string> {
  const options = new Map<string, string>();
  const text = body.replaceAll(/\*\/.*$/g, "");
  for (const match of text.matchAll(
    /([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g,
  )) {
    const [, key, double, single, bare] = match;
    const value = double ?? single ?? bare;
    if (key && value !== undefined) {
      options.set(key, value);
    }
  }
  return options;
}

function argumentIndex(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) {
    return undefined;
  }
  return Number(value);
}

const TAG_PATTERN = new RegExp(String.raw`@${STEP_TAG}(?![\w-])([^\n@]*)`);

/** Parse the tag out of a comment, or return `undefined` if it isn't there. */
export function parseStepTag(comment: string): StepTag | undefined {
  const match = TAG_PATTERN.exec(comment);
  if (!match) {
    return undefined;
  }
  const tag: StepTag = { kind: "step", namePath: [] };
  const options = tagOptions(match[1] ?? "");
  const kind = options.get("kind");
  if (kind) {
    tag.kind = kind;
  }
  const name = options.get("name");
  if (name) {
    const [index, ...path] = name.split(".");
    const parsed = argumentIndex(index);
    if (parsed !== undefined) {
      tag.nameArgument = parsed;
      tag.namePath = path;
    }
  }
  const recorded = options.get("recorded");
  if (recorded) {
    tag.recorded = recorded;
  }
  const fn = argumentIndex(options.get("fn"));
  if (fn !== undefined) {
    tag.callbackArgument = fn;
  }
  const renamedFrom = options.get("renamedFrom");
  if (renamedFrom) {
    const [index, ...path] = renamedFrom.split(".");
    const parsed = argumentIndex(index);
    if (parsed !== undefined) {
      tag.renamedFromArgument = parsed;
      tag.renamedFromPath = path;
    }
  }
  return tag;
}

/** The JSDoc tag that marks a host function as a parallel fan-out. */
export const PARALLEL_TAG = "openworkflow-parallel";

/**
 * A parsed `@openworkflow-parallel items=<argIndex> fn=<argIndex>`: a host
 * helper that runs the callback once per item, concurrently, like
 * `ctx.parallel(items, { max }, async (item) => …)` (`items=0 fn=2`).
 * Defaults: `items=0 fn=1`.
 */
export interface ParallelTag {
  itemsArgument: number;
  callbackArgument: number;
}

const PARALLEL_TAG_PATTERN = new RegExp(
  String.raw`@${PARALLEL_TAG}(?![\w-])([^\n@]*)`,
);

export function parseParallelTag(comment: string): ParallelTag | undefined {
  const match = PARALLEL_TAG_PATTERN.exec(comment);
  if (!match) {
    return undefined;
  }
  const options = tagOptions(match[1] ?? "");
  return {
    itemsArgument: argumentIndex(options.get("items")) ?? 0,
    callbackArgument: argumentIndex(options.get("fn")) ?? 1,
  };
}

/** The JSDoc tag that marks a host function that runs a callback once, inline. */
export const INLINE_TAG = "openworkflow-inline";

/**
 * A parsed `@openworkflow-inline fn=<argIndex>`: a host helper that is not a
 * step itself but runs the callback once, in place, like
 * `ctx.sandboxSession(name, opts, async (session) => …)` (`fn=2`). The
 * callback's steps are drawn in a subgraph at the call. Default: `fn=1`.
 */
export interface InlineTag {
  callbackArgument: number;
}

const INLINE_TAG_PATTERN = new RegExp(
  String.raw`@${INLINE_TAG}(?![\w-])([^\n@]*)`,
);

export function parseInlineTag(comment: string): InlineTag | undefined {
  const match = INLINE_TAG_PATTERN.exec(comment);
  if (!match) {
    return undefined;
  }
  const options = tagOptions(match[1] ?? "");
  return { callbackArgument: argumentIndex(options.get("fn")) ?? 1 };
}

/** The inline tag on any declaration of the symbol a callee refers to. */
export function findInlineTag(callee: Node): InlineTag | undefined {
  return findTag(callee, parseInlineTag);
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
  return findTag(callee, parseWorkflowTag);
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

/** The first tag `parse` finds on any declaration of a callee's symbol. */
function findTag<T>(
  callee: Node,
  parse: (comment: string) => T | undefined,
): T | undefined {
  let symbol = callee.getSymbol();
  if (symbol?.isAlias()) {
    symbol = symbol.getAliasedSymbol() ?? symbol;
  }
  for (const declaration of symbol?.getDeclarations() ?? []) {
    for (const comment of commentsOf(declaration)) {
      const tag = parse(comment);
      if (tag) {
        return tag;
      }
    }
  }
  return undefined;
}

/** The step tag on any declaration of the symbol a callee refers to. */
export function findStepTag(callee: Node): StepTag | undefined {
  return findTag(callee, parseStepTag);
}

/** The parallel tag on any declaration of the symbol a callee refers to. */
export function findParallelTag(callee: Node): ParallelTag | undefined {
  return findTag(callee, parseParallelTag);
}
