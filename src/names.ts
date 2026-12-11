import type { StepName } from "./schema.js";
import { type Expression, Node, type Type } from "ts-morph";

/** Collapse whitespace so multi-line source reads as one label. */
export function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

/** Strip wrappers that don't change a value: parentheses, `as`, `!`, `satisfies`. */
export function unwrap(node: Node): Node {
  let current = node;
  for (;;) {
    if (
      Node.isParenthesizedExpression(current) ||
      Node.isAsExpression(current) ||
      Node.isNonNullExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isTypeAssertion(current)
    ) {
      current = current.getExpression();
    } else {
      return current;
    }
  }
}

/**
 * Maps an expression to the value it stands for, when the caller knows more
 * than the type checker: a parameter bound to a call-site argument, a
 * property of such an argument, or a `const` alias. Returns `undefined` when
 * it knows nothing.
 */
export type ValueResolver = (node: Node) => Node | undefined;

const MAX_RESOLVE_DEPTH = 16;

export function literalName(value: string): StepName {
  return { type: "literal", text: value, patterns: [value] };
}

export function opaqueName(source: string): StepName {
  return { type: "opaque", text: oneLine(source), patterns: [] };
}

export function patternName(patterns: string[]): StepName {
  const unique = [...new Set(patterns.map((p) => p.replaceAll(/\*+/g, "*")))];
  if (unique.length === 1 && !unique[0]?.includes("*")) {
    return literalName(unique[0] ?? "");
  }
  return { type: "pattern", text: unique.join(" | "), patterns: unique };
}

/** The string literal values of a type: one for `"a"`, several for `"a" | "b"`. */
function literalValues(type: Type): string[] | undefined {
  if (type.isStringLiteral()) {
    return [String(type.getLiteralValue())];
  }
  if (type.isUnion()) {
    const values: string[] = [];
    for (const member of type.getUnionTypes()) {
      if (!member.isStringLiteral()) {
        return undefined;
      }
      values.push(String(member.getLiteralValue()));
    }
    return values;
  }
  return undefined;
}

/**
 * The patterns a string expression can produce, or `undefined` when nothing
 * about it is known. Unknown parts of a template or concatenation become `*`.
 */
function patternsOf(
  expression: Node,
  resolve?: ValueResolver,
  depth = 0,
): string[] | undefined {
  const node = unwrap(expression);
  const recurse = (child: Node) => patternsOf(child, resolve, depth);
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    return [node.getLiteralValue()];
  }
  if (Node.isTemplateExpression(node)) {
    let results = [node.getHead().getLiteralText()];
    for (const span of node.getTemplateSpans()) {
      const parts = recurse(span.getExpression()) ?? ["*"];
      const tail = span.getLiteral().getLiteralText();
      results = results.flatMap((prefix) =>
        parts.map((part) => prefix + part + tail),
      );
    }
    return results;
  }
  if (
    Node.isBinaryExpression(node) &&
    node.getOperatorToken().getText() === "+"
  ) {
    const left = recurse(node.getLeft()) ?? ["*"];
    const right = recurse(node.getRight()) ?? ["*"];
    return left.flatMap((l) => right.map((r) => l + r));
  }
  if (Node.isConditionalExpression(node)) {
    const whenTrue = recurse(node.getWhenTrue());
    const whenFalse = recurse(node.getWhenFalse());
    return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : undefined;
  }
  if (resolve && depth < MAX_RESOLVE_DEPTH) {
    const bound = resolve(node);
    if (bound && bound !== node) {
      return patternsOf(bound, resolve, depth + 1);
    }
  }
  return literalValues(node.getType());
}

/** The step name produced by a string expression. */
export function nameOf(
  expression: Node | undefined,
  resolve?: ValueResolver,
): StepName {
  if (!expression) {
    return opaqueName("<missing>");
  }
  const patterns = patternsOf(expression, resolve);
  // a pattern with no literal text matches every name, so it says nothing
  if (!patterns || patterns.every((p) => /^\**$/.test(p))) {
    return opaqueName(expression.getText());
  }
  return patternName(patterns);
}

/**
 * The step name in a property of an object argument, e.g. `{ name: "x" }`.
 * `path` is the property chain (`["name"]`). Returns `undefined` when the
 * property is absent.
 */
export function nameOfProperty(
  argument: Node,
  path: readonly string[],
  resolve?: ValueResolver,
): StepName | undefined {
  let node = unwrap(argument);
  for (const [i, key] of path.entries()) {
    for (let depth = 0; depth < MAX_RESOLVE_DEPTH; depth++) {
      if (!resolve || Node.isObjectLiteralExpression(node)) {
        break;
      }
      const bound = resolve(node);
      if (!bound || bound === node) {
        break;
      }
      node = unwrap(bound);
    }
    if (!Node.isObjectLiteralExpression(node)) {
      return nameOfPropertyByType(node, path.slice(i));
    }
    const property = node.getProperty(key);
    if (!property) {
      return undefined;
    }
    if (Node.isPropertyAssignment(property)) {
      const initializer = property.getInitializer();
      if (!initializer) {
        return undefined;
      }
      node = unwrap(initializer);
    } else if (Node.isShorthandPropertyAssignment(property)) {
      node = property.getNameNode();
    } else {
      return opaqueName(property.getText());
    }
  }
  return nameOf(node, resolve);
}

function nameOfPropertyByType(
  node: Node,
  path: readonly string[],
): StepName | undefined {
  let type = node.getType();
  for (const key of path) {
    const property = type.getProperty(key);
    if (!property) {
      return opaqueName(`${node.getText()}.${path.join(".")}`);
    }
    type = property.getTypeAtLocation(node);
  }
  const values = literalValues(type);
  return values
    ? patternName(values)
    : opaqueName(`${node.getText()}.${path.join(".")}`);
}

/** The value of a string-valued property in an object literal, if literal. */
export function literalProperty(
  object: Expression | Node,
  key: string,
): string | undefined {
  const name = nameOfProperty(object, [key]);
  return name?.type === "literal" ? name.text : undefined;
}
