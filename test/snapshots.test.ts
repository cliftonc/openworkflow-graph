import { overlayFromSteps } from "../src/match.js";
import { toDot } from "../src/render/dot.js";
import { toMermaid } from "../src/render/mermaid.js";
import {
  DOT_BINARY,
  FIXTURES,
  fixture,
  layoutDot,
  parseMermaid,
  runDotBinary,
} from "./support.js";
import { beforeAll, describe, expect, it } from "vitest";

if (!DOT_BINARY) {
  console.warn(
    "Graphviz `dot` is not installed: skipping `dot -Tsvg` checks (DOT is still laid out with @viz-js/viz)",
  );
}

// loading mermaid and jsdom takes a few seconds
beforeAll(async () => {
  await parseMermaid("flowchart TD\n  a --> b");
  await layoutDot("digraph { a -> b }");
}, 60_000);

describe.each(FIXTURES)("%s", (name) => {
  const document = fixture(name);

  it("extracts at least one workflow without errors", () => {
    expect(document.workflows.length).toBeGreaterThan(0);
    // warnings are part of a fixture's snapshot; errors never are
    expect(document.diagnostics.filter((d) => d.level === "error")).toEqual([]);
  });

  it("json", async () => {
    await expect(`${JSON.stringify(document, null, 2)}\n`).toMatchFileSnapshot(
      `./__snapshots__/${name}.json`,
    );
  });

  it("dot", async () => {
    const dot = toDot(document);
    await expect(dot).toMatchFileSnapshot(`./__snapshots__/${name}.dot`);
    await layoutDot(dot);
  });

  it.skipIf(!DOT_BINARY)("dot -Tsvg", () => {
    expect(() => {
      runDotBinary(toDot(document));
    }).not.toThrow();
  });

  it("mermaid", async () => {
    const mermaid = toMermaid(document);
    await expect(mermaid).toMatchFileSnapshot(`./__snapshots__/${name}.mmd`);
    await expect(parseMermaid(mermaid)).resolves.toMatchObject({
      diagramType: "flowchart-v2",
    });
  });
});

// a recorded run drawn on the host-pattern graph: the path through the fork,
// join and loop head is lit, and kinds pick the agent steps
describe("host-pattern overlay", () => {
  const document = fixture("host-pattern");
  const [graph] = document.workflows;
  const overlay = graph
    ? overlayFromSteps(graph, [
        "survey",
        "scan:src/a.ts",
        "scan:src/b.ts",
        { name: "reviewer", kind: "agent" },
        { name: "reviewer:fix:1", kind: "agent" },
        { name: "reviewer:recheck", kind: "agent" },
      ])
    : undefined;

  it("mermaid", async () => {
    const mermaid = toMermaid(document, overlay ? { overlay } : {});
    await expect(mermaid).toMatchFileSnapshot(
      "./__snapshots__/host-pattern.overlay.mmd",
    );
    await expect(parseMermaid(mermaid)).resolves.toMatchObject({
      diagramType: "flowchart-v2",
    });
  });

  it("dot", async () => {
    const dot = toDot(document, overlay ? { overlay } : {});
    await expect(dot).toMatchFileSnapshot(
      "./__snapshots__/host-pattern.overlay.dot",
    );
    await layoutDot(dot);
  });
});
