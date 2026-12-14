import {
  literalName,
  literalProperty,
  nameOf,
  nameOfProperty,
  oneLine,
  opaqueName,
  patternName,
  unwrap,
} from "./names.js";
import type {
  BuiltinStepKind,
  ChildWorkflowRef,
  Diagnostic,
  EdgeKind,
  Graph,
  GraphEdge,
  GraphNode,
  SourceSpan,
  StepName,
  Subgraph,
} from "./schema.js";
import {
  type InlineTag,
  type ParallelTag,
  findInlineTag,
  findParallelTag,
  findStepTag,
  findStepTagOnDeclaration,
} from "./tags.js";
import {
  type ArrowFunction,
  type CallExpression,
  type ConstructorDeclaration,
  type NewExpression,
  type Expression,
  type FunctionDeclaration,
  type FunctionExpression,
  type MethodDeclaration,
  Node,
  type Statement,
  SyntaxKind,
  type Type,
  VariableDeclarationKind,
  type ts,
} from "ts-morph";

export type FunctionNode =
  | ConstructorDeclaration
  | ArrowFunction
  | FunctionExpression
  | FunctionDeclaration
  | MethodDeclaration;

/** An edge waiting for the node that comes next. */
interface Pending {
  from: string;
  kind: EdgeKind;
  label?: string;
  /** Set when the edge leaves through `break`, `continue` or `throw`. */
  jump?: string;
}

/** The open ends of the flow at some point in the code. */
type Frontier = Pending[];

/** A loop, `switch` or labelled block that `break` / `continue` can target. */
interface Breakable {
  type: "loop" | "switch" | "block";
  head?: string;
  labels: string[];
  breaks: Frontier;
  continues: Frontier;
}

interface FunctionFrame {
  workflow: boolean;
  returns: Frontier;
  breakables: Breakable[];
}

interface TryFrame {
  /** Step and opaque nodes that can throw into this handler. */
  sources: string[];
  /** `throw` statements that land in this handler. */
  throws: Frontier;
}

interface Snapshot {
  diagnostics: number;
  nodes: number;
  edges: number;
  subgraphs: number;
  flow: number;
  tries: [number, number][];
  frames: number[];
  breakables: [number, number][];
}

const STEP_METHODS = new Set<string>([
  "run",
  "runWorkflow",
  "sleep",
  "sendSignal",
  "waitForSignal",
] satisfies BuiltinStepKind[]);

const PROMISE_COMBINATORS = new Set(["all", "allSettled", "any", "race"]);
const FAN_OUT_METHODS = new Set(["map", "flatMap", "forEach"]);
const MAX_CALL_DEPTH = 32;

export function isFunctionNode(node: Node): node is FunctionNode {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node)
  );
}

/** The source text of a condition's negation, without redundant parens. */
function negate(text: string, node: Node): string {
  if (
    Node.isPrefixUnaryExpression(node) &&
    node.getOperatorToken() === SyntaxKind.ExclamationToken
  ) {
    const operand = node.getOperand();
    if (!Node.isBinaryExpression(unwrap(operand))) {
      return oneLine(operand.getText());
    }
  }
  if (
    Node.isIdentifier(node) ||
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node) ||
    Node.isCallExpression(node) ||
    Node.isParenthesizedExpression(node)
  ) {
    return `!${text}`;
  }
  return `!(${text})`;
}

function edgeFrom(from: string, kind: EdgeKind, label?: string): Pending {
  return label === undefined ? { from, kind } : { from, kind, label };
}

/** A copy of a pending edge with some fields changed. */
function retag(pending: Pending, patch: Partial<Pending>): Pending {
  return Object.assign({}, pending, patch);
}

/** A `break` out of a loop. */
function exitOf(pending: Pending): Pending {
  const label = jumpLabel(pending);
  return {
    from: pending.from,
    kind: "exit",
    ...(label === undefined ? {} : { label }),
  };
}

/** A `break` out of a `switch` or block: ordinary flow. */
function plain(pending: Pending): Pending {
  return {
    from: pending.from,
    kind: pending.kind,
    ...(pending.label === undefined ? {} : { label: pending.label }),
  };
}

/** Label for an edge that leaves through `break`, `continue` or `throw`. */
function jumpLabel(pending: Pending, fallback?: string): string | undefined {
  if (pending.jump) {
    return pending.label ? `${pending.label} (${pending.jump})` : pending.jump;
  }
  return pending.label ?? fallback;
}

function isExternal(node: Node): boolean {
  const file = node.getSourceFile();
  return file.isDeclarationFile() || file.isInNodeModules();
}

/** A short name for a callee: `fn`, `obj.method` or `….then`. */
function calleeText(call: Node): string {
  if (!Node.isCallExpression(call) && !Node.isNewExpression(call)) {
    return "?";
  }
  const callee = unwrap(call.getExpression());
  if (Node.isPropertyAccessExpression(callee)) {
    const receiver = unwrap(callee.getExpression());
    return Node.isIdentifier(receiver) || Node.isThisExpression(receiver)
      ? `${receiver.getText()}.${callee.getName()}`
      : `….${callee.getName()}`;
  }
  return oneLine(callee.getText());
}

/** Does a type (or the type a promise resolves to) have tagged step methods? */
function hasTaggedMembers(type: Type): boolean {
  let resolved = type;
  const awaited = resolved.getTypeArguments()[0];
  if (resolved.getSymbol()?.getName() === "Promise" && awaited) {
    resolved = awaited;
  }
  return resolved
    .getProperties()
    .some((property) =>
      property
        .getDeclarations()
        .some((declaration) => findStepTagOnDeclaration(declaration)),
    );
}

/**
 * Does the call return an object with `@openworkflow-step` methods? A host
 * that wraps the step API this way exposes its steps through the tags.
 */
function returnsTaggedHost(call: Node): boolean {
  return hasTaggedMembers(call.getType());
}

/** Is this value a host context, an object with tagged step methods? */
function isTaggedHost(value: Node): boolean {
  return (
    (Node.isIdentifier(value) ||
      Node.isPropertyAccessExpression(value) ||
      Node.isThisExpression(value)) &&
    hasTaggedMembers(value.getType())
  );
}

/**
 * Why a called function can't be followed, from its declarations: none at
 * all, declarations without a body, or only a `.d.ts` (a package consumed
 * through its build output). `declarationFile` is set for the last case.
 */
function whyUnfollowable(call: Node): {
  reason: string;
  declarationFile?: Node;
} {
  const callee =
    Node.isCallExpression(call) || Node.isNewExpression(call)
      ? unwrap(call.getExpression())
      : call;
  let symbol = callee.getSymbol();
  if (symbol?.isAlias()) {
    symbol = symbol.getAliasedSymbol() ?? symbol;
  }
  const declarations = symbol?.getDeclarations() ?? [];
  if (declarations.length === 0) {
    return { reason: "its declaration can't be found" };
  }
  const file = declarations[0]?.getSourceFile();
  if (declarations.every((d) => d.getSourceFile().isDeclarationFile())) {
    const program = callee.getProject().getProgram().compilerObject;
    const builtin = declarations.some((d) =>
      program.isSourceFileDefaultLibrary(d.getSourceFile().compilerNode),
    );
    return builtin || !file
      ? { reason: "it is a built-in" }
      : {
          reason: "only its .d.ts declaration is visible",
          declarationFile: file,
        };
  }
  if (declarations.some((d) => d.getSourceFile().isInNodeModules())) {
    return { reason: "it is in node_modules" };
  }
  return { reason: "it has no body" };
}

