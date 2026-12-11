import { defineConfig } from "oxlint";

export default defineConfig({
  categories: {
    correctness: "error",
    perf: "error",
    suspicious: "error",
  },
  env: {
    node: true,
  },
  ignorePatterns: ["dist"],
  options: {
    denyWarnings: true,
    reportUnusedDisableDirectives: "error",
  },
  rules: {
    // workflow steps run in order
    "eslint/no-await-in-loop": "allow",
  },
  overrides: [
    {
      // fixtures are workflow code written to exercise the extractor
      files: ["test/fixtures/**"],
      rules: { "eslint/no-unused-expressions": "allow" },
    },
  ],
  plugins: [
    "eslint",
    "typescript",
    "unicorn",
    "oxc",
    "import",
    "node",
    "promise",
    "vitest",
  ],
});
