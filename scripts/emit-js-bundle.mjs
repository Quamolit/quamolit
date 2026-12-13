import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
let entry = null;
let outDirArg = null;
const passes = [];

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--entry") {
    entry = args[++i];
  } else if (args[i] === "--emit-path") {
    outDirArg = args[++i];
  } else {
    passes.push(args[i]);
  }
}

if (!entry || !outDirArg) {
  console.error("Usage: node scripts/emit-js-bundle.mjs --entry <entry> --emit-path <out-dir> [init::reload ...]");
  process.exit(1);
}

const outDir = resolve(outDirArg);
const stageRoot = mkdtempSync(join(tmpdir(), "quamolit-emit-"));

function runCalcit(calcitArgs) {
  const result = spawnSync(process.env.CALCIT_BIN ?? "calcit", calcitArgs, {
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function mergeDir(srcDir, dstDir, isPrimary) {
  for (const name of readdirSync(srcDir)) {
    if (!isPrimary && (name === "index.mjs" || name === "main.mjs")) continue;
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    const srcStat = statSync(src);
    if (srcStat.isDirectory()) {
      mkdirSync(dst, { recursive: true });
      mergeDir(src, dst, isPrimary);
      continue;
    }
    if (!isPrimary) {
      try {
        const dstStat = statSync(dst);
        if (dstStat.size > srcStat.size) continue;
      } catch {
        // dst does not exist yet
      }
    }
    cpSync(src, dst);
  }
}

try {
  mkdirSync(outDir, { recursive: true });
  const stage0 = join(stageRoot, "pass-0");
  mkdirSync(stage0, { recursive: true });
  runCalcit(["--entry", entry, "--emit-path", `${stage0}/`, "calcit.cirru", "js"]);
  mergeDir(stage0, outDir, true);

  for (let i = 0; i < passes.length; i += 1) {
    const [initFn, reloadFn] = passes[i].split("::");
    if (!initFn || !reloadFn) {
      throw new Error(`Invalid pass spec '${passes[i]}', expected initFn::reloadFn`);
    }
    const stageK = join(stageRoot, `pass-${i + 1}`);
    mkdirSync(stageK, { recursive: true });
    runCalcit([
      "--entry",
      entry,
      "--init-fn",
      initFn,
      "--reload-fn",
      reloadFn,
      "--emit-path",
      `${stageK}/`,
      "calcit.cirru",
      "js",
    ]);
    mergeDir(stageK, outDir, false);
  }
} finally {
  rmSync(stageRoot, { recursive: true, force: true });
}