export interface BuilderOptions {
  /** Maps a source node to a span with a root-relative path. */
  span: (node: Node) => SourceSpan;
  /** Resolves the child workflow of a `runWorkflow` spec argument. */
  childWorkflow: (spec: Node) => ChildWorkflowRef;
}

/**
 * Builds the flow graph of one workflow function. Walks the function body
 * with a "frontier" of open edges; each node that is added takes every open
 * edge as an incoming edge. Structures that turn out to contain no steps are
 * rolled back, so plain code never shows up in the graph.
 */
export class GraphBuilder {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  readonly subgraphs: Subgraph[] = [];
  /** Problems found while building, for the document's diagnostics. */
  readonly diagnostics: Diagnostic[] = [];
  private nodeSequence = 0;
  private subgraphSequence = 0;
  /** Bumped by flow that adds no node: break, continue, helper returns. */
  private flowEvents = 0;
  private readonly functions: FunctionFrame[] = [];
  private readonly tries: TryFrame[] = [];
  private readonly subgraphStack: string[] = [];
  private readonly callStack: Node[] = [];
  private readonly bindings = new Map<ts.Node, Node>();
  private readonly stepSymbols = new Set<ts.Symbol>();
  private readonly visitedCalls = new Set<ts.Node>();
  private pendingLabels: string[] = [];

  constructor(private readonly options: BuilderOptions) {}

  build(fn: FunctionNode, workflowName: string): Graph {
    const start = this.addNode(
      { type: "start", label: workflowName, span: this.options.span(fn) },
      [],
    );
    this.bindStepParameter(fn);
    this.functions.push({ workflow: true, returns: [], breakables: [] });
    let frontier: Frontier = [{ from: start, kind: "next" }];
    const body = fn.getBody();
    if (Node.isBlock(body)) {
      frontier = this.block(body.getStatements(), frontier);
    } else if (body) {
      frontier = this.expression(body as Expression, frontier);
      frontier = this.terminal("return", "return", body, frontier);
    }
    this.functions.pop();
    if (frontier.length > 0) {
      this.addNode(
        { type: "end", label: "end", span: this.endSpan(fn) },
        frontier,
      );
    }
    this.coverUnvisitedSteps(fn);
    return { nodes: this.nodes, edges: this.edges, subgraphs: this.subgraphs };
  }

  // ---- graph primitives ---------------------------------------------------

  private addNode(node: Omit<GraphNode, "id">, frontier: Frontier): string {
    this.nodeSequence += 1;
    const id = `n${String(this.nodeSequence)}`;
    const subgraph = this.subgraphStack.at(-1);
    this.nodes.push({ id, ...node, ...(subgraph ? { subgraph } : {}) });
    this.connect(frontier, id);
    if (node.type === "step" || node.type === "opaque") {
      this.tries.at(-1)?.sources.push(id);
    }
    return id;
  }

  private connect(frontier: Frontier, to: string, kind?: EdgeKind): void {
    for (const pending of frontier) {
      const label = jumpLabel(pending);
      this.edges.push({
        from: pending.from,
        to,
        kind: kind ?? pending.kind,
        ...(label === undefined ? {} : { label }),
      });
    }
  }

  private endSpan(node: Node): SourceSpan {
    const span = this.options.span(node);
    return {
      ...span,
      line: span.endLine,
      column: Math.max(1, span.endColumn - 1),
    };
  }

  private snapshot(): Snapshot {
    return {
      diagnostics: this.diagnostics.length,
      nodes: this.nodes.length,
      edges: this.edges.length,
      subgraphs: this.subgraphs.length,
      flow: this.flowEvents,
      tries: this.tries.map((t) => [t.sources.length, t.throws.length]),
      frames: this.functions.map((f) => f.returns.length),
      breakables: this.functions.flatMap((f) =>
        f.breakables.map((b): [number, number] => [
          b.breaks.length,
          b.continues.length,
        ]),
      ),
    };
  }

  private restore(snapshot: Snapshot): void {
    this.diagnostics.length = snapshot.diagnostics;
    this.nodes.length = snapshot.nodes;
    this.edges.length = snapshot.edges;
    this.subgraphs.length = snapshot.subgraphs;
    this.nodeSequence = snapshot.nodes;
    this.subgraphSequence = snapshot.subgraphs;
    this.flowEvents = snapshot.flow;
    for (const [i, [sources, throws]] of snapshot.tries.entries()) {
      const frame = this.tries[i];
      if (frame) {
        frame.sources.length = sources;
        frame.throws.length = throws;
      }
    }
    for (const [i, returns] of snapshot.frames.entries()) {
      const frame = this.functions[i];
      if (frame) {
        frame.returns.length = returns;
      }
    }
    const breakables = this.functions.flatMap((f) => f.breakables);
    for (const [i, [breaks, continues]] of snapshot.breakables.entries()) {
      const breakable = breakables[i];
      if (breakable) {
        breakable.breaks.length = breaks;
        breakable.continues.length = continues;
      }
    }
  }

  /** Did anything that changes the graph happen since the snapshot? */
  private changedSince(snapshot: Snapshot, skip = 0): boolean {
    return (
      this.nodes.length > snapshot.nodes + skip ||
      this.flowEvents !== snapshot.flow
    );
  }

  private stepsSince(snapshot: Snapshot): boolean {
    return this.nodes
      .slice(snapshot.nodes)
      .some((n) => n.type === "step" || n.type === "opaque");
  }

  private opaque(node: Node, reason: string, frontier: Frontier): Frontier {
    const id = this.addNode(
      {
        type: "opaque",
        label: oneLine(node.getText()),
        reason,
        span: this.options.span(node),
      },
      frontier,
    );
    return [{ from: id, kind: "next" }];
  }

  private terminal(
    type: "return" | "throw",
    label: string,
    node: Node,
    frontier: Frontier,
  ): Frontier {
    this.addNode({ type, label, span: this.options.span(node) }, frontier);
    return [];
  }

  private get frame(): FunctionFrame {
    const frame = this.functions.at(-1);
    if (!frame) {
      throw new Error("no function frame");
    }
    return frame;
  }

  // ---- statements ---------------------------------------------------------

  private block(statements: Statement[], frontier: Frontier): Frontier {
    let current = frontier;
    for (const statement of statements) {
      if (current.length === 0) {
        break; // unreachable
      }
      current = this.statement(statement, current);
    }
    return current;
  }

