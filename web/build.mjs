// Bundles the browser code (viem + key math) into dist/. Run: node build.mjs [--watch]
import * as esbuild from "esbuild";
const opts = { entryPoints: { landing: "src/landing.mjs", app: "src/app.mjs", admin: "src/admin.mjs" }, bundle: true, format: "esm", target: "es2022", minify: true, sourcemap: false, outdir: "dist", legalComments: "linked", logLevel: "info" };
if (process.argv.includes("--watch")) (await esbuild.context(opts)).watch(); else await esbuild.build(opts);
