import { FIXTURES_DIR } from "./support.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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
    expect(stderr).toBe("1 workflow(s), 0 opaque node(s)\n");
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
      "error: 1 workflow(s), 3 opaque node(s), more than --max-opaque 2",
    );
    expect(stderr).toContain("opaque.ts:12:11: step API passed to runPlugin");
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

  it("exits 1 on extraction errors and 2 on usage errors", () => {
    expect(run("extract", "missing.ts").code).toBe(1);
    expect(run("extract").code).toBe(2);
    expect(run("extract", "sequence.ts", "--format", "png").code).toBe(2);
    expect(run("extract", "sequence.ts", "--max-opaque", "x").code).toBe(2);
    expect(run("--bogus").code).toBe(2);
  });
});