  private statement(node: Statement, frontier: Frontier): Frontier {
    if (Node.isBlock(node)) {
      return this.labelled(node, frontier, () =>
        this.block(node.getStatements(), frontier),
      );
    }
    if (Node.isExpressionStatement(node)) {
      return this.expression(node.getExpression(), frontier);
    }
    if (Node.isVariableStatement(node)) {
      let current = frontier;
      for (const declaration of node.getDeclarations()) {
        const initializer = declaration.getInitializer();
        if (initializer) {
          current = this.expression(initializer, current);
        }
      }
      return current;
    }
    if (Node.isIfStatement(node)) {
      return this.ifStatement(node, frontier);
    }
    if (
      Node.isForStatement(node) ||
      Node.isForOfStatement(node) ||
      Node.isForInStatement(node) ||
      Node.isWhileStatement(node) ||
      Node.isDoStatement(node)
    ) {
      return this.loop(node, frontier);
    }
    if (Node.isSwitchStatement(node)) {
      return this.switchStatement(node, frontier);
    }
    if (Node.isTryStatement(node)) {
      return this.tryStatement(node, frontier);
    }
    if (Node.isReturnStatement(node)) {
      const value = node.getExpression();
      const current = value ? this.expression(value, frontier) : frontier;
      if (this.frame.workflow) {
        return this.terminal("return", "return", node, current);
      }
      this.frame.returns.push(...current);
      this.flowEvents += 1;
      return [];
    }
    if (Node.isThrowStatement(node)) {
      const current = this.expression(node.getExpression(), frontier);
      const handler = this.tries.at(-1);
      if (handler) {
        handler.throws.push(
          ...current.map((p) => retag(p, { kind: "error", jump: "throw" })),
        );
        this.flowEvents += 1;
        return [];
      }
      const text = oneLine(node.getExpression().getText());
      return this.terminal("throw", `throw ${text}`, node, current);
    }
    if (Node.isBreakStatement(node) || Node.isContinueStatement(node)) {
      return this.jump(node, frontier);
    }
    if (Node.isLabeledStatement(node)) {
      this.pendingLabels.push(node.getLabel().getText());
      return this.statement(node.getStatement(), frontier);
    }
    if (
      Node.isFunctionDeclaration(node) ||
      Node.isClassDeclaration(node) ||
      Node.isInterfaceDeclaration(node) ||
      Node.isTypeAliasDeclaration(node) ||
      Node.isEnumDeclaration(node) ||
      Node.isEmptyStatement(node) ||
      Node.isImportDeclaration(node) ||
      Node.isExportDeclaration(node)
    ) {
      return frontier;
    }
    return this.containsStepCall(node)
      ? this.opaque(
          node,
          `unsupported statement: ${node.getKindName()}`,
          frontier,
        )
      : frontier;
  }

  /** Run a statement as a target for labelled `break`, if it has labels. */
  private labelled(
    _node: Node,
    frontier: Frontier,
    body: () => Frontier,
  ): Frontier {
    if (this.pendingLabels.length === 0) {
      return body();
    }
    const breakable: Breakable = {
      type: "block",
      labels: this.takeLabels(),
      breaks: [],
      continues: [],
    };
    this.frame.breakables.push(breakable);
    const out = frontier.length > 0 ? body() : frontier;
    this.frame.breakables.pop();
    return [...out, ...breakable.breaks.map((p) => plain(p))];
  }

  private takeLabels(): string[] {
    const labels = this.pendingLabels;
    this.pendingLabels = [];
    return labels;
  }

  private jump(
    node: Node & { getLabel(): Node | undefined },
    frontier: Frontier,
  ): Frontier {
    const label = node.getLabel()?.getText();
    const isBreak = Node.isBreakStatement(node);
    const target = this.frame.breakables.findLast((b) =>
      label
        ? b.labels.includes(label)
        : isBreak
          ? b.type !== "block"
          : b.type === "loop",
    );
    if (!target) {
      return this.opaque(node, "jump target not found", frontier);
    }
    const word = isBreak ? "break" : "continue";
    const text = label ? `${word} ${label}` : word;
    (isBreak ? target.breaks : target.continues).push(
      ...frontier.map((p) => retag(p, { jump: text })),
    );
    this.flowEvents += 1;
    return [];
  }

  private ifStatement(node: Statement & Node, frontier: Frontier): Frontier {
    if (!Node.isIfStatement(node)) {
      return frontier;
    }
    const condition = node.getExpression();
    const afterCondition = this.expression(condition, frontier);
    const snapshot = this.snapshot();
    const text = oneLine(condition.getText());
    const branch = this.addNode(
      { type: "branch", label: "if", span: this.options.span(condition) },
      afterCondition,
    );
    const whenTrue = this.statement(node.getThenStatement(), [
      { from: branch, kind: "branch", label: text },
    ]);
    const elseStatement = node.getElseStatement();
    const falsePending: Frontier = [
      { from: branch, kind: "branch", label: negate(text, condition) },
    ];
    const whenFalse = elseStatement
      ? this.statement(elseStatement, falsePending)
      : falsePending;
    if (!this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return afterCondition;
    }
    return [...whenTrue, ...whenFalse];
  }

  private loop(node: Statement, frontier: Frontier): Frontier {
    let current = frontier;
    let header: string;
    let condition: string | undefined;
    let exitLabel: string | undefined;
    let body: Statement;
    const isDo = Node.isDoStatement(node);
    if (Node.isForStatement(node)) {
      const initializer = node.getInitializer();
      if (initializer) {
        if (Node.isVariableDeclarationList(initializer)) {
          for (const declaration of initializer.getDeclarations()) {
            const value = declaration.getInitializer();
            if (value) {
              current = this.expression(value, current);
            }
          }
        } else {
          current = this.expression(initializer as Expression, current);
        }
      }
      const test = node.getCondition();
      condition = test ? oneLine(test.getText()) : undefined;
      header = oneLine(
        `for (${initializer?.getText() ?? ""}; ${condition ?? ""}; ${node.getIncrementor()?.getText() ?? ""})`,
      );
      exitLabel = test && condition ? negate(condition, test) : undefined;
      body = node.getStatement();
    } else if (Node.isForOfStatement(node) || Node.isForInStatement(node)) {
      current = this.expression(node.getExpression(), current);
      const word = Node.isForOfStatement(node) ? "of" : "in";
      const awaitText =
        Node.isForOfStatement(node) && node.isAwaited() ? "await " : "";
      condition = oneLine(
        `${node.getInitializer().getText()} ${word} ${node.getExpression().getText()}`,
      );
      header = `for ${awaitText}(${condition})`;
      exitLabel = "done";
      body = node.getStatement();
    } else if (Node.isWhileStatement(node) || Node.isDoStatement(node)) {
      const test = node.getExpression();
      if (!isDo) {
        current = this.expression(test, current);
      }
      condition = oneLine(test.getText());
      header = isDo ? `do … while (${condition})` : `while (${condition})`;
      exitLabel = condition === "true" ? undefined : negate(condition, test);
      body = node.getStatement();
    } else {
      return frontier;
    }
    if (current.length === 0) {
      return current;
    }
    const snapshot = this.snapshot();
    const head = this.addNode(
      { type: "loop", label: header, span: this.options.span(node) },
      current,
    );
    const breakable: Breakable = {
      type: "loop",
      head,
      labels: this.takeLabels(),
      breaks: [],
      continues: [],
    };
    this.frame.breakables.push(breakable);
    let bodyOut = this.statement(body, [{ from: head, kind: "loop" }]);
    if (isDo && Node.isDoStatement(node)) {
      bodyOut = this.expression(node.getExpression(), [
        ...bodyOut,
        ...breakable.continues,
      ]);
      breakable.continues = [];
    }
    this.frame.breakables.pop();
    if (!this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return current;
    }
    const backs = [...bodyOut, ...breakable.continues];
    for (const pending of backs) {
      const label = jumpLabel(pending, condition);
      this.edges.push({
        from: pending.from,
        to: head,
        kind: "back",
        ...(label === undefined ? {} : { label }),
      });
    }
    const exits: Frontier = isDo
      ? bodyOut.map((p) => edgeFrom(p.from, "exit", exitLabel))
      : exitLabel === undefined
        ? []
        : [{ from: head, kind: "exit", label: exitLabel }];
    return [...exits, ...breakable.breaks.map((p) => exitOf(p))];
  }

