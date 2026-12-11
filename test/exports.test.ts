import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(
  readFileSync(path.join(ROOT, "package.json"), "utf8"),
) as {
  name: string;
  exports: Record<string, string | { default: string }>;
};

/** Subpaths that must load in a browser: no ts-morph, no Node built-ins. */
const BROWSER_SAFE = ["./match", "./render", "./schema"] as const;

function entry(subpath: string): string {
  const target = pkg.exports[subpath];
  const file = typeof target === "string" ? target : target?.default;
  if (!file) {
    throw new Error(`no export ${subpath}`);
  }
  return path.join(ROOT, file);
}

const built = BROWSER_SAFE.every((subpath) => existsSync(entry(subpath)));
if (!built) {
  console.warn("dist not found: skipping export checks (run `npm run build`)");
}

const SPECIFIER =
  /(?:^|[\s;])(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

/** Every module a built file loads, transitively: [files, bare specifiers]. */
function importGraph(file: string): { files: string[]; external: string[] } {
  const files = new Set<string>();
  const external = new Set<string>();
  const visit = (current: string) => {
    if (files.has(current)) {
      return;
    }
    files.add(current);
    for (const match of readFileSync(current, "utf8").matchAll(SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3] ?? "";
      if (specifier.startsWith(".")) {
        visit(path.resolve(path.dirname(current), specifier));
      } else {
        external.add(specifier);
      }
    }
  };
  visit(file);
  return {
    files: [...files].map((f) => path.relative(ROOT, f)).toSorted(),
    external: [...external].toSorted(),
  };
}

describe.skipIf(!built)("browser-safe entry points", () => {
  it.each(BROWSER_SAFE)("%s imports nothing outside the package", (subpath) => {
    const graph = importGraph(entry(subpath));
    expect(graph.external).toEqual([]);
    expect(graph.files.some((f) => f.includes("extract"))).toBe(false);
  });

  it("the checker sees ts-morph behind the main entry", () => {
    expect(importGraph(entry(".")).external).toContain("ts-morph");
  });

  // module.registerHooks arrived in Node.js 22.15
  it.skipIf(!("registerHooks" in module))(
    "loads with ts-morph and typescript unresolvable",
    () => {
      const script = `
      import { registerHooks } from "node:module";
      registerHooks({
        resolve(specifier, context, next) {
          if (/^(ts-morph|typescript|@ts-morph\\/)/.test(specifier)) {
            throw new Error("blocked: " + specifier);
          }
          return next(specifier, context);
        },
      });
      const match = await import("${pkg.name}/match");
      const render = await import("${pkg.name}/render");
      const schema = await import("${pkg.name}/schema");
      let blocked = false;
      try { await import("${pkg.name}"); } catch { blocked = true; }
      console.log(JSON.stringify({
        match: Object.keys(match).toSorted(),
        render: Object.keys(render).toSorted(),
        schema: Object.keys(schema).toSorted(),
        blocked,
      }));
    `;
      const result = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        { cwd: ROOT, encoding: "utf8" },
      );
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({
        match: ["matchSteps", "overlayFromSteps"],
        render: ["collapseSubgraphs", "toDot", "toMermaid"],
        schema: ["SCHEMA_VERSION"],
        blocked: true,
      });
    },
  );
});
