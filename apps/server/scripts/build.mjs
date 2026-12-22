// Bundles the server into dist/index.js. Workspace packages (TypeScript source) are inlined;
// npm packages stay external and load from node_modules. Migrations are copied next to the bundle.
import { build } from "esbuild";
import { cpSync, rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/index.ts", "src/db/migrate-cli.ts", "src/db/seed-cli.ts"],
  outdir: "dist",
  outbase: "src",
  entryNames: "[name]",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  logLevel: "info",
  plugins: [
    {
      name: "external-npm",
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => (args.path.startsWith("@twiggy/") ? undefined : { path: args.path, external: true }));
      },
    },
  ],
});
cpSync("drizzle", "dist/drizzle", { recursive: true });