  private switchStatement(node: Statement, frontier: Frontier): Frontier {
    if (!Node.isSwitchStatement(node)) {
      return frontier;
    }
    const discriminant = node.getExpression();
    const current = this.expression(discriminant, frontier);
    const snapshot = this.snapshot();
    const text = oneLine(discriminant.getText());
    const branch = this.addNode(
      {
        type: "branch",
        label: `switch (${text})`,
        span: this.options.span(discriminant),
      },
      current,
    );
    const breakable: Breakable = {
      type: "switch",
      labels: this.takeLabels(),
      breaks: [],
      continues: [],
    };
    this.frame.breakables.push(breakable);
    let fallthrough: Frontier = [];
    let hasDefault = false;
    for (const clause of node.getClauses()) {
      let label: string;
      if (Node.isCaseClause(clause)) {
        label = `${text} === ${oneLine(clause.getExpression().getText())}`;
      } else {
        hasDefault = true;
        label = "default";
      }
      fallthrough = this.block(clause.getStatements(), [
        ...fallthrough,
        { from: branch, kind: "branch", label },
      ]);
    }
    this.frame.breakables.pop();
    if (!this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return current;
    }
    const out = [...fallthrough, ...breakable.breaks.map((p) => plain(p))];
    if (!hasDefault) {
      out.push({ from: branch, kind: "branch", label: "default" });
    }
    return out;
  }

  private tryStatement(node: Statement, frontier: Frontier): Frontier {
    if (!Node.isTryStatement(node)) {
      return frontier;
    }
    const snapshot = this.snapshot();
    const handler: TryFrame = { sources: [], throws: [] };
    this.tries.push(handler);
    const tryOut = this.block(node.getTryBlock().getStatements(), frontier);
    this.tries.pop();
    let out = tryOut;
    let uncaught: Frontier = [
      ...handler.sources.map((id) => ({ from: id, kind: "error" as const })),
      ...handler.throws,
    ];
    const clause = node.getCatchClause();
    if (clause) {
      const beforeCatch = this.snapshot();
      const entry = uncaught.length
        ? uncaught
        : frontier.map((p) => ({ from: p.from, kind: "error" as const }));
      const variable = clause.getVariableDeclaration();
      const catchNode = this.addNode(
        {
          type: "catch",
          label: variable ? `catch (${variable.getText()})` : "catch",
          span: this.options.span(clause),
        },
        entry,
      );
      const catchOut = this.block(clause.getBlock().getStatements(), [
        { from: catchNode, kind: "next" },
      ]);
      if (uncaught.length === 0 && !this.changedSince(beforeCatch, 1)) {
        this.restore(beforeCatch);
      } else {
        out = [...tryOut, ...catchOut];
      }
      uncaught = [];
    }
    const finallyBlock = node.getFinallyBlock();
    if (finallyBlock && !clause && handler.throws.length === 0) {
      // `try { … } finally { … }`: a failing step skips straight to the
      // cleanup and keeps propagating, so draw the cleanup once, after the
      // body, and let an enclosing `try` see the body's steps as its own.
      this.tries.at(-1)?.sources.push(...handler.sources);
      if (out.length > 0) {
        const beforeFinally = this.snapshot();
        const finallyNode = this.addNode(
          {
            type: "finally",
            label: "finally",
            span: this.options.span(finallyBlock),
          },
          out,
        );
        const finallyOut = this.block(finallyBlock.getStatements(), [
          { from: finallyNode, kind: "next" },
        ]);
        if (this.changedSince(beforeFinally, 1)) {
          out = finallyOut;
        } else {
          this.restore(beforeFinally);
        }
      }
    } else if (finallyBlock) {
      // only explicit `throw`s reach the handler: step failures propagate
      if (!clause) {
        this.tries.at(-1)?.sources.push(...handler.sources);
        uncaught = handler.throws;
      }
      if (uncaught.length > 0) {
        const finallyNode = this.addNode(
          {
            type: "finally",
            label: "finally",
            span: this.options.span(finallyBlock),
          },
          [...out, ...uncaught],
        );
        out = this.block(finallyBlock.getStatements(), [
          { from: finallyNode, kind: "next" },
        ]);
        const rethrow = out.map((p) => ({
          from: p.from,
          kind: "error" as const,
          label: "rethrow",
        }));
        const outer = this.tries.at(-1);
        if (outer) {
          outer.throws.push(...rethrow);
        } else if (rethrow.length > 0) {
          this.terminal("throw", "rethrow", finallyBlock, rethrow);
        }
      } else {
        out = this.block(finallyBlock.getStatements(), out);
      }
    }
    if (!this.changedSince(snapshot)) {
      this.restore(snapshot);
      return frontier;
    }
    return out;
  }

  // ---- expressions --------------------------------------------------------

  private expression(node: Node, frontier: Frontier): Frontier {
    if (frontier.length === 0) {
      return frontier;
    }
    if (Node.isCallExpression(node)) {
      return this.call(node, frontier);
    }
    if (
      Node.isAwaitExpression(node) ||
      Node.isParenthesizedExpression(node) ||
      Node.isAsExpression(node) ||
      Node.isNonNullExpression(node) ||
      Node.isSatisfiesExpression(node) ||
      Node.isTypeAssertion(node) ||
      Node.isVoidExpression(node) ||
      Node.isTypeOfExpression(node) ||
      Node.isDeleteExpression(node) ||
      Node.isSpreadElement(node) ||
      Node.isPropertyAccessExpression(node)
    ) {
      return this.expression(node.getExpression(), frontier);
    }
    if (
      Node.isPrefixUnaryExpression(node) ||
      Node.isPostfixUnaryExpression(node)
    ) {
      return this.expression(node.getOperand(), frontier);
    }
    if (Node.isBinaryExpression(node)) {
      const operator = node.getOperatorToken().getKind();
      if (
        operator === SyntaxKind.AmpersandAmpersandToken ||
        operator === SyntaxKind.BarBarToken ||
        operator === SyntaxKind.QuestionQuestionToken ||
        operator === SyntaxKind.AmpersandAmpersandEqualsToken ||
        operator === SyntaxKind.BarBarEqualsToken ||
        operator === SyntaxKind.QuestionQuestionEqualsToken
      ) {
        return this.shortCircuit(node, frontier);
      }
      const left = this.expression(node.getLeft(), frontier);
      return this.expression(node.getRight(), left);
    }
    if (Node.isConditionalExpression(node)) {
      return this.ternary(node, frontier);
    }
    if (Node.isObjectLiteralExpression(node)) {
      let current = frontier;
      for (const property of node.getProperties()) {
        if (Node.isPropertyAssignment(property)) {
          const initializer = property.getInitializer();
          if (initializer) {
            current = this.expression(initializer, current);
          }
        } else if (Node.isSpreadAssignment(property)) {
          current = this.expression(property.getExpression(), current);
        }
      }
      return current;
    }
    if (Node.isArrayLiteralExpression(node)) {
      let current = frontier;
      for (const element of node.getElements()) {
        current = this.expression(element, current);
      }
      return current;
    }
    if (Node.isTemplateExpression(node)) {
      let current = frontier;
      for (const span of node.getTemplateSpans()) {
        current = this.expression(span.getExpression(), current);
      }
      return current;
    }
    if (Node.isTaggedTemplateExpression(node)) {
      const current = this.expression(node.getTag(), frontier);
      return this.expression(node.getTemplate(), current);
    }
    if (Node.isElementAccessExpression(node)) {
      const current = this.expression(node.getExpression(), frontier);
      return this.expression(node.getArgumentExpressionOrThrow(), current);
    }
    if (Node.isNewExpression(node)) {
      return this.construct(node, frontier);
    }
    return frontier;
  }

