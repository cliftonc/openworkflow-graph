import { FIXTURES_DIR } from "./support.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const built = existsSync(CLI);
if (!built) {
  console.warn(
    "dist/cli.js not found: skipping CLI tests (run `npm run build`)",
  );
}

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: FIXTURES_DIR,
    encoding: "utf8",
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe.skipIf(!built)("cli", () => {
  it("prints JSON by default", () => {
    const { code, stdout, stderr } = run("extract", "sequence.ts");
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      schemaVersion: 1,
      workflows: [{ name: "welcome", file: "sequence.ts" }],
    });
    expect(stderr).toBe("1 workflow(s), 0 opaque node(s), 0 opaque name(s)\n");
  });

  it("renders DOT and Mermaid, and writes --out", () => {
    expect(run("extract", "loops.ts", "--format", "dot").stdout).toMatch(
      /^digraph "loops" \{/,
    );
    const out = path.join(
      mkdtempSync(path.join(tmpdir(), "owg-")),
      "graph.mmd",
    );
    expect(
      run(
        "extract",
        "helpers.ts",
        "--format",
        "mermaid",
        "--collapse",
        "--out",
        out,
      ).code,
    ).toBe(0);
    expect(readFileSync(out, "utf8")).toMatch(/^flowchart TD\n/);
  });

  it("fails when opaque nodes exceed --max-opaque", () => {
    expect(run("extract", "opaque.ts", "--max-opaque", "3").code).toBe(0);
    const { code, stderr } = run("extract", "opaque.ts", "--max-opaque", "2");
    expect(code).toBe(1);
    expect(stderr).toContain(
      "error: 1 workflow(s), 3 opaque node(s), 0 opaque name(s), more than --max-opaque 2",
    );
    expect(stderr).toContain("opaque.ts:12:11: step API passed to runPlugin");
  });

  it("fails when opaque step names exceed --max-opaque-names", () => {
    // bound-names has no opaque nodes but one step whose name is opaque
    const ok = run("extract", "bound-names.ts", "--max-opaque", "0");
    expect(ok.code).toBe(0);
    expect(ok.stderr).toBe(
      "1 workflow(s), 0 opaque node(s), 1 opaque name(s)\n",
    );
    expect(
      run("extract", "bound-names.ts", "--max-opaque-names", "1").code,
    ).toBe(0);
    const { code, stderr } = run(
      "extract",
      "bound-names.ts",
      "--max-opaque-names",
      "0",
    );
    expect(code).toBe(1);
    expect(stderr).toContain(
      "error: 1 workflow(s), 0 opaque node(s), 1 opaque name(s), more than --max-opaque-names 0",
    );
    expect(stderr).toMatch(
      /lib\/review\.ts:\d+:\d+: agent step named `\$\{opts\.name\}`/,
    );
  });

  it("filters with --workflow", () => {
    const { stdout } = run(
      "extract",
      "child-workflow.ts",
      "--workflow",
      "generate-report",
    );
    expect(
      (JSON.parse(stdout) as { workflows: unknown[] }).workflows,
    ).toHaveLength(1);
  });

  it("diffs two documents: text, markdown, and exit 1 on a fail", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "owg-diff-"));
    const before = path.join(dir, "before.json");
    expect(run("extract", "sequence.ts", "--out", before).code).toBe(0);
    const doc = JSON.parse(readFileSync(before, "utf8")) as {
      workflows: {
        graph: {
          nodes: {
            type: string;
            kind?: string;
            name?: { text: string; patterns: string[] };
          }[];
        };
      }[];
    };
    // the same flow, unchanged
    const same = run("diff", before, before);
    expect(same.code).toBe(0);
    expect(same.stdout).toBe("welcome: unchanged\n");
    // turn the last `run` step into a park point and rename the first one
    const steps = doc.workflows[0]!.graph.nodes.filter(
      (n) => n.type === "step",
    );
    steps.at(-1)!.kind = "sleep";
    const after = path.join(dir, "after.json");
    writeFileSync(after, JSON.stringify(doc));
    steps[0]!.name = { text: "renamed", patterns: ["renamed"] } as never;
    const renamed = path.join(dir, "renamed.json");
    writeFileSync(renamed, JSON.stringify(doc));
    const failed = run("diff", after, renamed);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toMatch(
      /^welcome: fail\n {2}fail: step `.+` removed but reachable before park point/,
    );
    const md = run("diff", after, renamed, "--format", "markdown");
    expect(md.stdout).toContain("### ❌ welcome: fail");
    // with no park kinds that match, the same change is quiet
    expect(run("diff", after, renamed, "--park-kind", "approval").code).toBe(0);
    expect(run("diff", before).code).toBe(2);
  });

  it("exits 1 on extraction errors and 2 on usage errors", () => {
    expect(run("extract", "missing.ts").code).toBe(1);
    expect(run("extract").code).toBe(2);
    expect(run("extract", "sequence.ts", "--format", "png").code).toBe(2);
    expect(run("extract", "sequence.ts", "--max-opaque", "x").code).toBe(2);
    expect(run("extract", "sequence.ts", "--max-opaque-names", "-1").code).toBe(
      2,
    );
    expect(run("--bogus").code).toBe(2);
  });
});
