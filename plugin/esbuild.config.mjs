import esbuild from "esbuild";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));

await esbuild.build({
  entryPoints: [path.join(root, "src/main.ts")],
  bundle: true,
  format: "cjs",
  target: "es2021",
  platform: "browser",
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtinModules],
  outfile: path.join(root, "dist/main.js"),
  sourcemap: false,
  treeShaking: true,
  logLevel: "info",
});