  private shortCircuit(node: Node, frontier: Frontier): Frontier {
    if (!Node.isBinaryExpression(node)) {
      return frontier;
    }
    const left = node.getLeft();
    const afterLeft = this.expression(left, frontier);
    const snapshot = this.snapshot();
    const operator = node.getOperatorToken().getText().replace("=", "");
    const condition = oneLine(left.getText());
    const [runs, skips] =
      operator === "&&"
        ? [condition, negate(condition, left)]
        : operator === "||"
          ? [negate(condition, left), condition]
          : [`${condition} == null`, `${condition} != null`];
    const branch = this.addNode(
      { type: "branch", label: operator, span: this.options.span(node) },
      afterLeft,
    );
    const right = this.expression(node.getRight(), [
      { from: branch, kind: "branch", label: runs },
    ]);
    if (!this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return afterLeft;
    }
    return [...right, { from: branch, kind: "branch", label: skips }];
  }

  private ternary(node: Node, frontier: Frontier): Frontier {
    if (!Node.isConditionalExpression(node)) {
      return frontier;
    }
    const condition = node.getCondition();
    const afterCondition = this.expression(condition, frontier);
    const snapshot = this.snapshot();
    const text = oneLine(condition.getText());
    const branch = this.addNode(
      { type: "branch", label: "?:", span: this.options.span(node) },
      afterCondition,
    );
    const whenTrue = this.expression(node.getWhenTrue(), [
      { from: branch, kind: "branch", label: text },
    ]);
    const whenFalse = this.expression(node.getWhenFalse(), [
      { from: branch, kind: "branch", label: negate(text, condition) },
    ]);
    if (!this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return afterCondition;
    }
    return [...whenTrue, ...whenFalse];
  }

  // ---- calls --------------------------------------------------------------

  private call(node: CallExpression, frontier: Frontier): Frontier {
    this.visitedCalls.add(node.compilerNode);
    const callee = unwrap(node.getExpression());
    const args = node.getArguments();

    if (
      (Node.isPropertyAccessExpression(callee) ||
        Node.isElementAccessExpression(callee)) &&
      this.isStepApi(callee.getExpression())
    ) {
      return this.stepCall(node, callee, frontier);
    }

    const parallelTag = findParallelTag(callee);
    if (parallelTag) {
      return this.hostParallel(node, callee, parallelTag, frontier);
    }

    const inlineTag = findInlineTag(callee);
    if (inlineTag) {
      return this.hostInline(node, callee, inlineTag, frontier);
    }

    const tag = findStepTag(callee);
    if (tag) {
      let current = this.expression(callee, frontier);
      current = this.plainArguments(args, current);
      const nameArgument =
        tag.nameArgument === undefined ? undefined : args[tag.nameArgument];
      let name: StepName =
        tag.nameArgument === undefined
          ? opaqueName(callee.getText())
          : !nameArgument
            ? opaqueName("<missing>")
            : tag.namePath.length > 0
              ? (nameOfProperty(
                  nameArgument,
                  tag.namePath,
                  this.resolveValue,
                ) ?? opaqueName(nameArgument.getText()))
              : nameOf(nameArgument, this.resolveValue);
      if (tag.recorded !== undefined) {
        name = recordedName(name, tag.recorded);
      }
      const renamedArgument =
        tag.renamedFromArgument === undefined
          ? undefined
          : args[tag.renamedFromArgument];
      const renamedFrom = !renamedArgument
        ? undefined
        : tag.renamedFromPath && tag.renamedFromPath.length > 0
          ? nameOfProperty(
              renamedArgument,
              tag.renamedFromPath,
              this.resolveValue,
            )
          : nameOf(renamedArgument, this.resolveValue);
      current = this.stepNode(node, tag.kind, name, current, {
        callee: oneLine(callee.getText()),
        // An absent option is no rename. Nor is a name known only by its type
        // (`opts: { renamedFrom?: string }` reads as `*`): a wildcard would
        // excuse the removal of every step.
        ...(renamedFrom &&
        renamedFrom.type !== "opaque" &&
        !renamedFrom.patterns.includes("*")
          ? { renamedFrom }
          : {}),
      });
      const callback =
        tag.callbackArgument === undefined
          ? undefined
          : args[tag.callbackArgument];
      const fn = callback ? this.resolveFunction(callback) : undefined;
      // the callback runs inside the step: draw its steps nested, after it
      if (fn) {
        return this.inline(fn, node, current, `${name.text} callback`, []);
      }
      // other callbacks with steps would vanish: keep them visible
      for (const arg of args) {
        const value = unwrap(arg);
        if (isFunctionNode(value) && this.functionHasSteps(value, node)) {
          current = this.opaque(
            arg,
            `callback with steps passed to ${calleeText(node)}; add fn=<argIndex> to its @openworkflow-step tag to follow it`,
            current,
          );
        }
      }
      return current;
    }

    if (Node.isPropertyAccessExpression(callee)) {
      const method = callee.getName();
      const receiver = callee.getExpression();
      if (receiver.getText() === "Promise" && PROMISE_COMBINATORS.has(method)) {
        return this.parallel(node, method, frontier);
      }
      const callback = args[0];
      if (
        FAN_OUT_METHODS.has(method) &&
        callback &&
        isFunctionNode(unwrap(callback))
      ) {
        const afterReceiver = this.expression(receiver, frontier);
        const fanOut = this.fanOut(node, method, afterReceiver);
        if (fanOut) {
          return fanOut;
        }
        return afterReceiver;
      }
    }

    // receiver and arguments are evaluated before the call
    let current = frontier;
    if (
      Node.isPropertyAccessExpression(callee) ||
      Node.isElementAccessExpression(callee)
    ) {
      current = this.expression(callee.getExpression(), current);
    } else if (!Node.isIdentifier(callee)) {
      current = this.expression(callee, current);
    }
    current = this.plainArguments(args, current);

    const target = this.resolveFunction(callee);
    if (target) {
      return this.inline(
        target,
        node,
        current,
        this.helperLabel(target, callee),
      );
    }
    return this.unresolvedArguments(node, args, current);
  }

  /** `new X(…)`: follow the constructor of a class in the project. */
  private construct(node: NewExpression, frontier: Frontier): Frontier {
    const args = node.getArguments();
    const current = this.plainArguments(args, frontier);
    let symbol = node.getExpression().getSymbol();
    if (symbol?.isAlias()) {
      symbol = symbol.getAliasedSymbol() ?? symbol;
    }
    const declaration = symbol
      ?.getDeclarations()
      .find((d) => Node.isClassDeclaration(d) && !isExternal(d));
    if (declaration && Node.isClassDeclaration(declaration)) {
      const constructor = declaration
        .getConstructors()
        .find((c) => c.hasBody());
      return constructor
        ? this.inline(
            constructor,
            node,
            current,
            `new ${declaration.getName() ?? "class"}()`,
          )
        : current;
    }
    return this.unresolvedArguments(node, args, current);
  }

