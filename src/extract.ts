import { GraphBuilder, isFunctionNode, specProperties } from "./builder.js";
import type { FunctionNode } from "./builder.js";
import { unwrap } from "./names.js";
import {
  type ChildWorkflowRef,
  type Diagnostic,
  type GraphDocument,
  SCHEMA_VERSION,
  type SourceSpan,
  type WorkflowGraph,
  type WorkflowStats,
} from "./schema.js";
import { findWorkflowTag } from "./tags.js";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type CallExpression,
  Node,
  Project,
  type SourceFile,
  SyntaxKind,
  ts,
} from "ts-morph";

export interface ExtractOptions {
  /** Source files to search for workflow definitions. */
  files: readonly string[];
  /** A tsconfig for compiler options and module resolution. */
  tsconfig?: string;
  /** Paths in the output are relative to this. Defaults to `process.cwd()`. */
  root?: string;
  /** Reuse an existing ts-morph project instead of creating one. */
  project?: Project;
}

const DEFINE_WORKFLOW = "defineWorkflow";
const DEFINE_SPEC = new Set(["defineWorkflowSpec", "declareWorkflow"]);

function calleeName(call: CallExpression): string | undefined {
  const callee = unwrap(call.getExpression());
  if (Node.isIdentifier(callee)) {
    return callee.getText();
  }
  if (Node.isPropertyAccessExpression(callee)) {
    return callee.getName();
  }
  return undefined;
}

function createProject(options: ExtractOptions): Project {
  if (options.project) {
    return options.project;
  }
  if (options.tsconfig) {
    return new Project({
      tsConfigFilePath: options.tsconfig,
      skipAddingFilesFromTsConfig: true,
    });
  }
  return new Project({
    compilerOptions: {
      allowJs: true,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      skipLibCheck: true,
    },
  });
}

/**
 * Extract the flow graph of every workflow defined in the given files.
 * Helpers the workflows call are followed into other files through the type
 * checker. Problems are reported in `diagnostics`; extraction never throws
 * for bad input.
 */
