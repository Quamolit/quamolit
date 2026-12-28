import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { $some } from "../target/js/app/$runtime.mjs";
import { _$n__$M_ as map, _$L_ as list, init_tags, count } from "../target/js/app/calcit.core.mjs";
import { hsl } from "../target/js/app/quamolit.util.string.mjs";
import { paint_rect } from "../target/js/app/quamolit.render.paint.mjs";
import { create_shape } from "../target/js/app/quamolit.alias.mjs";
import { configure_canvas } from "../target/js/app/quamolit.core.mjs";

const root = path.resolve(import.meta.dirname, "..");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const expectedVersion = packageJson.dependencies["@calcit/procs"];
const declaredCalcitVersion = readFileSync(path.join(root, "deps.cirru"), "utf8").match(
  /:calcit-version \|([^\s)]+)/,
)?.[1];
const declaredJsFfiVersion = readFileSync(path.join(root, "deps.cirru"), "utf8").match(
  /\|calcit-lang\/js-ffi \|([^\s)]+)/,
)?.[1];
const jsFfiTag = packageJson.dependencies["@calcit/js-ffi"].match(/#tag=([^\s]+)$/)?.[1];
const installedJsFfi = readFileSync(path.join(root, "node_modules/@calcit/js-ffi/deps.cirru"), "utf8").match(
  /:version \|([^\s)]+)/,
)?.[1];
const installedCalcitJsFfi = readFileSync(path.join(root, ".calcit/modules/js-ffi/deps.cirru"), "utf8").match(
  /:version \|([^\s)]+)/,
)?.[1];
const consumerPackageJson = JSON.parse(
  readFileSync(path.join(root, "examples/retained-consumer/package.json"), "utf8"),
);
const consumerCalcitVersion = readFileSync(path.join(root, "examples/retained-consumer/deps.cirru"), "utf8").match(
  /:calcit-version \|([^\s)]+)/,
)?.[1];
const installedRuntime = JSON.parse(
  readFileSync(path.join(root, "node_modules/@calcit/procs/package.json"), "utf8"),
).version;
const requireFromJsFfi = createRequire(path.join(root, "node_modules/@calcit/js-ffi/package.json"));
const jsFfiRuntime = JSON.parse(readFileSync(requireFromJsFfi.resolve("@calcit/procs/package.json"), "utf8")).version;
const cliVersion = execFileSync("calcit", ["--version"], { encoding: "utf8" }).trim();

const parseSemver = (v) => v.split(".").map((n) => Number.parseInt(n, 10));
const satisfiesVersionSpec = (actual, spec) => {
  if (!spec) return false;
  if (spec.startsWith(">=")) {
    const a = parseSemver(actual);
    const b = parseSemver(spec.slice(2));
    for (let i = 0; i < 3; i++) {
      if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    }
    return true;
  }
  return actual === spec;
};

assert.ok(
  satisfiesVersionSpec(expectedVersion, declaredCalcitVersion),
  `deps.cirru (${declaredCalcitVersion}) 必须与根 JS runtime (${expectedVersion}) 对齐`,
);
assert.ok(
  satisfiesVersionSpec(expectedVersion, consumerCalcitVersion),
  `独立消费者的 Calcit CLI (${consumerCalcitVersion}) 必须与主项目 (${expectedVersion}) 对齐`,
);
assert.equal(
  consumerPackageJson.dependencies["@calcit/procs"],
  expectedVersion,
  "独立消费者的 JS runtime 必须与主项目对齐",
);
assert.equal(installedRuntime, expectedVersion, "根 JS runtime 安装版本必须与声明对齐");
assert.equal(jsFfiRuntime, expectedVersion, "js-ffi 必须解析到统一 JS runtime");
assert.equal(cliVersion, expectedVersion, "执行测试的 Calcit CLI 必须与项目声明对齐");
assert.ok(declaredJsFfiVersion, "必须声明 js-ffi 模块版本");
assert.equal(jsFfiTag, declaredJsFfiVersion, "npm 与 Calcit js-ffi 必须引用同一发布 tag");
assert.equal(installedJsFfi, installedCalcitJsFfi, "实际 npm 与 Calcit js-ffi 模块必须一致");

// Exercise generated core against the matching JS runtime, not just codegen.
assert.equal(count(map("first", 1, "second", 1)), 2);

// Option 原语升级不能把 None/Some 包装体传进旧 Canvas/Shape ABI。
assert.equal(hsl(200, 70, 50), "hsl(200,70%,50%)");
assert.equal(hsl(200, 70, 50, $some(0)), "hsla(200,70%,50%,0)");
assert.equal(hsl(200, 70, 50, $some(0.75)), "hsla(200,70%,50%,0.75)");
const tags = init_tags(["rect", "event", "w", "h", "x", "y", "line-width"]);
const children = list();
for (const event of [null, false, 0, () => undefined]) {
  assert.equal(create_shape(tags.rect, map(tags.event, event), children).event, event);
}
assert.equal(create_shape(tags.rect, map(), children).event, null);
assert.equal(create_shape(tags.rect, map(), children).name, tags.rect);
function rectangle(style) {
  const calls = [];
  paint_rect(
    {
      beginPath() {},
      rect(...args) {
        calls.push(args);
      },
    },
    style,
    children,
    null,
  );
  assert.equal(calls.length, 1);
  return calls[0];
}
assert.deepEqual(rectangle(map()), [-50, -20, 100, 40]);
for (const value of [null, false]) {
  assert.deepEqual(
    rectangle(map(tags.w, value, tags.h, value, tags.x, value, tags.y, value, tags["line-width"], value)),
    [-50, -20, 100, 40],
  );
}
assert.deepEqual(rectangle(map(tags.w, 0, tags.h, 0, tags.x, 0, tags.y, 0)), [0, 0, 0, 0]);
assert.throws(() => rectangle(map(tags.w, "invalid")), /invalid-legacy-style-number/);

// 实际 DPR=2 浏览器曾因未限定的嵌套 Trait 类型漏写 CSS 宽高，导致绘制与命中错位。
globalThis.window = { devicePixelRatio: 2, innerWidth: 300, innerHeight: 150 };
let configuredScale;
const canvas = {
  width: 0,
  height: 0,
  style: { width: "", height: "" },
  getContext() {
    return { clearRect() {}, translate() {}, scale: (...args) => (configuredScale = args) };
  },
};
configure_canvas(canvas);
delete globalThis.window;
assert.deepEqual([canvas.width, canvas.height], [600, 300]);
assert.deepEqual([canvas.style.width, canvas.style.height], ["300px", "150px"]);
assert.deepEqual(configuredScale, [2, 2]);

console.log(`Calcit CLI/runtime aligned at ${expectedVersion}`);