  /** Evaluate the arguments that are values, not callbacks. */
  private plainArguments(args: Node[], frontier: Frontier): Frontier {
    let current = frontier;
    for (const arg of args) {
      if (!isFunctionNode(unwrap(arg))) {
        current = this.expression(arg, current);
      }
    }
    return current;
  }

  /**
   * Arguments to a function the extractor can't follow. Steps that escape
   * into it (the step API itself, or callbacks that run steps) become opaque.
   */
  private unresolvedArguments(
    call: Node,
    args: Node[],
    frontier: Frontier,
  ): Frontier {
    let current = frontier;
    const callee = calleeText(call);
    for (const arg of args) {
      const value = unwrap(arg);
      let what: string | undefined;
      // a host factory hands back tagged step methods, so its steps are seen
      if (this.isStepApi(value)) {
        what = returnsTaggedHost(call) ? undefined : "step API";
      } else if (isTaggedHost(value)) {
        what = returnsTaggedHost(call) ? undefined : "host context";
      } else if (isFunctionNode(value) && this.functionHasSteps(value, call)) {
        what = "callback with steps";
      }
      if (what) {
        const why = whyUnfollowable(call);
        current = this.opaque(
          call,
          `${what} passed to ${callee}, which can't be followed: ${why.reason}`,
          current,
        );
        if (why.declarationFile) {
          this.diagnostics.push({
            level: "warning",
            message: `${callee} resolves only to a declaration in ${this.options.span(why.declarationFile).file}, so its steps can't be followed; map the package to its TypeScript sources with "paths" in a tsconfig and pass it with --tsconfig`,
            span: this.options.span(call),
          });
        }
      }
    }
    return current;
  }

  private stepCall(
    node: CallExpression,
    callee: Node,
    frontier: Frontier,
  ): Frontier {
    if (!Node.isPropertyAccessExpression(callee)) {
      return this.opaque(node, "step method chosen at runtime", frontier);
    }
    const method = callee.getName();
    if (!STEP_METHODS.has(method)) {
      return this.opaque(node, `unknown step method: ${method}`, frontier);
    }
    const args = node.getArguments();
    const current = this.plainArguments(args, frontier);
    const [first, second, third] = args;
    switch (method) {
      case "run":
        return this.stepNode(
          node,
          method,
          first
            ? (nameOfProperty(first, ["name"], this.resolveValue) ??
                opaqueName("<missing>"))
            : opaqueName("<missing>"),
          current,
        );
      case "sleep":
        return this.stepNode(
          node,
          method,
          nameOf(first, this.resolveValue),
          current,
        );
      case "sendSignal":
      case "waitForSignal":
        return this.stepNode(
          node,
          method,
          first
            ? (nameOfProperty(first, ["name"], this.resolveValue) ??
                nameOfProperty(first, ["signal"], this.resolveValue) ??
                opaqueName("<missing>"))
            : opaqueName("<missing>"),
          current,
        );
      default: {
        // runWorkflow(spec, input?, options?)
        const workflow = first
          ? this.options.childWorkflow(first)
          : { name: null };
        const explicit = third
          ? nameOfProperty(third, ["name"], this.resolveValue)
          : undefined;
        const name =
          explicit ??
          (workflow.name === null
            ? opaqueName(`${first?.getText() ?? "<missing>"}.name`)
            : literalName(workflow.name));
        void second;
        return this.stepNode(node, method, name, current, { workflow });
      }
    }
  }

  private stepNode(
    node: Node,
    kind: string,
    name: StepName,
    frontier: Frontier,
    extra: Partial<GraphNode> = {},
  ): Frontier {
    const id = this.addNode(
      {
        type: "step",
        kind,
        label: name.text,
        name,
        ...extra,
        span: this.options.span(node),
      },
      frontier,
    );
    return [{ from: id, kind: "next" }];
  }

  private parallel(
    node: CallExpression,
    method: string,
    frontier: Frontier,
  ): Frontier {
    const arg = node.getArguments()[0];
    if (!arg) {
      return frontier;
    }
    const value = unwrap(arg);
    if (Node.isCallExpression(value) && this.isFanOutCall(value)) {
      const callee = value.getExpression();
      const afterReceiver = Node.isPropertyAccessExpression(callee)
        ? this.expression(callee.getExpression(), frontier)
        : frontier;
      return (
        this.fanOut(value, `Promise.${method}`, afterReceiver) ?? afterReceiver
      );
    }
    if (!Node.isArrayLiteralExpression(value)) {
      return this.expression(arg, frontier);
    }
    const snapshot = this.snapshot();
    const fork = this.addNode(
      {
        type: "fork",
        label: `Promise.${method}`,
        span: this.options.span(node),
      },
      frontier,
    );
    const outs: Frontier = [];
    for (const element of value.getElements()) {
      const before = this.nodes.length;
      const out = this.expression(element, [{ from: fork, kind: "fork" }]);
      if (this.nodes.length > before) {
        outs.push(...out);
      }
    }
    if (outs.length === 0 && !this.changedSince(snapshot, 1)) {
      this.restore(snapshot);
      return frontier;
    }
    const join = this.addNode(
      { type: "join", label: "join", span: this.endSpan(node) },
      outs.map((p) => retag(p, { kind: "join" })),
    );
    return [{ from: join, kind: "next" }];
  }

  /**
   * A host helper tagged `@openworkflow-parallel`: a fork, the callback body
   * once in its own subgraph (it runs once per item), then a join. Without
   * steps in the callback it's plain code.
   */
  /** `@openworkflow-inline`: no node of its own, the callback's steps in place. */
  private hostInline(
    node: CallExpression,
    callee: Node,
    tag: InlineTag,
    frontier: Frontier,
  ): Frontier {
    const args = node.getArguments();
    let current = this.expression(callee, frontier);
    current = this.plainArguments(args, current);
    const callback = args[tag.callbackArgument];
    const fn = callback ? this.resolveFunction(callback) : undefined;
    if (!fn) {
      return this.unresolvedArguments(node, args, current);
    }
    return this.inline(fn, node, current, `${calleeText(node)} callback`, []);
  }

  private hostParallel(
    node: CallExpression,
    callee: Node,
    tag: ParallelTag,
    frontier: Frontier,
  ): Frontier {
    const args = node.getArguments();
    let current = this.expression(callee, frontier);
    current = this.plainArguments(args, current);
    const callback = args[tag.callbackArgument];
    const fn = callback ? this.resolveFunction(callback) : undefined;
    if (!fn) {
      return this.unresolvedArguments(node, args, current);
    }
    const items = args[tag.itemsArgument];
    const itemsText = items ? oneLine(items.getText()) : "items";
    const parameter = fn.getParameters()[0]?.getName() ?? "item";
    const snapshot = this.snapshot();
    const fork = this.addNode(
      {
        type: "fork",
        label: oneLine(callee.getText()),
        span: this.options.span(node),
      },
      current,
    );
    const out = this.inline(
      fn,
      node,
      [
        {
          from: fork,
          kind: "fork",
          label: `each ${parameter} of ${itemsText}`,
        },
      ],
      `each ${parameter}`,
      [],
    );
    if (!this.stepsSince(snapshot)) {
      this.restore(snapshot);
      return current;
    }
    const join = this.addNode(
      { type: "join", label: "join", span: this.endSpan(node) },
      out.map((p) => retag(p, { kind: "join" })),
    );
    return [{ from: join, kind: "next" }];
  }

