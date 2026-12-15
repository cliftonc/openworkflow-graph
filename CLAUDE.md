# openworkflow-graph: agent guide

Static flow graphs for [OpenWorkflow](https://openworkflow.dev) workflows. The
extractor reads workflow TypeScript with ts-morph and builds a versioned JSON
graph document; everything else (renderers, step matching, live overlays, the
React component) reads only that JSON. `README.md` is the user documentation
and the source of truth for behaviour. Keep it in step with the code.

## Commands

```bash
npm ci
npm run ci           # format, lint, typecheck, build, test: the gate
npm test             # vitest run (needs dist for the export checks)
npm run build        # tsc -p tsconfig.build.json, into dist/
npm run format:fix   # prettier --write .
npx vitest run test/live.test.ts          # one file
npx vitest run -u test/snapshots.test.ts  # rewrite snapshots, on purpose only
```

Node.js 22.12 or later. `tsconfig.json` extends `@tsconfig/strictest`
(`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, …): build optional
properties conditionally instead of assigning `undefined`. Lint is oxlint with
warnings denied.

## Layout of `src/`

| File                                 | What it is                                                                                                    | Runs in       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------- |
| `index.ts`                           | the main entry: re-exports everything, extractor included                                                     | Node          |
| `cli.ts`                             | `openworkflow-graph extract` and `diff` (the `bin`)                                                           | Node          |
| `extract.ts`                         | finds `defineWorkflow` calls, creates the ts-morph project, assembles the document                            | Node          |
| `builder.ts`                         | `GraphBuilder`: walks one workflow function into nodes and edges, inlining helpers                            | Node          |
| `names.ts`                           | step names from expressions: literals, patterns, type-checker lookups                                         | Node          |
| `tags.ts`                            | the `@openworkflow-step` / `-parallel` / `-inline` / `-workflow` JSDoc tags                                   | Node          |
| `schema.ts`                          | the document types and `SCHEMA_VERSION`; mirrored by `schema/openworkflow-graph.schema.json`                  | anywhere      |
| `summarize.ts`                       | `summarize`: the summary view, a smaller graph derived from the full one (hide, fold, merge twins, box)       | anywhere      |
| `overlay.ts`                         | `RunOverlay`, `NodeRunState`, `NodeStatus`, `worseStatus`, `mergeNodeStates`                                  | anywhere      |
| `match.ts`                           | `matchSteps`, `overlayFromSteps`: recorded step names onto nodes                                              | anywhere      |
| `diff.ts`                            | `diffWorkflows`, `diffToMarkdown`: is a graph change safe for parked runs                                     | anywhere      |
| `live.ts`                            | `overlayFromAttempts`: OpenWorkflow `StepAttempt` rows into a per-node status overlay                         | anywhere      |
| `paths.ts`                           | graph searches behind the overlays: `visitedThrough`, `pathToEnd` (internal)                                  | anywhere      |
| `collections.ts`                     | `pushTo` (internal)                                                                                           | anywhere      |
| `render/common.ts`                   | shared by every renderer: `units()` (one per workflow, ids prefixed), collapse, overlay state, labels, badges | anywhere      |
| `render/dot.ts`, `render/mermaid.ts` | `toDot`, `toMermaid`                                                                                          | anywhere      |
| `react/layout.ts`                    | `layoutGraph`: ELK layout, each workflow on its own, then composed. No React                                  | browser, Node |
| `react/elements.ts`                  | `flowElements`: a layout plus overlays into React Flow nodes and edges, reusing unchanged objects             | browser, Node |
| `react/WorkflowGraph.tsx`            | the component: effects, viewport, node and edge views                                                         | browser       |
| `react/icons.tsx`, `react/styles.ts` | icons and hues per step kind; the stylesheet, injected on first render                                        | browser       |

Dependencies point one way: `schema` ← `overlay` ← `match`/`paths` ← `live`;
`summarize` uses `schema` only, and `render/common` uses `summarize`;
`diff` uses `schema` and `render/mermaid`;
`render/*` uses `schema`, `overlay`, `collections`; `react/*` uses `render/common`
and below. Nothing outside `extract.ts`, `builder.ts`, `names.ts`, `tags.ts`,
`cli.ts` and `index.ts` may import ts-morph, `typescript` or a `node:` module.

## Entry points and bundle invariants

`package.json` `exports`: `.` (everything, loads ts-morph), and the
browser-safe `./diff`, `./live`, `./match`, `./render`, `./schema`, `./react`, plus
`./schema.json`.

- `./diff`, `./live`, `./match`, `./render`, `./schema` import nothing outside the
  package, statically or dynamically.
- `./react` imports only `react`, `react/jsx-runtime` and `@xyflow/react`
  statically. `elkjs` is loaded with `import("elkjs/lib/elk.bundled.js")` in
  `loadElk()` and nowhere else; keep it dynamic (it is about 1.5 MB).
  `react`, `react-dom`, `@xyflow/react` and `elkjs` are optional peer
  dependencies and must never become `dependencies`.
- `"sideEffects": false` is true: no module does anything at import.
  `styles.ts` adds its `<style>` from inside the component, not at import. Keep
  it that way, or drop the flag.
- The tarball is `dist`, `schema`, `README.md`, `LICENSE.md` and
  `package.json`. `site/` and `test/` never ship.

`test/exports.test.ts` enforces all of this against the built `dist`: it walks
each entry's imports, loads the browser-safe ones with ts-morph blocked, and
checks `npm pack --dry-run`. When you add an entry point, add it to `exports`,
to that test (`BROWSER_SAFE` and the key lists), and to the README table.

## Invariants worth knowing

- `schemaVersion` is 1. Don't change the document shape without bumping it
  and the JSON Schema; new opaque reasons, step kinds and subgraph labels are
  not shape changes.
- The extractor never drops code it can't follow: it emits an `opaque` node.
  It never throws for bad input: problems go in `diagnostics`.
- Node ids (`n1`, `n2`, …) and subgraph ids (`s1`, …) are per workflow.
  `units()` prefixes them (`w0_`, `w1_`, …) when a document has several
  workflows; every renderer and the React component share that prefixing.
- In `react/`, the layout depends on the graph, direction and collapse only.
  A new overlay must not re-run ELK, node sizes (`nodeSize`) must not depend
  on run state, and `nodeTypes`/`edgeTypes` stay module constants.
  `flowElements` returns the same node and edge objects when their look hasn't
  changed, which is what keeps a once-a-second overlay cheap.
- ELK reads its children in order (`considerModelOrder`, model-order cycle
  breaking), so `layoutUnit` adds nodes and groups in source order. A group
  added before the start node ends up above it.
- State merging lives in one place, `mergeNodeStates`, used both for several
  step names on one node (`live.ts`) and for a collapsed helper
  (`render/common.ts`).

## Tests and snapshots

Style: test the mechanism, not the wording. Assert on structure (node kinds,
ids, edges, statuses), not on prose such as reasons or messages.

- `test/fixtures/*.ts` is workflow source, one file per construct, listed in
  `FIXTURES` in `test/support.ts`. `extractAll()` extracts them in one ts-morph
  project and caches it; `fixture(name)` and `workflow(name)` slice that.
- `test/snapshots.test.ts` writes each fixture's JSON, DOT and Mermaid to
  `test/__snapshots__/<fixture>.{json,dot,mmd}` with `toMatchFileSnapshot`,
  then lays the DOT out with `@viz-js/viz` (and `dot -Tsvg` when Graphviz is
  installed; skipped otherwise) and parses the Mermaid with the `mermaid`
  package under jsdom. `host-pattern.overlay.*` and `example.live.*` are
  rendered overlays.
- A snapshot may change only when output changes on purpose. Run with `-u`,
  read the diff, and say in the commit which files changed and why. Prettier
  ignores `test/__snapshots__`.
- To add a construct: add `test/fixtures/<name>.ts`, add the name to
  `FIXTURES`, run the snapshot test with `-u`, and review the three files.
- `test/react-layout.test.ts` and `test/react-elements.test.ts` run ELK and
  the element builder in Node. There is no DOM test of the component itself.

## The demo site

`site/` is a private Vite app (vanilla TypeScript, plus a React mount in
`site/src/flow.tsx` for `<WorkflowGraph>`). It depends on the package through
`file:..`, so it reads the root `dist`: run `npm run build` in the root after
changing `src/`. It has its own `package.json`, lockfile and `tsconfig.json`,
and the root typecheck does not cover it, though root prettier and oxlint do.

```bash
cd site
npm install
npm run dev                                         # extract, then Vite
../node_modules/.bin/tsc -p . && npx vite build     # typecheck and build
```

`site/scripts/extract.ts` runs the extractor over `site/examples/*.ts` at
build time and writes `site/src/generated/examples.json` (gitignored); the
browser never loads ts-morph. `@viz-js/viz`, `mermaid` and ELK are dynamic
imports and must stay separate chunks in the production build.

## Releasing

Publishing a GitHub Release publishes to npm (`.github/workflows/publish.yaml`).
It uses npm trusted publishing over OIDC, so there is no token secret, and it
attaches provenance.

1. Bump the version: `npm version <patch|minor|major> --no-git-tag-version`,
   commit, push to `main`.
2. Create the release with a `v`-prefixed tag that matches `package.json`:
   `gh release create v0.2.0 --generate-notes`. The workflow fails if they
   differ. A prerelease version (`0.2.0-rc.1`) publishes under the `next`
   dist-tag.

The workflow runs `npm run ci` before publishing. The hosted demo site is
deployed separately (a Fling at
https://openworkflow-graph.infinitesoftwarefactory.com/), from `site/dist`.

## Housekeeping

- Don't commit `dist/`, `site/dist/` or `site/src/generated/`.
- No `Co-Authored-By` or "Generated with" lines in commits or PRs.
- `AGENTS.md` is a one-line pointer to this file. Don't duplicate content
  into it.
