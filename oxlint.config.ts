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
  ignorePatterns: ["dist", "site/dist", "site/src/generated"],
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
      // stylesheets are imported for their side effect
      files: ["site/src/**"],
      rules: {
        "import/no-unassigned-import": [
          "error",
          { allow: ["**/*.css", "@fontsource-variable/*"] },
        ],
      },
    },
    {
      // fixtures are workflow code written to exercise the extractor
      files: ["test/fixtures/**", "site/examples/**"],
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