export function extract(options: ExtractOptions): GraphDocument {
  const root = path.resolve(options.root ?? process.cwd());
  const project = createProject(options);
  const diagnostics: Diagnostic[] = [];

  const relative = (file: string): string =>
    path.relative(root, file).split(path.sep).join("/");

  const span = (node: Node): SourceSpan => {
    const file = node.getSourceFile();
    const start = file.getLineAndColumnAtPos(node.getStart());
    const end = file.getLineAndColumnAtPos(node.getEnd());
    return {
      file: relative(file.getFilePath()),
      line: start.line,
      column: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  };

  const sourceFiles: SourceFile[] = [];
  for (const file of options.files) {
    const absolute = path.resolve(file);
    if (!existsSync(absolute)) {
      diagnostics.push({ level: "error", message: `file not found: ${file}` });
      continue;
    }
    const sourceFile =
      project.getSourceFile(absolute) ?? project.addSourceFileAtPath(absolute);
    sourceFiles.push(sourceFile);
  }

  const program = project.getProgram().compilerObject;
  for (const sourceFile of sourceFiles) {
    for (const d of program.getSyntacticDiagnostics(sourceFile.compilerNode)) {
      const start = sourceFile.getLineAndColumnAtPos(d.start ?? 0);
      const length = d.length ?? 0;
      const end = sourceFile.getLineAndColumnAtPos((d.start ?? 0) + length);
      diagnostics.push({
        level: "error",
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        span: {
          file: relative(sourceFile.getFilePath()),
          line: start.line,
          column: start.column,
          endLine: end.line,
          endColumn: end.column,
        },
      });
    }
  }

  const childWorkflow = (spec: Node): ChildWorkflowRef => {
    const definition = resolveSpec(spec);
    if (!definition) {
      return { name: null };
    }
    const { name } = specProperties(definition.spec);
    return {
      name: name ?? null,
      span: span(definition.at),
    };
  };

  const workflows: WorkflowGraph[] = [];
  const reported = new Set<string>();
  for (const sourceFile of sourceFiles) {
    for (const call of sourceFile.getDescendantsOfKind(
      SyntaxKind.CallExpression,
    )) {
      const args = call.getArguments();
      let specArg: Node | undefined;
      let fnArg: Node | undefined;
      if (calleeName(call) === DEFINE_WORKFLOW && args.length >= 2) {
        [specArg, fnArg] = args;
      } else {
        const tag = findWorkflowTag(unwrap(call.getExpression()));
        if (!tag) {
          continue;
        }
        specArg = argumentAtPath(call, tag.spec);
        fnArg = argumentAtPath(call, tag.fn);
      }
      if (!specArg || !fnArg) {
        continue;
      }
      const spec = resolveSpec(specArg)?.spec ?? specArg;
      const { name, version } = specProperties(spec);
      const fn = resolveFunctionValue(fnArg);
      if (!fn) {
        diagnostics.push({
          level: "error",
          message: `workflow ${name ?? "<unnamed>"}: can't find the workflow function`,
          span: span(fnArg),
        });
        continue;
      }
      if (name === undefined) {
        diagnostics.push({
          level: "warning",
          message: "workflow name isn't a string literal",
          span: span(specArg),
        });
      }
      const builder = new GraphBuilder({ span, childWorkflow });
      const graph = builder.build(fn, name ?? "workflow");
      for (const diagnostic of builder.diagnostics) {
        const key = JSON.stringify(diagnostic);
        if (!reported.has(key)) {
          reported.add(key);
          diagnostics.push(diagnostic);
        }
      }
      const steps = graph.nodes.filter((n) => n.type === "step");
      const stats: WorkflowStats = {
        nodes: graph.nodes.length,
        edges: graph.edges.length,
        steps: steps.length,
        opaque: graph.nodes.filter((n) => n.type === "opaque").length,
        opaqueNames: steps.filter((n) => n.name?.type === "opaque").length,
      };
      workflows.push({
        name: name ?? null,
        ...(version === undefined ? {} : { version }),
        file: relative(sourceFile.getFilePath()),
        span: span(call),
        graph,
        stats,
      });
    }
  }

  if (workflows.length === 0 && sourceFiles.length > 0) {
    diagnostics.push({
      level: "warning",
      message: "no workflow definitions found",
    });
  }

  return { schemaVersion: SCHEMA_VERSION, workflows, diagnostics };
}

/** Total opaque nodes across a document. */
export function opaqueCount(document: GraphDocument): number {
  return document.workflows.reduce((sum, w) => sum + w.stats.opaque, 0);
}

/** Total step nodes with an opaque name across a document. */
export function opaqueNameCount(document: GraphDocument): number {
  return document.workflows.reduce((sum, w) => sum + w.stats.opaqueNames, 0);
}

/**
 * Follow a tag path (`["0", "run"]`) into a call's arguments: an argument
 * index, then properties of object literals.
 */
function argumentAtPath(
  call: CallExpression,
  tagPath: string[],
): Node | undefined {
  const [index, ...keys] = tagPath;
  let node: Node | undefined = call.getArguments()[Number(index)];
  for (const key of keys) {
    const object = node ? unwrap(node) : undefined;
    if (!object || !Node.isObjectLiteralExpression(object)) {
      return undefined;
    }
    const property = object.getProperty(key);
    if (Node.isPropertyAssignment(property)) {
      node = property.getInitializer();
    } else if (Node.isShorthandPropertyAssignment(property)) {
      node = property.getNameNode();
    } else if (Node.isMethodDeclaration(property)) {
      node = property;
    } else {
      return undefined;
    }
  }
  return node;
}

function resolveFunctionValue(node: Node, depth = 0): FunctionNode | undefined {
  const value = unwrap(node);
  if (isFunctionNode(value)) {
    return value;
  }
  if (depth > 8 || !Node.isIdentifier(value)) {
    return undefined;
  }
  let symbol = value.getSymbol();
  if (symbol?.isAlias()) {
    symbol = symbol.getAliasedSymbol() ?? symbol;
  }
  for (const declaration of symbol?.getDeclarations() ?? []) {
    if (Node.isFunctionDeclaration(declaration) && declaration.hasBody()) {
      return declaration;
    }
    if (Node.isVariableDeclaration(declaration)) {
      const initializer = declaration.getInitializer();
      if (initializer) {
        return resolveFunctionValue(initializer, depth + 1);
      }
    }
  }
  return undefined;
}

/**
 * Find the spec object behind an expression: an object literal, a
 * `defineWorkflowSpec({...})` call, or `x.spec` where `x` is a
 * `defineWorkflow(...)` result. `at` is where the workflow is defined.
 */
function resolveSpec(
  node: Node,
  depth = 0,
): { spec: Node; at: Node } | undefined {
  const value = unwrap(node);
  if (depth > 8) {
    return undefined;
  }
  if (Node.isObjectLiteralExpression(value)) {
    return { spec: value, at: value };
  }
  if (Node.isCallExpression(value)) {
    const name = calleeName(value);
    const [first] = value.getArguments();
    if (first && (name === DEFINE_WORKFLOW || DEFINE_SPEC.has(name ?? ""))) {
      const inner = resolveSpec(first, depth + 1);
      return inner ? { spec: inner.spec, at: value } : undefined;
    }
    return undefined;
  }
  if (Node.isPropertyAccessExpression(value) && value.getName() === "spec") {
    return resolveSpec(value.getExpression(), depth + 1);
  }
  if (Node.isIdentifier(value) || Node.isPropertyAccessExpression(value)) {
    let symbol = value.getSymbol();
    if (symbol?.isAlias()) {
      symbol = symbol.getAliasedSymbol() ?? symbol;
    }
    for (const declaration of symbol?.getDeclarations() ?? []) {
      if (
        Node.isVariableDeclaration(declaration) ||
        Node.isPropertyAssignment(declaration)
      ) {
        const initializer = declaration.getInitializer();
        if (initializer) {
          return resolveSpec(initializer, depth + 1);
        }
      }
    }
  }
  return undefined;
}