  private isFanOutCall(node: CallExpression): boolean {
    const callee = node.getExpression();
    const callback = node.getArguments()[0];
    return (
      Node.isPropertyAccessExpression(callee) &&
      FAN_OUT_METHODS.has(callee.getName()) &&
      callback !== undefined &&
      isFunctionNode(unwrap(callback))
    );
  }

  /**
   * `items.map(async (item) => …)` with steps in the callback: a fork, the
   * callback body once (it runs once per item, concurrently), then a join.
   * Returns `undefined` when the callback has no steps.
   */
  private fanOut(
    node: CallExpression,
    label: string,
    frontier: Frontier,
  ): Frontier | undefined {
    const callee = node.getExpression();
    const callback = node.getArguments()[0];
    if (!Node.isPropertyAccessExpression(callee) || !callback) {
      return undefined;
    }
    const fn = unwrap(callback);
    if (!isFunctionNode(fn)) {
      return undefined;
    }
    this.visitedCalls.add(node.compilerNode);
    const snapshot = this.snapshot();
    const receiver = oneLine(callee.getExpression().getText());
    const parameter = fn.getParameters()[0]?.getName() ?? "item";
    const fork = this.addNode(
      {
        type: "fork",
        label: label === callee.getName() ? `${receiver}.${label}` : label,
        span: this.options.span(node),
      },
      frontier,
    );
    const out = this.inline(
      fn,
      node,
      [{ from: fork, kind: "fork", label: `each ${parameter} of ${receiver}` }],
      undefined,
      [],
    );
    if (!this.stepsSince(snapshot)) {
      this.restore(snapshot);
      return undefined;
    }
    const join = this.addNode(
      { type: "join", label: "join", span: this.endSpan(node) },
      out.map((p) => retag(p, { kind: "join" })),
    );
    return [{ from: join, kind: "next" }];
  }

  // ---- function following -------------------------------------------------

  /**
   * Inline a called function. Helpers get a subgraph (`label`); callbacks
   * don't. Rolls back to `frontier` if the function runs no steps.
   */
  private inline(
    fn: FunctionNode,
    call: CallExpression | NewExpression,
    frontier: Frontier,
    label: string | undefined,
    /** The values of `fn`'s parameters; defaults to the call's arguments. */
    args: readonly Node[] = call.getArguments(),
  ): Frontier {
    if (this.callStack.includes(fn)) {
      return this.opaque(call, "recursive call", frontier);
    }
    if (this.callStack.length >= MAX_CALL_DEPTH) {
      return this.opaque(call, "call depth limit reached", frontier);
    }
    const snapshot = this.snapshot();
    if (label) {
      this.subgraphSequence += 1;
      const id = `s${String(this.subgraphSequence)}`;
      const parent = this.subgraphStack.at(-1);
      this.subgraphs.push({
        id,
        kind: "call",
        label,
        ...(parent ? { parent } : {}),
        span: this.options.span(call),
        definition: this.options.span(fn),
      });
      this.subgraphStack.push(id);
    }
    const bound: ts.Node[] = [];
    for (const [i, parameter] of fn.getParameters().entries()) {
      // a missing argument takes the parameter's default, if it has one
      const arg = args[i] ?? parameter.getInitializer();
      if (!arg) {
        continue;
      }
      this.bindings.set(parameter.compilerNode, arg);
      bound.push(parameter.compilerNode);
      if (this.isStepApi(unwrap(arg))) {
        this.bindStepSymbol(parameter.getNameNode());
      }
    }
    this.callStack.push(fn);
    this.functions.push({ workflow: false, returns: [], breakables: [] });
    const savedLabels = this.takeLabels();
    let out: Frontier;
    const body = fn.getBody();
    if (Node.isBlock(body)) {
      out = this.block(body.getStatements(), frontier);
    } else if (body) {
      out = this.expression(body, frontier);
    } else {
      out = frontier;
    }
    this.pendingLabels = savedLabels;
    const frame = this.functions.pop();
    this.callStack.pop();
    for (const node of bound) {
      this.bindings.delete(node);
    }
    if (label) {
      this.subgraphStack.pop();
    }
    if (!this.stepsSince(snapshot)) {
      this.restore(snapshot);
      return frontier;
    }
    return [...out, ...(frame?.returns ?? [])];
  }

  /** Would inlining this function produce any steps? Leaves no trace. */
  private functionHasSteps(fn: FunctionNode, call: Node): boolean {
    if (!Node.isCallExpression(call) && !Node.isNewExpression(call)) {
      return false;
    }
    const snapshot = this.snapshot();
    this.functions.push({ workflow: false, returns: [], breakables: [] });
    this.callStack.push(fn);
    const body = fn.getBody();
    const entry: Frontier = [{ from: "probe", kind: "next" }];
    if (Node.isBlock(body)) {
      this.block(body.getStatements(), entry);
    } else if (body) {
      this.expression(body, entry);
    }
    this.callStack.pop();
    this.functions.pop();
    const found = this.stepsSince(snapshot);
    this.restore(snapshot);
    return found;
  }

  private resolveFunction(
    expression: Node,
    depth = 0,
  ): FunctionNode | undefined {
    const node = unwrap(expression);
    if (isFunctionNode(node)) {
      return node;
    }
    if (depth > 8) {
      return undefined;
    }
    if (!Node.isIdentifier(node) && !Node.isPropertyAccessExpression(node)) {
      return undefined;
    }
    let symbol = node.getSymbol();
    if (symbol?.isAlias()) {
      symbol = symbol.getAliasedSymbol() ?? symbol;
    }
    for (const declaration of symbol?.getDeclarations() ?? []) {
      if (Node.isParameterDeclaration(declaration)) {
        const bound = this.bindings.get(declaration.compilerNode);
        if (bound) {
          return this.resolveFunction(bound, depth + 1);
        }
        continue;
      }
      if (isExternal(declaration)) {
        continue;
      }
      if (
        (Node.isFunctionDeclaration(declaration) ||
          Node.isMethodDeclaration(declaration)) &&
        declaration.hasBody()
      ) {
        return declaration;
      }
      if (
        Node.isVariableDeclaration(declaration) ||
        Node.isPropertyAssignment(declaration) ||
        Node.isPropertyDeclaration(declaration)
      ) {
        const initializer = declaration.getInitializer();
        if (initializer) {
          const value = unwrap(initializer);
          if (isFunctionNode(value)) {
            return value;
          }
          if (Node.isIdentifier(value)) {
            return this.resolveFunction(value, depth + 1);
          }
        }
      }
    }
    return undefined;
  }

