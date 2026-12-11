# openworkflow-graph

Static flow graphs for [OpenWorkflow](https://openworkflow.dev) workflows. It
reads your workflow source with the TypeScript compiler, finds each
`defineWorkflow(...)`, and turns the function body into a graph of its durable
steps: the branches, loops, parallel fan-out and error handling between them.
It writes the graph as JSON, Graphviz DOT, or Mermaid.

Nothing runs. The graph comes from the source alone, so you can draw a
workflow in a README, review how a change reshapes it in CI, or show a live run
on top of it by matching the run's recorded step names to the graph's nodes.

> [!NOTE]
> This is a 0.x release. The JSON output is versioned (`schemaVersion: 1`), but
> the set of constructs it understands will grow. See
> [Supported Versions](#supported-versions).

## Install

```bash
npm install --save-dev openworkflow-graph
```

Requires Node.js 22.12 or later.

## Command Line

```bash
npx openworkflow-graph extract src/workflows/*.ts --format mermaid
```

```text
openworkflow-graph extract <files...> [options]

  --format <json|dot|mermaid>  Output format (default: json)
  --out <file>                 Write to a file instead of stdout
  --tsconfig <path>            tsconfig.json for compiler options and module resolution
  --root <dir>                 Make paths in the output relative to this (default: cwd)
  --workflow <name>            Only include this workflow (repeatable)
  --collapse                   Render helper subgraphs as single nodes
  --max-opaque <n>             Fail if more than n opaque nodes are found
  --max-opaque-names <n>       Fail if more than n steps have an opaque name
```

It exits with 1 on extraction errors (a missing file, a syntax error, no
workflows found) or when `--max-opaque` or `--max-opaque-names` is exceeded,
and 2 on bad arguments. It always ends by printing both counts to stderr, e.g.
`3 workflow(s), 0 opaque node(s), 2 opaque name(s)`.
Pass `--tsconfig` when your workflows import through path aliases or a
non-default module setup; without it the extractor uses `NodeNext` resolution
from each file's location.

## Example

```ts
export const fulfilOrder = defineWorkflow(
  { name: "fulfil-order", version: "3" },
  async ({ input, step }) => {
    const paid = await step.runWorkflow(chargeCard.spec, input);
    if (!paid) {
      return "payment-failed";
    }
    await Promise.all(
      input.items.map((item) =>
        step.run({ name: `reserve:${item}` }, () => reserve(item)),
      ),
    );
    try {
      await step.run({ name: "ship" }, () => ship(input.orderId));
    } catch {
      await step.sendSignal({ signal: "shipping-failed" });
      throw new Error("shipping failed");
    }
    if (!input.express) {
      await step.sleep("wait-for-review-window", "3d");
    }
    await step.waitForSignal({ name: "delivered", signal: "delivery" });
    return "delivered";
  },
);
```

`openworkflow-graph extract fulfil-order.ts --format mermaid` gives:

```mermaid
flowchart TD
  n1(["fulfil-order"])
  n2[["charge-card<br/>«runWorkflow»"]]
  n3{"if"}
  n4((("return")))
  n5[/"Promise.all"/]
  n6("reserve:*<br/>«run»")
  n7[/"join"/]
  n8("ship<br/>«run»")
  n9[\"catch"/]
  n10>"shipping-failed<br/>«sendSignal»"]
  n11["throw new Error(#quot;shipping failed#quot;)"]
  n12{"if"}
  n13[/"wait-for-review-window<br/>«sleep»"\]
  n14[\"delivered<br/>«waitForSignal»"\]
  n15((("return")))
  n1 --> n2
  n2 --> n3
  n3 -->|"!paid"| n4
  n3 -->|"paid"| n5
  n5 -->|"each item of input.items"| n6
  n6 --> n7
  n7 --> n8
  n8 -.-> n9
  n9 --> n10
  n10 --> n11
  n8 --> n12
  n12 -->|"!input.express"| n13
  n13 --> n14
  n12 -->|"input.express"| n14
  n14 --> n15
  classDef throw stroke:#c0392b,color:#c0392b
  class n11 throw
  linkStyle 7 stroke:#c0392b
```

## What It Understands

| Source                                                                  | Graph                                                                     |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `step.run`, `runWorkflow`, `sleep`, `sendSignal`, `waitForSignal`       | a `step` node with its kind and step name                                 |
| statements in order                                                     | `next` edges                                                              |
| `if`/`else`, `switch`, `?:`, `&&`, `\|\|`, `??`                         | a `branch` node; each arm's edge is labelled with the condition's source  |
| `for`, `for…of`, `for…in`, `while`, `do…while`, `break`, `continue`     | a `loop` node with a back-edge labelled with the loop condition           |
| `Promise.all` / `allSettled` / `race` / `any` over an array or a `.map` | `fork` and `join` nodes; a `.map` callback is drawn once, per item        |
| `try` / `catch` / `finally`, `throw` inside `try`                       | `error` edges from every step in the `try` to the `catch`                 |
| `return`, `throw`                                                       | terminal `return` and `throw` nodes                                       |
| calls to your own functions, methods and constructors, in any file      | the callee's steps, inlined in a `call` subgraph you can collapse         |
| callbacks passed to those functions                                     | inlined where the function calls them                                     |
| `step.runWorkflow(x.spec)`, `defineWorkflowSpec`, `{ name }`            | the child workflow's name, linked to its graph when it is in the same run |
| host methods tagged `@openworkflow-step` / `@openworkflow-parallel`     | host steps, nested callback steps, and host fan-out as `fork` and `join`  |

A `try … finally` with no `catch` is drawn as cleanup: the `finally` node
follows the `try` body on the normal path, with no error edges and no
`rethrow` node, because a failing step only skips to the cleanup and keeps
propagating. The body's steps still have error edges to an enclosing `catch`,
even across helpers. An explicit `throw` inside such a `try` is still drawn
through the `finally` to a `rethrow`.

Code without steps doesn't appear: an `if` whose arms run no steps, or a helper
that never touches the step API, is left out of the graph.

### Step Names

String literals are used as they are. Template literals and concatenation
become patterns in which `*` stands for the runtime part, so
`` `fix:${n}` `` becomes `fix:*`. Constants and string literal union types are
resolved through the type checker: `` `deploy:${env}` `` with
`env: "staging" | "production"` becomes the two names `deploy:staging` and
`deploy:production`. A name that can't be worked out at all is kept as opaque
source text.

Inside a helper, names see the arguments of the call being inlined. With

```ts
async function reviewLoop(ctx: Ctx, opts: { name: string }) {
  await ctx.agent(`${opts.name}`, "review");
  for (let cycle = 1; cycle <= 3; cycle++) {
    await ctx.agent(`${opts.name}:fix:${cycle}`, "fix");
  }
}

await reviewLoop(ctx, { name: "reviewer" });
```

the steps are `reviewer` and `reviewer:fix:*`. Literal arguments are bound
through parameters, parameter defaults, property access (`opts.name`),
object destructuring (`{ name, phase = "build" }`, nested too), shorthand
properties and `const` aliases, including objects passed by reference. When
the argument isn't a literal, the name falls back to a pattern from its type,
so `reviewLoop(ctx, { name: input.reviewer })` gives `*:fix:*`.

For `runWorkflow` the step name is `options.name`, or else the child's workflow
name. For `sendSignal` and `waitForSignal` it is `name`, or else `signal`.
These are the same defaults OpenWorkflow uses.

### Opaque Nodes

Anything the extractor can't represent becomes an `opaque` node with its
source span and a reason. Nothing is dropped. This includes:

- the step API, or a host context (an object with
  [`@openworkflow-step`](#host-steps-openworkflow-step) methods), passed to a
  function whose body it can't see: a `declare function`, one in
  `node_modules`, or one that resolves only to a `.d.ts`. The reason says
  which.
- a callback that runs steps passed to such a function, including `.then()`
- recursive calls, and call chains more than 32 deep
- a step method chosen at runtime (`step[method](...)`)
- step calls in code the walk never reaches, such as code after a `return` or a
  function that is defined but never called

When a helper resolves only to a `.d.ts`, typically a workspace package
consumed through its built `dist`, the extractor also adds a warning
diagnostic. Point the package at its sources with `paths` in a tsconfig and
pass it with `--tsconfig`, and the helper is followed like any other:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "paths": { "@acme/workflow-lib": ["./packages/workflow-lib/src/index.ts"] }
  }
}
```

Every workflow reports `stats.opaque`. Use `--max-opaque` in CI to stop new
opaque nodes from creeping in:

```bash
npx openworkflow-graph extract src/workflows/*.ts --max-opaque 0 > /dev/null
```

An opaque node is a gap in the flow. A step whose name is opaque is a gap in
matching: the step is drawn, but a run's recorded names can't be mapped onto
it. Each workflow reports those as `stats.opaqueNames`, and
`--max-opaque-names` gates them the same way. When a limit is exceeded, the CLI
lists each offending node with its location:

```bash
npx openworkflow-graph extract src/workflows/*.ts \
  --max-opaque 0 --max-opaque-names 0 > /dev/null
```

## Host Steps: `@openworkflow-step`

Hosts often wrap the step API, and the extractor can't always see through the
wrapper, for example when steps are reached through an interface. Tag the
wrapper's declaration with `@openworkflow-step`, and each call to it becomes a
step node:

```ts
interface AgentContext {
  /** @openworkflow-step kind=agent name=0 */
  agent(phase: string, prompt: string): Promise<string>;

  /** @openworkflow-step kind=approval name=0.gate */
  approval(options: { gate: string; message: string }): Promise<boolean>;

  /** @openworkflow-step kind=bash name=0 */
  bash: (name: string, command: string) => Promise<number>;

  /** @openworkflow-step kind=notify name=0 recorded="notify:{name}" */
  notify(channel: string, text: string): Promise<void>;

  /** @openworkflow-step kind=phase name=0 fn=1 */
  phase<T>(name: string, body: () => Promise<T>): Promise<T>;
}
```

Options are `key=value` pairs. Quote a value with `"` or `'` if it has
spaces. Argument indexes count from 0.

- `kind` is the node's kind. It can be any word, and renderers draw unknown
  kinds as host steps.
- `name` gives the argument that holds the step name: `name=0` for the first
  argument, or `name=0.gate` for the `gate` property of an object argument.
  Without `name`, the step name is opaque.
- `recorded` is the name the host actually records, when it isn't the name
  argument as written. `{name}` stands for the name argument:
  `recorded="notify:{name}"` turns `ctx.notify("ops", …)` into the step
  `notify:ops`. Without `{name}` it is a fixed name (`recorded=checkpoint`).
  The node's name, and so what [`matchSteps`](#showing-a-run) matches, is the
  recorded form. An opaque name argument becomes `*`, so
  `recorded="notify:{name}"` still matches `notify:…` names.
- `fn` gives a callback argument whose body runs inside the step, for
  wrappers like `ctx.phase(name, async () => …)` (`fn=1`). The step node comes
  first, then the callback's steps in a nested subgraph. A tagged step that is
  passed a callback with steps but has no `fn` gets an opaque node that says
  so, instead of losing those steps.

Host helpers that run a callback once per item, concurrently, get their own
tag, `@openworkflow-parallel`, with `items` (default `0`) and `fn` (default
`1`):

```ts
interface AgentContext {
  /** @openworkflow-parallel items=0 fn=2 */
  parallel<T, R>(
    items: readonly T[],
    options: { max: number },
    fn: (item: T) => Promise<R>,
  ): Promise<R[]>;
}
```

`ctx.parallel(files, { max: 3 }, async (file) => …)` is drawn like
`Promise.all(files.map(…))`: a `fork` node, the callback once in an
`each file` subgraph, and a `join`. A callback without steps is plain code
and isn't drawn.

The tag works on interface and type members, class methods, functions, and
`const` arrow functions. The extractor reads it from the declaration the call
resolves to, so for `ctx.agent(...)` where `ctx: AgentContext`, the tag must be
on `AgentContext.agent`.

Passing `step` to a function whose body it can't see is normally opaque. It
isn't when the function returns an object with tagged methods, such as
`createContext(step)`, because the tags already account for its steps.

If the host also has its own way of defining workflows, tag that function with
`@openworkflow-workflow`, giving argument paths for the spec (an object with
`name` and `version`) and the workflow function:

```ts
/** @openworkflow-workflow spec=0 fn=0.run */
export function defineAgentWorkflow(definition: {
  name: string;
  version: string;
  run(ctx: AgentContext): Promise<void>;
}) {
  // ...
}
```

The defaults, `spec=0 fn=1`, match OpenWorkflow's `defineWorkflow(spec, fn)`.

## API

```ts
import {
  extract,
  matchSteps,
  overlayFromSteps,
  toDot,
  toMermaid,
} from "openworkflow-graph";

const document = extract({
  files: ["src/workflows/order.ts"],
  tsconfig: "tsconfig.json", // optional
  root: process.cwd(), // spans are relative to this
});

for (const diagnostic of document.diagnostics) {
  console.error(diagnostic.level, diagnostic.message);
}

const [workflow] = document.workflows;
const mermaid = toMermaid(workflow);
const dot = toDot(document); // every workflow, with child workflow links
```

- `extract(options)` returns a `GraphDocument`. Problems go into
  `diagnostics`; it doesn't throw for bad input. You can pass an existing
  ts-morph `project` instead of `tsconfig`.
- `toDot(input, options?)` and `toMermaid(input, options?)` take a whole
  document, one workflow, or a bare `graph`. A document with several
  workflows draws each in its own cluster, with a dashed `runs` edge from each
  `runWorkflow` step to the child's start node. Options: `overlay`, `collapse`
  (`true` or a list of subgraph ids), `maxLabelLength` (default 60), and
  `direction` (`"TD"` or `"LR"`).
- `collapseSubgraphs(graph, ids?)` replaces helper subgraphs with single `call`
  nodes and reroutes their edges.
- `opaqueCount(document)` totals the opaque nodes, and
  `opaqueNameCount(document)` the steps with an opaque name.

The renderers only read the JSON, so a host can store the document and render
it later without the source.

### Browser-Safe Entry Points

The main entry point loads ts-morph and the TypeScript compiler. To draw stored
graphs in a browser or a dashboard, import from the subpaths that don't:

| Import                      | Exports                                                                   |
| --------------------------- | ------------------------------------------------------------------------- |
| `openworkflow-graph/match`  | `matchSteps`, `overlayFromSteps`, and their types                         |
| `openworkflow-graph/render` | `toDot`, `toMermaid`, `collapseSubgraphs`, `RenderInput`, `RenderOptions` |
| `openworkflow-graph/schema` | `SCHEMA_VERSION` and the document types (`GraphDocument`, `GraphNode`, …) |

```ts
import { overlayFromSteps } from "openworkflow-graph/match";
import { toMermaid } from "openworkflow-graph/render";
import type { GraphDocument } from "openworkflow-graph/schema";
```

None of them imports anything outside the package. A test walks the built
files' imports to keep it that way, and loads them in Node.js with `ts-morph`
and `typescript` made unresolvable.

### Showing a Run

`matchSteps(workflow, recorded)` maps the steps a run recorded onto the
graph's nodes. Each entry is a step name, or `{ name, kind }` when the host
also records what kind of step it was. It returns
`{ matched: [{ stepName, kind?, node, ambiguous, alternatives }], unmatched }`.
Nodes are ranked by:

1. kind: a node of the recorded kind beats nodes of other kinds, so
   `{ name: "review", kind: "agent" }` picks the `agent` step even when a
   `bash` step is also named `review`
2. how the name matches: an exact name beats a name with OpenWorkflow's `:1`,
   `:2` repeat suffix removed, which beats a pattern
3. specificity: among patterns, more literal text wins, then fewer `*`
   wildcards, so `reviewer:fix:2` matches `reviewer:fix:*` rather than
   `*:fix:*`

When several nodes still tie, the first is chosen, `ambiguous` is `true`, and
`alternatives` lists the other node ids, so a host can show the choice as
uncertain. A helper inlined at two call sites with the same names is the
usual cause.

`overlayFromSteps(workflow, recorded, { parked? })` builds the overlay the
renderers take, from the same entries as `matchSteps`. It marks the start node
and every matched node as visited, and the last match as `current`, or as
`parked` when the run is sleeping or waiting for a signal.

It also marks the structural nodes between them, so the highlighted path has
no gaps. For each matched step it takes the shortest path along the graph's
edges from the step matched before it, passing only through `branch`, `loop`,
`fork`, `join`, `call`, `catch` and `finally` nodes, and marks the nodes on
it. Back edges count, so a loop's next iteration goes through the loop head,
and error edges count, so a `catch` is lit when its handler ran. If there is
no such path, as for a step in a sibling `fork` branch, it tries the steps
before that, most recent first, back to the start node. This is a heuristic:
the recorded names say which steps ran, not which arm of a branch without
steps was taken, so a branch that ran no steps isn't marked.

```ts
const overlay = overlayFromSteps(workflow, ["charge-card", "reserve:a"], {
  parked: false,
});
const svgSource = toDot(workflow, { overlay });
```

You can also build `{ visited, current, parked }` yourself from node ids. For
a multi-workflow document, set `overlay.workflow` to the workflow's name.

## JSON Output

```ts
interface GraphDocument {
  schemaVersion: 1;
  workflows: {
    name: string | null; // null when the name isn't a literal
    version?: string;
    file: string; // relative to root, with / separators
    span: SourceSpan;
    graph: { nodes: GraphNode[]; edges: GraphEdge[]; subgraphs: Subgraph[] };
    stats: {
      nodes: number;
      edges: number;
      steps: number;
      opaque: number;
      opaqueNames: number;
    };
  }[];
  diagnostics: {
    level: "error" | "warning";
    message: string;
    span?: SourceSpan;
  }[];
}
```

- **Nodes** have an `id`, a `type` (`start`, `end`, `step`, `branch`, `loop`,
  `fork`, `join`, `catch`, `finally`, `return`, `throw`, `opaque`, or `call`
  for a collapsed subgraph), a `label`, and a `span` of
  `{ file, line, column, endLine, endColumn }`, counted from 1. Step nodes add
  `kind` and `name: { type: "literal" | "pattern" | "opaque", text, patterns }`.
  `runWorkflow` steps add `workflow: { name, span? }`, host steps add `callee`,
  and opaque nodes add `reason`. A node inside a helper has `subgraph` set.
- **Edges** have `from`, `to`, a `kind` (`next`, `branch`, `loop`, `back`,
  `exit`, `fork`, `join`, `error`), and an optional `label`, which is the
  condition's source text.
- **Subgraphs** are inlined helper calls:
  `{ id, kind: "call", label, parent?, span, definition }`, where `span` is the
  call site and `definition` is the function.

The TypeScript types are exported from the package (and from
`openworkflow-graph/schema`). The JSON Schema is at
`openworkflow-graph/schema.json`. `schemaVersion` changes only when the shape
changes incompatibly; new opaque reasons, step kinds and subgraph labels don't
change it.

## Limitations

- Promises that are started without being awaited (`const a = step.run(...)`
  and later `await a`) are drawn in the order they're written, not as
  parallel.
- A `return` inside `try` or `catch` doesn't route through `finally`.
- Steps in a `while` condition are drawn once, before the loop. Steps in a
  `for` update expression become opaque.
- A `@openworkflow-step` tag on an interface method isn't found when the call
  goes through a class that implements the interface. Tag the declaration the
  call resolves to.
- Helpers are inlined at every call site, so a helper called from three places
  appears three times. This is also what lets each copy carry the names its
  call site gives it.

## Supported Versions

| openworkflow-graph | openworkflow       |
| ------------------ | ------------------ |
| 0.1.x              | `>=0.12.0 <0.13.0` |

The extractor only reads source code, so `openworkflow` isn't a dependency or a
peer dependency. It recognises the API by shape: `defineWorkflow` and
`ow.defineWorkflow` calls, and calls on a value whose type is OpenWorkflow's
`StepApi`. If the `openworkflow` types can't be resolved, it falls back to the
`step` parameter of the workflow function and whatever that is passed to. The
tests run against `openworkflow` 0.12.

## Development

```bash
npm ci
npm run ci   # format, lint, typecheck, build, test
```

Each construct has a fixture under `test/fixtures`. Its JSON, DOT and Mermaid
output are snapshotted in `test/__snapshots__`, and both renderings are
checked:

- **DOT** is laid out with [`@viz-js/viz`](https://github.com/mdaines/viz-js)
  (Graphviz compiled to WebAssembly), and also with `dot -Tsvg` if Graphviz is
  installed. Without it, those tests are skipped with a warning.
- **Mermaid** is parsed with `mermaid.parse()` from the official `mermaid`
  package. `@mermaid-js/parser` doesn't cover flowcharts yet, and Mermaid needs
  a DOM to sanitize labels, so the tests install a `jsdom` window before
  loading it.

## License

MIT
