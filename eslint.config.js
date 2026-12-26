import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  { ignores: ["**/node_modules/**", "**/dist/**", "**/.next/**", "**/drizzle/**", "data/**", "tools/**", "**/.pglite/**", "evals/results/**", "**/test-results/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-console": ["error", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "smart"],
    },
  },
  {
    // Tests poke at loosely typed JSON-RPC payloads.
    files: ["**/test/**", "**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // CLIs and scripts print to the console on purpose.
    files: ["**/*-cli.ts", "**/scripts/**", "evals/**"],
    rules: { "no-console": "off", "@typescript-eslint/no-explicit-any": "off" },
  },
]);