  private helperLabel(fn: FunctionNode, callee: Node): string | undefined {
    // callbacks passed in as arguments are inlined without a subgraph
    if (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)) {
      const parent = fn.getParent();
      if (
        !Node.isVariableDeclaration(parent) &&
        !Node.isPropertyAssignment(parent) &&
        !Node.isPropertyDeclaration(parent)
      ) {
        return undefined;
      }
      return `${parent.getName()}()`;
    }
    if (Node.isMethodDeclaration(fn)) {
      const owner = fn.getParent();
      const ownerName =
        Node.isClassDeclaration(owner) || Node.isClassExpression(owner)
          ? owner.getName()
          : undefined;
      return `${ownerName ? `${ownerName}.` : ""}${fn.getName()}()`;
    }
    if (Node.isFunctionDeclaration(fn)) {
      return `${fn.getName() ?? oneLine(callee.getText())}()`;
    }
    return `${oneLine(callee.getText())}()`;
  }

  // ---- values bound at call sites ------------------------------------------

  /**
   * The expression a name inside an inlined helper stands for: a parameter
   * bound to its call-site argument (or default), a destructured or accessed
   * property of one, or a `const` alias. Used to work out step names, so
   * `reviewLoop(ctx, { name: "reviewer" })` names `${opts.name}` steps
   * `reviewer`. Returns `undefined` when nothing is bound.
   */
  private readonly resolveValue = (expression: Node): Node | undefined =>
    this.valueOf(expression, 0);

  private valueOf(expression: Node, depth: number): Node | undefined {
    const node = unwrap(expression);
    if (depth > MAX_CALL_DEPTH) {
      return undefined;
    }
    if (Node.isIdentifier(node)) {
      const parent = node.getParent();
      let symbol =
        Node.isShorthandPropertyAssignment(parent) &&
        parent.getNameNode() === node
          ? parent.getValueSymbol()
          : node.getSymbol();
      if (symbol?.isAlias()) {
        symbol = symbol.getAliasedSymbol() ?? symbol;
      }
      for (const declaration of symbol?.getDeclarations() ?? []) {
        if (Node.isParameterDeclaration(declaration)) {
          return this.bindings.get(declaration.compilerNode);
        }
        if (Node.isBindingElement(declaration)) {
          return this.bindingElementValue(declaration, depth);
        }
        if (Node.isVariableDeclaration(declaration) && isConst(declaration)) {
          return declaration.getInitializer();
        }
      }
      return undefined;
    }
    if (Node.isPropertyAccessExpression(node)) {
      const object = this.objectValue(node.getExpression(), depth + 1);
      return object ? propertyValue(object, node.getName()) : undefined;
    }
    return undefined;
  }

  /** The object literal an expression evaluates to, through bindings. */
  private objectValue(expression: Node, depth: number): Node | undefined {
    let node: Node | undefined = unwrap(expression);
    for (let i = depth; node && i <= MAX_CALL_DEPTH; i++) {
      if (Node.isObjectLiteralExpression(node)) {
        return node;
      }
      const next = this.valueOf(node, i);
      node = next ? unwrap(next) : undefined;
    }
    return undefined;
  }

  /** `{ a: { b } }` in a parameter or `const`: the value bound to `b`. */
  private bindingElementValue(element: Node, depth: number): Node | undefined {
    const path: { key: string; fallback: Node | undefined }[] = [];
    let current: Node = element;
    while (Node.isBindingElement(current)) {
      const pattern = current.getParent();
      if (!Node.isObjectBindingPattern(pattern)) {
        return undefined;
      }
      path.unshift({
        key: current.getPropertyNameNode()?.getText() ?? current.getName(),
        fallback: current.getInitializer(),
      });
      current = pattern.getParent();
    }
    let value: Node | undefined;
    if (Node.isParameterDeclaration(current)) {
      value = this.bindings.get(current.compilerNode);
    } else if (Node.isVariableDeclaration(current) && isConst(current)) {
      value = current.getInitializer();
    }
    for (const { key, fallback } of path) {
      const object = value ? this.objectValue(value, depth + 1) : undefined;
      value = (object ? propertyValue(object, key) : undefined) ?? fallback;
      if (!value) {
        return undefined;
      }
    }
    return value;
  }

  // ---- the step API -------------------------------------------------------

  private bindStepParameter(fn: FunctionNode): void {
    const parameter = fn.getParameters()[0];
    const name = parameter?.getNameNode();
    if (Node.isObjectBindingPattern(name)) {
      for (const element of name.getElements()) {
        const key =
          element.getPropertyNameNode()?.getText() ?? element.getName();
        if (key === "step") {
          this.bindStepSymbol(element.getNameNode());
        }
      }
    }
  }

  private bindStepSymbol(name: Node): void {
    const symbol = name.getSymbol();
    if (symbol) {
      this.stepSymbols.add(symbol.compilerSymbol);
    }
  }

  /** Is this expression OpenWorkflow's `StepApi` (or bound to it)? */
  isStepApi(expression: Node): boolean {
    const symbol = expression.getSymbol();
    if (symbol && this.stepSymbols.has(symbol.compilerSymbol)) {
      return true;
    }
    if (
      !Node.isIdentifier(expression) &&
      !Node.isPropertyAccessExpression(expression) &&
      !Node.isThisExpression(expression)
    ) {
      return false;
    }
    const type = expression.getType();
    return (
      type.getSymbol()?.getName() === "StepApi" ||
      type.getAliasSymbol()?.getName() === "StepApi"
    );
  }

  private isStepCall(call: CallExpression): boolean {
    const callee = unwrap(call.getExpression());
    if (
      (Node.isPropertyAccessExpression(callee) ||
        Node.isElementAccessExpression(callee)) &&
      this.isStepApi(callee.getExpression())
    ) {
      return true;
    }
    return findStepTag(callee) !== undefined;
  }

  private containsStepCall(node: Node): boolean {
    return node
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .some((call) => this.isStepCall(call));
  }

  /**
   * The safety net: every step call written inside the workflow function
   * that the walk never reached becomes an unconnected opaque node.
   */
  private coverUnvisitedSteps(fn: FunctionNode): void {
    for (const call of fn.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (!this.visitedCalls.has(call.compilerNode) && this.isStepCall(call)) {
        this.visitedCalls.add(call.compilerNode);
        this.opaque(call, "step call not reached by the flow analysis", []);
      }
    }
  }
}

/**
 * Apply a tag's `recorded` template to a step name: `{name}` stands for each
 * of the name's patterns, or for `*` when the name is opaque.
 */
function recordedName(name: StepName, template: string): StepName {
  if (!template.includes("{name}")) {
    return patternName([template]);
  }
  const patterns =
    name.type === "opaque"
      ? [template.replaceAll("{name}", "*")]
      : name.patterns.map((p) => template.replaceAll("{name}", p));
  return patterns.every((p) => /^\**$/.test(p)) ? name : patternName(patterns);
}

function isConst(declaration: Node): boolean {
  const list = declaration.getParent();
  return (
    Node.isVariableDeclarationList(list) &&
    list.getDeclarationKind() === VariableDeclarationKind.Const
  );
}

/** The value of a property in an object literal, or `undefined`. */
function propertyValue(object: Node, key: string): Node | undefined {
  if (!Node.isObjectLiteralExpression(object)) {
    return undefined;
  }
  const property = object.getProperty(key);
  if (Node.isPropertyAssignment(property)) {
    return property.getInitializer();
  }
  if (Node.isShorthandPropertyAssignment(property)) {
    return property.getNameNode();
  }
  return undefined;
}

/** The `name` and `version` of a workflow spec object, if literal. */
export function specProperties(spec: Node): {
  name: string | undefined;
  version: string | undefined;
} {
  return {
    name: literalProperty(spec, "name"),
    version: literalProperty(spec, "version"),
  };
}
