import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "vite";
import { chromium } from "@playwright/test";
import {
  verifyConsumer,
  verifyTransformConsumer,
  verifyFontConsumer,
  verifyFontConsumerBrowser,
  verifyCurveConsumer,
  verifyLayeredConsumer,
  verifyLayeredCanvasConsumer,
} from "./consumer-contract.mjs";
import { verifyInstancesConsumer } from "./consumer-instances-contract.mjs";
import { verifyPresenceConsumer } from "./consumer-presence-contract.mjs";
import { verifyRecoveryConsumer } from "./consumer-recovery-contract.mjs";
import { verifyGpuConsumer, verifyDualGpuConsumer, verifyIndependentGpuConsumer } from "./consumer-gpu-contract.mjs";
import {
  verifyGpuConsumerBrowser,
  verifyGpuInstancesConsumerBrowser,
  verifyIndependentGpuConsumerBrowser,
  verifyTransformGpuConsumerBrowser,
} from "./consumer-gpu-browser.mjs";
import { runConsumerBench } from "./consumer-bench.mjs";
import { verifyFfiRecompile } from "./consumer-ffi-recompile.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixture = join(root, "examples/retained-consumer");
const artifacts = join(root, "test-results/consumer");
const temporary = await mkdtemp(join(tmpdir(), "quamolit-consumer-"));
const source = join(temporary, "source"),
  runtime = join(temporary, "runtime");
const candidate =
  process.env.QUAMOLIT_CONSUMER_REF ||
  spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
// 候选库版本不等于本地消费者/测试源码版本；二者分别记录，防止误认旧 SHA 已包含新 fixture。
const harness = {
  revision: spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim(),
  dirty: spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout.trim().length > 0,
  sha256: {},
};
for (const name of [
  "examples/retained-consumer/calcit.cirru",
  "examples/retained-consumer/deps.cirru",
  "examples/retained-consumer/main.mjs",
  "examples/retained-consumer/instances-input.mjs",
  "examples/retained-consumer/index.html",
  "test/isolated-consumer.mjs",
  "test/consumer-contract.mjs",
  "test/consumer-gpu-contract.mjs",
  "test/consumer-gpu-browser.mjs",
  "test/consumer-instances-contract.mjs",
  "test/consumer-presence-contract.mjs",
  "test/consumer-recovery-contract.mjs",
  "test/host/gpu-scalar-readback.mjs",
  "test/consumer-bench.mjs",
  "test/consumer-bench-browser.mjs",
  "test/consumer-ffi-recompile.mjs",
]) {
  harness.sha256[name] = createHash("sha256")
    .update(await readFile(join(root, name)))
    .digest("hex");
}
assert.match(candidate, /^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "候选提交或 tag 必须是安全 Git ref");
await mkdir(artifacts, { recursive: true });
const log = [];
function run(command, args, cwd) {
  console.log(`consumer: ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  log.push({ command, args, status: result.status, stdout: result.stdout, stderr: result.stderr });
  assert.equal(result.status, 0, `${command} failed: ${result.error || ""}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
let server, browser, page;
const hardwareEvidence = {};
await writeFile(join(artifacts, "report.json"), JSON.stringify({ result: "RUNNING", candidate, temporary }, null, 2));
try {
  await mkdir(source);
  for (const file of [
    "calcit.cirru",
    "deps.cirru",
    "package.json",
    "yarn.lock",
    ".yarnrc.yml",
    "index.html",
    "main.mjs",
    "instances-input.mjs",
  ]) {
    await cp(join(fixture, file), join(source, file));
  }
  run("caps", ["--ci", "add", "Quamolit/quamolit", "-r", candidate], source);
  run("caps", ["--ci", "verify"], source);
  const resolvedModule = await realpath(join(source, ".calcit/modules/quamolit"));
  assert.notEqual(resolvedModule, await realpath(root), "不能链接作者工作树");
  run("yarn", ["install", "--immutable"], source);
  run("calcit", ["--check-only", "--ns", "app.main", "--summary-only"], source);
  run("calcit", ["--emit-path", "target/js/app/", "js"], source);
  const ffiRecompile = await verifyFfiRecompile({ source, resolvedModule, temporary, run });
  const output = join(source, "target/js/app");
  const modules = new Set();
  // Current Calcit ESM static imports are single-line. Copy only the entry-reachable closure;
  // reject dynamic imports, raw host paths, test/demo modules, and extra npm packages.
  async function collect(name) {
    if (modules.has(name)) return;
    assert.match(name, /^[a-zA-Z0-9.$_-]+\.mjs$/);
    assert.doesNotMatch(name, /(?:^|\.)(?:test|examples)(?:\.|-)|-fixture/, "消费产物不可包含测试/演示命名空间");
    modules.add(name);
    const code = await readFile(join(output, name), "utf8");
    assert.doesNotMatch(code, /\bimport\s*\(/, "当前门禁不接受动态导入");
    const imports = code.matchAll(
      /^(?:import\s+(?:[^\n]*?\s+from\s+)?|export\s+(?:\*|\{[^\n]*\})\s+from\s+)["']([^"']+)["']/gm,
    );
    for (const [, specifier] of imports) {
      if (specifier === "@calcit/procs") continue;
      assert.match(specifier, /^\.\/[a-zA-Z0-9.$_-]+\.mjs$/, `不允许源码/内部 JS 依赖: ${specifier}`);
      await collect(specifier.slice(2));
    }
    const target = join(runtime, "target/js/app", name);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(output, name), target);
  }
  // 反例先于实际闭包：拒绝不能依赖目录刚好缺少文件，也不能污染已收集集合。
  for (const name of ["quamolit.test.motion-fixture.mjs", "quamolit.examples.todolist.mjs"])
    await assert.rejects(() => collect(name), /消费产物不可包含测试\/演示命名空间/);
  assert.equal(modules.size, 0);
  await collect("app.main.mjs");
  await collect("calcit.core.mjs");
  const asset = join(source, ".calcit/modules/js-ffi/js-ffi-assets/document-available.js");
  assert.match(await readFile(asset, "utf8"), /typeof document/);
  assert.match(await readFile(join(runtime, "target/js/app/js-ffi.browser.mjs"), "utf8"), /typeof document/);
  const gpuAsset = join(resolvedModule, "src/host/gpu-component-create.mjs");
  assert.match(await readFile(gpuAsset, "utf8"), /sampleMotion/);
  assert.match(await readFile(join(runtime, "target/js/app/quamolit.gpu-scalar-program.mjs"), "utf8"), /sampleMotion/);
  for (const file of [
    "package.json",
    "yarn.lock",
    ".yarnrc.yml",
    "index.html",
    "main.mjs",
    "instances-input.mjs",
    "node_modules",
  ]) {
    await rename(join(source, file), join(runtime, file));
  }
  // 编译目录改名：实际执行从仅含产物与标准 runtime 的同级目录开始。
  await rename(source, join(temporary, "source-retired"));
  const moduleUrl = (name) => pathToFileURL(join(runtime, "target/js/app", name)).href;
  const app = await import(moduleUrl("app.main.mjs")),
    core = await import(moduleUrl("calcit.core.mjs"));
  const counts = verifyConsumer(app, core);
  const fontCounts = verifyFontConsumer(app, core);
  assert.throws(
    () => verifyFontConsumer({ ...app, update_font: (plan) => plan }, core),
    /AssertionError/,
    "反例：停掉字体文字时间/资源更新必须失败",
  );
  const curveCounts = verifyCurveConsumer(app, core);
  assert.throws(
    () =>
      verifyCurveConsumer(
        { ...app, arc_presence_sample: () => app.arc_presence_plan(app.arc_presence_model("exit"), 0) },
        core,
      ),
    /AssertionError/,
    "停止Presence时间采样但返回合法ComponentPlan的消费负例必须失败",
  );
  assert.throws(
    () => verifyCurveConsumer({ ...app, arc_hit_plan: () => app.curve_hit_plan(0) }, core),
    /AssertionError/,
    "只有曲线命中而未支持Arc的消费负例必须失败",
  );
  const curveMiss = app.curve_hit(app.curve_hit_plan(0), 1000, 1000);
  assert.throws(
    () => verifyCurveConsumer({ ...app, curve_hit: () => curveMiss }, core),
    /AssertionError/,
    "反例：下游曲线命中失效必须被检出",
  );
  counts.layered = verifyLayeredConsumer(app, core);
  assert.throws(
    () => verifyTransformConsumer({ ...app, update_transform: (plan) => plan }, core),
    /AssertionError/,
    "停止标准变换CPU采样的反例必须失败",
  );
  assert.throws(
    () => verifyLayeredConsumer({ ...app, update_layered: (plan) => plan }, core),
    /AssertionError/,
    "停止组/柱条时间采样的反例必须失败",
  );
  const instancesCounts = verifyInstancesConsumer(app, core);
  const presenceCounts = verifyPresenceConsumer(app, core);
  const recoveryCounts = verifyRecoveryConsumer(app, core);
  const gpuCounts = verifyGpuConsumer(app, core);
  const gpuDualCounts = verifyDualGpuConsumer(app, core);
  assert.throws(
    () => verifyDualGpuConsumer({ ...app, update_color: (plan) => plan }, core),
    /AssertionError/,
    "反例：停止颜色 CPU 参考更新必须失败",
  );
  gpuDualCounts.mirror = verifyGpuConsumer(app, core, "mirror");
  assert.throws(
    () => verifyGpuConsumer({ ...app, update_mirror: (plan) => plan }, core, "mirror"),
    /AssertionError/,
    "反例：停止镜像 CPU 参考更新必须失败",
  );
  const independentGpuCounts = verifyIndependentGpuConsumer(app, core);
  assert.throws(
    () => verifyDualGpuConsumer({ ...app, update_dual: (plan) => plan }, core),
    /AssertionError/,
    "反例：停止双轴 CPU 参考更新必须失败",
  );
  assert.throws(
    () => verifyDualGpuConsumer({ ...app, update_alpha: (plan) => plan }, core),
    /AssertionError/,
    "反例：停止 alpha CPU 参考更新必须失败",
  );
  assert.throws(
    () => verifyGpuConsumer({ ...app, draw_gpu_$x_: () => {} }, core),
    /AssertionError/,
    "反例：停止 GPU 时间 uniform 写入必须失败",
  );
  assert.throws(
    () => verifyConsumer({ ...app, update_plan: (plan) => plan }, core),
    /AssertionError/,
    "反例：停掉时间采样必须失败",
  );
  assert.throws(
    () => verifyInstancesConsumer({ ...app, draw_instances_$x_: () => ({}) }, core),
    /AssertionError/,
    "反例：伪造实例计数必须失败",
  );
  assert.throws(
    () =>
      verifyInstancesConsumer(
        { ...app, instances_hit_index: () => core._PCT__$o__$o_(core.Option, core.newTag("none")) },
        core,
      ),
    /AssertionError/,
    "反例：实例命中始终返回none必须失败",
  );
  assert.throws(
    () => verifyInstancesConsumer({ ...app, exercise_instance_capture_$x_: () => {} }, core),
    /AssertionError/,
    "反例：跳过下游Calcit捕获/提交协调必须失败",
  );
  assert.throws(
    () => verifyPresenceConsumer({ ...app, presence_resource_plan: (_model, previous) => previous }, core),
    /AssertionError/,
    "反例：停掉 Presence 资源同步必须失败",
  );
  assert.throws(
    () => verifyRecoveryConsumer({ ...app, gpu_recovery_lost: (state) => ({ get: () => state }) }, core),
    /AssertionError|TypeError/,
    "反例：停掉 device loss 转移必须失败",
  );
  const errors = [],
    requests = [];
  server = await createServer({
    configFile: false,
    root: runtime,
    server: { host: "127.0.0.1", port: 0, fs: { strict: true, allow: [runtime] } },
  });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: process.env.QUAMOLIT_CONSUMER_HEADED !== "1" });
  page = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
  // 读回页的实际/参考 2D Canvas 使用相同 backing，避免把两种栅格器的
  // 旋转边缘差异误当成变换错误（#144）；整帧零差异阈值保持不变。
  // 只影响本测试页面，发布页面、OffscreenCanvas 和 WebGPU context 不变。
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      return original.call(this, kind, kind === "2d" ? { ...options, willReadFrequently: true } : options);
    };
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) => errors.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on("request", (request) => requests.push(request.url()));
  // 测量和分享会直接打开实例模式；不能只验证从默认组件页面点击切换。
  await page.goto(`${url}?fixture=1&motion=instances`);
  await page.waitForFunction(() => window.consumer?.snapshot().mode === "instances");
  const directInstances = await page.evaluate(() => window.consumer.snapshot());
  assert.equal(directInstances.source.count, 10000);
  assert.equal(directInstances.metrics["canvas-calls"], 10000);
  assert.equal(await page.locator("canvas").count(), 1);
  await page.goto(`${url}?fixture=1`);
  await page.waitForFunction(() => window.consumer);
  const fontBrowser = await verifyFontConsumerBrowser(page, artifacts);
  await page.locator("#consumer-font-evidence").screenshot({ path: join(artifacts, "font-chinese-fallback.png") });
  await page.evaluate(() => document.querySelector("#consumer-font-evidence").remove());
  const curveBrowser = await page.evaluate(async () => {
    const app = await import("./target/js/app/app.main.mjs");
    const core = await import("./target/js/app/calcit.core.mjs");
    const hit = await import("./target/js/app/quamolit.scene-hit.mjs");
    const tags = core.init_tags(["scene", "slots"]);
    const lifecycle = {
      "arc-exit": app.arc_presence_plan(app.arc_presence_model("exit"), 0),
      "arc-reenter": app.arc_presence_plan(app.arc_presence_model("reenter"), 0.5),
    };
    const slots = Object.fromEntries(Object.entries(lifecycle).map(([key, plan]) => [key, plan.slots]));
    const frames = [];
    for (const [kind, time] of [
      ...[0, 0.5, 3].map((time) => ["curve", time]),
      ...[1, 0, 0.5, 0.25, 1].map((time) => ["arc", time]),
      ...[1, 0, 0.5, 0.25, 1].map((time) => ["arc-exit", time]),
      ...[1.5, 0.5, 1, 0.75, 1.5].map((time) => ["arc-reenter", time]),
    ]) {
      const isArc = kind.startsWith("arc"),
        isLifecycle = Boolean(lifecycle[kind]);
      const arcTime = kind === "arc" ? time : 0;
      const clamp = (value) => Math.max(0, Math.min(1, value));
      const alpha =
        kind === "arc-exit" ? 0.6 * (1 - clamp(time)) : kind === "arc-reenter" ? 0.3 + 0.3 * clamp(time - 0.5) : 1;
      if (isLifecycle) lifecycle[kind] = app.arc_presence_sample(lifecycle[kind], time);
      const sceneDocument = isLifecycle
        ? lifecycle[kind].scene
        : isArc
          ? app.arc_document(time)
          : app.curve_document(time);
      const actual = document.createElement("canvas"),
        expected = document.createElement("canvas");
      actual.width = expected.width = 320;
      actual.height = expected.height = 180;
      const a = actual.getContext("2d", { willReadFrequently: true });
      const e = expected.getContext("2d", { willReadFrequently: true });
      app.draw_curve_$x_(a, sceneDocument);
      // 独立原生隔离group参考，不读取消费者/框架生成的Scene或控制点。
      // GPU-backed Offscreen与直接CPU Canvas的边缘另报，不放宽阈值。
      const offset = 10 * time;
      const drawReference = (context) => {
        if (isArc) {
          context.transform(0, 2, -2, 0, 200, 50);
          context.beginPath();
          context.rect(-30, -30, 40, 60);
          context.clip();
          context.beginPath();
          context.arc(0, 0, 20, 0.7 * arcTime, 0.7 * arcTime + Math.PI / 2, false);
          context.lineWidth = 4;
          context.lineCap = "round";
          context.strokeStyle = `rgba(0,255,255,${alpha})`;
          context.stroke();
          return;
        }
        context.transform(0, 2, -2, 0, 240, 0);
        context.beginPath();
        context.rect(0, 0, 100, 80);
        context.clip();
        context.beginPath();
        context.moveTo(20 + offset, 70);
        context.bezierCurveTo(20 + offset, 10, 80 + offset, 10, 80 + offset, 70);
        context.lineWidth = 20;
        context.lineCap = "butt";
        context.lineJoin = "miter";
        context.miterLimit = 10;
        context.strokeStyle = "#ff0000";
        context.stroke();
      };
      const isolated =
        typeof OffscreenCanvas === "function" ? new OffscreenCanvas(320, 180) : document.createElement("canvas");
      isolated.width = 320;
      isolated.height = 180;
      drawReference(isolated.getContext("2d"));
      e.globalAlpha = isArc ? 0.4 : 1;
      e.drawImage(isolated, 0, 0);
      const direct = document.createElement("canvas");
      direct.width = 320;
      direct.height = 180;
      const d = direct.getContext("2d", { willReadFrequently: true });
      d.globalAlpha = isArc ? 0.4 : 1;
      drawReference(d);
      const left = a.getImageData(0, 0, 320, 180).data;
      const right = e.getImageData(0, 0, 320, 180).data;
      const directPixels = d.getImageData(0, 0, 320, 180).data;
      let differingChannels = 0,
        blankDifferingChannels = 0,
        directDifferingChannels = 0;
      for (let index = 0; index < left.length; index++) {
        if (left[index] !== right[index]) differingChannels++;
        if (right[index] !== 0) blankDifferingChannels++;
        if (left[index] !== directPixels[index]) directDifferingChannels++;
      }
      const diff = document.createElement("canvas");
      diff.width = 320;
      diff.height = 180;
      const diffContext = diff.getContext("2d"),
        diffImage = diffContext.createImageData(320, 180);
      for (let index = 0; index < left.length; index += 4) {
        const maximum = Math.max(
          ...[0, 1, 2, 3].map((channel) => Math.abs(left[index + channel] - directPixels[index + channel])),
        );
        diffImage.data[index] = diffImage.data[index + 2] = maximum;
        diffImage.data[index + 3] = maximum ? 255 : 0;
      }
      diffContext.putImageData(diffImage, 0, 0);
      const plan = isLifecycle
        ? hit.compile_hit_plan(sceneDocument)
        : isArc
          ? app.arc_hit_plan(time)
          : app.curve_hit_plan(time);
      const arcEnd = 0.7 * arcTime + Math.PI / 2,
        arcStart = 0.7 * arcTime;
      frames.push({
        kind,
        time,
        alpha,
        sameSlots: !isLifecycle || lifecycle[kind].slots === slots[kind],
        differingChannels,
        blankDifferingChannels,
        directDifferingChannels,
        hit: core.to_js_data(
          isArc
            ? app.curve_hit(plan, 200 - 40 * Math.sin(arcEnd), 50 + 40 * Math.cos(arcEnd))
            : app.curve_hit(plan, 180, 100 + 20 * time),
        ),
        clipped: core.to_js_data(
          isArc
            ? app.curve_hit(plan, 200 - 40 * Math.sin(arcStart), 50 + 40 * Math.cos(arcStart))
            : app.curve_hit(plan, 120, 220),
        ),
        actualPng: actual.toDataURL(),
        expectedPng: expected.toDataURL(),
        directPng: direct.toDataURL(),
        directDiffPng: diff.toDataURL(),
      });
    }
    return {
      frames,
      channelsPerFrame: 320 * 180 * 4,
      directReferenceStatus: "DIAGNOSTIC_ONLY_CONTRACT_144",
      scope:
        "搬移后的Calcit曲线/圆弧声明、Canvas绘制与命中；独立原生隔离group全RGBA参考，直接CPU Canvas差异单列，非GPU路径/性能验收",
    };
  });
  for (const [index, frame] of curveBrowser.frames.entries()) {
    for (const kind of ["actual", "expected", "direct", "directDiff"]) {
      const key = `${kind}Png`,
        name = frame.kind.startsWith("arc")
          ? `consumer-${frame.kind}-${index}-${frame.time}-${kind}.png`
          : `consumer-curve-${frame.time}-${kind}.png`;
      await writeFile(join(artifacts, name), Buffer.from(frame[key].split(",")[1], "base64"));
      frame[key] = name;
    }
    assert.equal(frame.differingChannels, 0, JSON.stringify(frame));
    assert.equal(frame.sameSlots, true);
    assert.ok(
      frame.alpha === 0
        ? frame.blankDifferingChannels === 0
        : frame.blankDifferingChannels > (frame.kind.startsWith("arc") ? 100 : 1000),
      "空绘制负例必须与参考不同；原曲线阈值保留，较小的裁剪弧另设非空门禁",
    );
    if (frame.kind === "arc-exit") {
      assert.deepEqual(frame.hit, ["miss", 0]);
      assert.deepEqual(frame.clipped, ["miss", 0]);
    } else if (frame.kind === "arc-reenter") {
      assert.equal(frame.hit[0], "hit");
      assert.equal(frame.hit[1].target, "arc-action");
      assert.equal(frame.hit[1].visited, 1);
      assert.ok(frame.hit[1]["node-id"].includes("consumer-arc"));
      assert.deepEqual(frame.clipped, ["miss", 1]);
    } else {
      assert.deepEqual(frame.hit, [
        "hit",
        { "node-id": `consumer-${frame.kind}`, target: `${frame.kind}-action`, visited: 1 },
      ]);
      assert.deepEqual(frame.clipped, ["miss", 1]);
    }
  }
  for (const [time, x] of [
    [1, 120],
    [0, 80],
    [0.5, 100],
    [0.25, 90],
    [1, 120],
  ]) {
    const result = await page.evaluate((t) => window.consumer.set({ time: t }), time);
    assert.equal(result.browser, true, "依赖 :file 片段在浏览器返回 true");
    assert.equal(result.scene.nodes[1].content[1].x, x);
    const pixels = await page.evaluate((x) => {
      const ctx = document.querySelector("canvas").getContext("2d");
      return [
        Array.from(ctx.getImageData(x + 2, 64, 1, 1).data),
        Array.from(ctx.getImageData(18, 102, 1, 1).data),
        Array.from(ctx.getImageData(x - 2, 64, 1, 1).data),
      ];
    }, x);
    assert.deepEqual(pixels, [
      [235, 71, 153, 255],
      [102, 102, 102, 255],
      [0, 0, 0, 0],
    ]);
    assert.equal(result.scene.nodes[2].content[0], "polyline");
    assert.equal(result.transforms[2].e, 20 + 10 * time);
    const ribbon = await page.evaluate(
      (offset) => {
        const ctx = document.querySelector("canvas").getContext("2d");
        return [
          Array.from(ctx.getImageData(offset + 10, 140, 1, 1).data),
          Array.from(ctx.getImageData(offset - 5, 140, 1, 1).data),
        ];
      },
      20 + 10 * time,
    );
    assert.deepEqual(
      ribbon,
      [
        [0, 128, 255, 255],
        [0, 0, 0, 0],
      ],
      "统一入口实际绘制变换后的折线，而不只是序列化其数据",
    );
    if ([0, 0.5, 1].includes(time))
      await page.screenshot({ path: join(artifacts, `frame-${time}.png`), fullPage: true });
  }
  for (const id of ["model", "ready", "viewport"]) await page.click(`#${id}`);
  const changed = await page.evaluate(() => window.consumer.snapshot());
  assert.equal(changed.scene.nodes[1].content[1].y, 63);
  assert.equal(changed.scene.nodes[1].content[1].width, 20);
  assert.equal(changed.declarations, 4);
  assert.deepEqual(
    await page.evaluate(() =>
      Array.from(document.querySelector("canvas").getContext("2d").getImageData(138, 64, 1, 1).data),
    ),
    [0, 179, 102, 255],
  );
  await page.click('[data-mode="dual"]');
  await page.click('[data-time="0.5"]');
  const dual = await page.evaluate(() => window.consumer.snapshot());
  assert.equal(dual.mode, "dual");
  assert.equal(dual.scene.nodes.length, 2);
  assert.equal(dual.scene.nodes[1].content[1].x, 112);
  assert.equal(dual.scene.nodes[1].content[1].y, 79);
  assert.deepEqual(
    await page.evaluate(() =>
      Array.from(document.querySelector("canvas").getContext("2d").getImageData(114, 81, 1, 1).data),
    ),
    [0, 179, 102, 255],
  );
  await page.screenshot({ path: join(artifacts, "dual-frame-0.5.png"), fullPage: true });
  await page.click('[data-mode="alpha"]');
  for (const time of [1, 0, 0.5, 0.25, 1]) {
    await page.click(`[data-time="${time}"]`);
    const alpha = await page.evaluate(() => window.consumer.snapshot());
    assert.equal(alpha.mode, "alpha");
    assert.equal(alpha.scene.nodes[1].content[1].fill.a, time * time * (3 - 2 * time));
    const pixelAlpha = await page.evaluate(
      () => document.querySelector("canvas").getContext("2d").getImageData(82, 65, 1, 1).data[3],
    );
    assert.equal(pixelAlpha, Math.round(255 * time * time * (3 - 2 * time)));
    if (time === 0.5) await page.screenshot({ path: join(artifacts, "alpha-frame-0.5.png"), fullPage: true });
  }
  await page.click('[data-mode="color"]');
  for (const time of [1, 0, 0.5, 0.25, 1]) {
    await page.click(`[data-time="${time}"]`);
    const frame = await page.evaluate(() => window.consumer.snapshot());
    assert.equal(frame.mode, "color");
    const ratio = time * time * (3 - 2 * time); // 此时既有资源开关为 ready。
    const encode = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
    const expected = [ratio, 1 - ratio, 0.25 + 0.5 * ratio].map((v) => Math.round(255 * encode(v))).concat(255);
    assert.deepEqual(
      await page.evaluate(
        (time) => [
          ...document
            .querySelector("canvas")
            .getContext("2d")
            .getImageData(82 + 40 * time, 65, 1, 1).data,
        ],
        time,
      ),
      expected,
    );
    if (time === 0.5) await page.screenshot({ path: join(artifacts, "color-frame-0.5.png"), fullPage: true });
  }
  const sameTime = await page.evaluate(() => window.consumer.set({ time: 0.25, ready: false }));
  assert.ok(Math.abs(sameTime.scene.nodes[1].content[1].fill.r - (1.055 * 0.25 ** (1 / 2.4) - 0.055)) < 1e-12);
  await page.click('[data-mode="transform"]');
  const standardTransformBrowser = [];
  let transformInput = { model: 40, ready: false, viewport: 100 };
  for (const [index, request] of [
    ...[1, 0, 0.5, 0.25, 1].map((time) => ({ time })),
    { time: 0.25, model: 41 },
    { time: 0.25, ready: true },
    { time: 0.25, viewport: 200 },
  ].entries()) {
    const time = request.time;
    transformInput = { ...transformInput, ...request };
    await page.evaluate((input) => window.consumer.set(input), transformInput);
    const comparison = await page.evaluate(({ time, model, ready, viewport }) => {
      const actual = document.querySelector("canvas"),
        reference = document.createElement("canvas");
      reference.width = 320;
      reference.height = 180;
      const context = reference.getContext("2d");
      context.fillStyle = "rgb(102,102,102)";
      context.fillRect(16, 100, 288, 12);
      const t = Math.max(0, Math.min(1, time)),
        s = t * t * (3 - 2 * t),
        scale = 0.7 + 0.35 * s;
      context.translate(32 * s, -12 * s);
      const px = 120 + viewport / 20,
        py = 44 + model;
      context.translate(px, py);
      context.rotate(-0.4 + 0.8 * s);
      context.scale(scale, scale);
      context.translate(-px, -py);
      context.fillStyle = ready ? "rgb(0,179,102)" : "rgb(235,71,153)";
      context.fillRect(80, 22 + model, 80 + viewport / 10, 44);
      const a = actual.getContext("2d").getImageData(0, 0, 320, 180).data,
        b = reference.getContext("2d").getImageData(0, 0, 320, 180).data;
      let differences = 0,
        maximum = 0;
      for (let i = 0; i < a.length; i++) {
        differences += a[i] !== b[i];
        maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
      }
      return {
        differences,
        maximum,
        actual: actual.toDataURL(),
        expected: reference.toDataURL(),
        state: window.consumer.snapshot(),
      };
    }, transformInput);
    for (const name of ["actual", "expected"])
      await writeFile(
        join(artifacts, `transform-${index}-${name}.png`),
        Buffer.from(comparison[name].split(",")[1], "base64"),
      );
    assert.equal(comparison.state.mode, "transform");
    assert.equal(
      comparison.differences,
      0,
      JSON.stringify({ time, differences: comparison.differences, maximum: comparison.maximum }),
    );
    standardTransformBrowser.push({
      ...transformInput,
      differences: comparison.differences,
      maximum: comparison.maximum,
      declarations: comparison.state.declarations,
      builds: comparison.state.builds,
    });
    assert.equal(comparison.state.declarations, standardTransformBrowser[0].declarations + Math.max(0, index - 4));
    if ([0, 0.5, 1].includes(time))
      await page.screenshot({ path: join(artifacts, `transform-${time}-ui.png`), fullPage: true });
  }
  await page.click('[data-mode="mirror"]');
  for (const [time, x] of [
    [1, 120],
    [1.5, 100],
    [2, 80],
    [0.5, 100],
  ]) {
    await page.click(`[data-time="${time}"]`);
    const mirror = await page.evaluate(() => window.consumer.snapshot());
    assert.equal(mirror.mode, "mirror");
    assert.equal(mirror.scene.nodes[1].content[1].x, x);
  }
  await page.screenshot({ path: join(artifacts, "mirror-return-0.5.png"), fullPage: true });
  const layeredCanvas = await verifyLayeredCanvasConsumer(page, artifacts);
  await page.click('[data-mode="mixed"]');
  assert.equal(await page.evaluate(() => window.consumer.snapshot().scene.nodes[2].content[0]), "polyline");
  await page.evaluate(async () => {
    await window.consumer.setMode("presence");
    window.consumer.set({ time: 0 });
  });
  assert.deepEqual(
    (await page.evaluate(() => window.consumer.setPresence("reordered"))).samples.map((item) => item.entry.node.key),
    ["b", "a"],
  );
  await page.evaluate(() => window.consumer.setPresence("without-a"));
  const presenceHalf = await page.evaluate(() => window.consumer.set({ time: 0.5 }));
  const exitingA = presenceHalf.samples.find((item) => item.entry.node.key === "a");
  assert.equal(exitingA.alpha, 0.5);
  assert.equal(exitingA.interactive, false);
  assert.equal(presenceHalf.needsFrame, true);
  const presencePixel = await page.evaluate(() =>
    Array.from(document.querySelector("canvas").getContext("2d").getImageData(80, 60, 1, 1).data),
  );
  assert.ok(presencePixel[3] >= 127 && presencePixel[3] <= 128, "退出中间帧必须绘制半透明卡片");
  await page.screenshot({ path: join(artifacts, "presence-exit-0.5.png"), fullPage: true });
  await page.evaluate(() => window.consumer.setPresence("full"));
  const reentered = await page.evaluate(() => window.consumer.set({ time: 0.75 }));
  assert.ok(reentered.samples.find((item) => item.entry.node.key === "a").alpha > 0.5);
  await page.evaluate(() => {
    window.consumer.set({ time: 1.5 });
    window.consumer.setPresence("settle");
    window.consumer.set({ time: 2 });
    window.consumer.setPresence("without-a");
    window.consumer.set({ time: 3 });
  });
  const presenceSettled = await page.evaluate(() => window.consumer.setPresence("settle"));
  assert.deepEqual(
    presenceSettled.released.map((entry) => entry.node.key),
    ["a"],
  );
  assert.equal(presenceSettled.needsFrame, false);
  assert.equal(
    await page.evaluate(() => document.querySelector("canvas").getContext("2d").getImageData(80, 60, 1, 1).data[3]),
    0,
    "显式结算后退出卡片必须从画面消失",
  );
  await page.screenshot({ path: join(artifacts, "presence-settled.png"), fullPage: true });
  await page.click('[data-mode="instances"]');
  const instancePage = await page.evaluate(() => window.consumer.snapshot());
  assert.equal(instancePage.mode, "instances");
  assert.deepEqual(instancePage.source, { count: 10000, positionBytes: 80000, version: 2, copiedBytes: 8, live: 1 });
  assert.deepEqual(instancePage.metrics, {
    "boundary-calls": 1,
    "canvas-calls": 10000,
    instances: 10000,
    "position-bytes-read": 80000,
  });
  assert.equal(await page.locator('[data-time="0.5"]').isDisabled(), false);
  await page.click('[data-time="1"]');
  const movedInstance = await page.evaluate(() => window.consumer.snapshot());
  assert.equal(movedInstance.source.version, 3);
  assert.equal(movedInstance.source.copiedBytes, 8);
  assert.equal(movedInstance.source.live, 1);
  const instancePixels = await page.evaluate(() => {
    const context = document.querySelector("canvas").getContext("2d");
    return [
      context.getImageData(1, 1, 1, 1).data[3],
      context.getImageData(9, 11, 1, 1).data[3],
      context.getImageData(319, 179, 1, 1).data[3],
    ];
  });
  assert.deepEqual(instancePixels, [255, 255, 0], "10k 公共实例源更新必须真正改变可见画面");
  await page.screenshot({ path: join(artifacts, "instances-10k.png"), fullPage: true });
  const visibleGpu = await page.evaluate(() => window.consumer.setMode("instances-gpu"));
  assert.equal(await page.locator("canvas").count(), 1, "后端切换后仍是一整页的单一 Canvas 舞台");
  assert.equal(visibleGpu.mode, "instances-gpu", "GPU 不可用时保留用户选择，并显示 Canvas 回退");
  if (visibleGpu.recovery.phase[0] === "ready") {
    assert.equal(visibleGpu.metrics["upload-bytes"], 80000);
    assert.equal(visibleGpu.gpuResources, 1);
    const reusedGpu = await page.evaluate(() => window.consumer.set({ time: 1 }));
    assert.equal(reusedGpu.metrics["upload-bytes"], 0, "显式重复绘制才应返回零上传，不能覆盖首次安装计数");
    const previousGeneration = visibleGpu.recovery.generation;
    const changedGpu = await page.evaluate(() => window.consumer.set({ time: 0 }));
    assert.equal(changedGpu.metrics["upload-bytes"], 8);
    assert.equal(changedGpu.source.live, 1);
    const recoveredGpu = await page.evaluate(async () => {
      await window.consumer.simulateGpuLoss("isolated-consumer-loss");
      return window.consumer.snapshot();
    });
    assert.equal(recoveredGpu.mode, "instances-gpu");
    assert.equal(recoveredGpu.recovery.phase[0], "ready");
    assert.equal(recoveredGpu.recovery.generation, previousGeneration + 1);
    assert.equal(recoveredGpu.recovery["resource-version"], changedGpu.source.version);
    assert.equal(recoveredGpu.gpuResources, 1, "device loss 重建后只保留一代 GPU 资源");
    await page.screenshot({ path: join(artifacts, "instances-10k-gpu.png"), fullPage: true });
  } else {
    assert.ok(["fallback", "failed"].includes(visibleGpu.recovery.phase[0]));
    assert.equal(visibleGpu.gpuResources, 0);
    assert.notEqual(await page.locator("#gpu-note").textContent(), "", "GPU 不可用时应可见地回退 Canvas");
  }
  await page.evaluate(() => window.consumer.setMode("instances"));
  await page.check("#independent");
  const independentFrames = [];
  for (const time of [1, 0, 0.5, 0.25, 1]) {
    const state = await page.evaluate((time) => window.consumer.set({ time }), time);
    assert.equal(state.pattern, "independent");
    assert.equal(state.source.copiedBytes, 80000);
    assert.equal(state.source.live, 1);
    assert.equal(state.metrics["canvas-calls"], 10000);
    independentFrames.push({ time, version: state.source.version });
  }
  const independentPixels = await page.evaluate(() => {
    const context = document.querySelector("canvas").getContext("2d");
    return [context.getImageData(8, 10, 1, 1).data[3], context.getImageData(9, 8, 1, 1).data[3]];
  });
  assert.deepEqual(independentPixels, [0, 255], "独立模式终点必须清除原坐标并绘制新坐标，不只更新计数");
  await page.screenshot({ path: join(artifacts, "independent-instances-canvas.png"), fullPage: true });
  const independentGpu = await page.evaluate(() => window.consumer.setMode("instances-gpu"));
  if (independentGpu.recovery.phase[0] === "ready") {
    assert.equal(independentGpu.metrics["upload-bytes"], 80000);
    assert.equal((await page.evaluate(() => window.consumer.set({ time: 1 }))).metrics["upload-bytes"], 0);
    assert.equal((await page.evaluate(() => window.consumer.set({ time: 0.5 }))).metrics["upload-bytes"], 80000);
    await page.screenshot({ path: join(artifacts, "independent-instances-gpu.png"), fullPage: true });
  }
  const scalarGpu = await page.evaluate(() => window.consumer.setMode("instances-scalar"));
  if (scalarGpu.recovery.phase[0] === "ready") {
    assert.equal(scalarGpu.metrics["cold-record-bytes"], 640000);
    assert.equal(scalarGpu.metrics["cold-parameter-bytes"], 10000 * (512 + 2 * 32));
    for (const time of [1, 0, 0.5, 0.25, 1]) {
      const state = await page.evaluate((time) => window.consumer.set({ time }), time);
      assert.equal(state.source.copiedBytes, 0);
      assert.equal(state.metrics["upload-bytes"], 0);
      assert.equal(state.metrics["parameter-bytes"], 0);
      assert.equal(state.metrics["uniform-bytes"], 16);
    }
    const beforeGeneration = scalarGpu.recovery.generation;
    await page.evaluate(() => window.consumer.simulateGpuLoss("scalar recovery test"));
    await page.waitForFunction(
      (generation) =>
        window.consumer.snapshot().recovery.phase[0] === "ready" &&
        window.consumer.snapshot().recovery.generation > generation,
      beforeGeneration,
    );
    const recovered = await page.evaluate(() => window.consumer.snapshot());
    assert.equal(recovered.gpuResources, 1);
    assert.equal(recovered.metrics["cold-record-bytes"], 640000);
    await page.screenshot({ path: join(artifacts, "independent-instances-scalar.png"), fullPage: true });
  } else {
    assert.equal(scalarGpu.metrics["canvas-calls"], 10000);
    assert.notEqual(await page.locator("#gpu-note").textContent(), "");
  }
  await page.evaluate(() => window.consumer.setMode("instances"));
  await page.evaluate(() => window.consumer.setInstancePattern(false));
  await page.evaluate(() => window.consumer.setMode("mixed"));
  assert.equal(await page.locator("canvas").count(), 1);
  const gpuBrowser = (hardwareEvidence.gpuBrowser = await verifyGpuConsumerBrowser(page, artifacts));
  const gpuDualBrowser = (hardwareEvidence.gpuDualBrowser = await verifyGpuConsumerBrowser(page, artifacts, true));
  const gpuInstancesBrowser = (hardwareEvidence.gpuInstancesBrowser = await verifyGpuInstancesConsumerBrowser(
    page,
    artifacts,
  ));
  const independentGpuBrowser = await verifyIndependentGpuConsumerBrowser(page, artifacts);
  hardwareEvidence.independentInstances = { browser: independentGpuBrowser };
  const transformGpuBrowser = (hardwareEvidence.transformGpuBrowser = await verifyTransformGpuConsumerBrowser(
    page,
    artifacts,
  ));
  if (process.env.QUAMOLIT_CONSUMER_REQUIRE_GPU === "1") {
    assert.equal(
      transformGpuBrowser.result,
      "PASS",
      `要求TRS真实GPU，但专项未运行：${JSON.stringify(transformGpuBrowser)}`,
    );
    assert.equal(gpuBrowser.result, "PASS", `要求真实 GPU，但专项未运行：${JSON.stringify(gpuBrowser)}`);
    assert.equal(gpuDualBrowser.result, "PASS", `要求双轴真实 GPU，但专项未运行：${JSON.stringify(gpuDualBrowser)}`);
    assert.equal(
      independentGpuBrowser.result,
      "PASS",
      `要求独立动画真实 GPU，但专项未运行：${JSON.stringify(independentGpuBrowser)}`,
    );
    assert.equal(
      gpuInstancesBrowser.result,
      "PASS",
      `要求 10k 实例真实 GPU，但专项未运行：${JSON.stringify(gpuInstancesBrowser)}`,
    );
  }
  layeredCanvas.fullscreen = [];
  for (const dpr of [1, 2]) {
    const stage = await browser.newPage({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: dpr });
    const output = join(artifacts, `layered-fullscreen-dpr${dpr}`);
    await mkdir(output, { recursive: true });
    stage.on("pageerror", (error) => errors.push(error.message));
    stage.on("requestfailed", (request) => errors.push(`${request.url()} ${request.failure()?.errorText}`));
    stage.on("request", (request) => requests.push(request.url()));
    try {
      await stage.goto(`${url}?motion=layered`);
      await stage.waitForFunction(() => window.consumer);
      const result = await verifyLayeredCanvasConsumer(stage, output);
      assert.equal(result.frames[0].width, 1000 * dpr);
      assert.equal(result.frames[0].height, 900 * dpr);
      layeredCanvas.fullscreen.push({ dpr, ...result });
    } finally {
      await stage.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.ok(requests.every((url) => !/test\/host|quamolit\.test|js-ffi-assets|source-retired/.test(url)));
  const benchmark =
    process.env.QUAMOLIT_CONSUMER_BENCH === "1"
      ? await runConsumerBench(browser, url, artifacts, {
          candidate,
          harness,
          calcit: run("calcit", ["-v"], runtime).trim(),
        })
      : null;
  const report = {
    result: "PASS",
    candidate,
    harness,
    temporary,
    resolvedModule,
    modules: [...modules].sort(),
    counts,
    standardTransformBrowser,
    fontCounts,
    fontBrowser,
    curveCounts,
    curveBrowser,
    layeredCanvas,
    instancesCounts,
    independentInstances: {
      frames: independentFrames,
      gpu: independentGpu.recovery.phase[0] === "ready" ? "PASS" : "SKIP",
      scalar: scalarGpu.recovery.phase[0] === "ready" ? "PASS" : "SKIP",
      counts: independentGpuCounts,
      browser: independentGpuBrowser,
      scope: "同源 GPU 两路径固定完整帧及 Canvas 整数端点；Canvas 中间帧待 #144 合同，未验收正式性能",
    },
    presenceCounts,
    recoveryCounts,
    gpuCounts,
    gpuDualCounts,
    gpuBrowser,
    gpuDualBrowser,
    gpuInstancesBrowser,
    transformGpuBrowser,
    benchmark,
    ffiRecompile,
    negativeControl: [
      "停止 CPU 时间采样被断言检出",
      "下游曲线命中失效被断言检出；空绘制与独立参考不同",
      "停止 GPU uniform 写入被断言检出",
      "停止双轴 CPU 参考更新被断言检出",
      "停止 alpha CPU 参考更新被断言检出",
      "伪造实例计数被断言检出",
      "实例命中始终返回none被断言检出",
      "跳过下游Calcit实例逻辑捕获/提交协调被断言检出",
      "停止 Presence 资源同步被断言检出",
      "停止 device loss 转移被断言检出",
    ],
    browser: await browser.version(),
    node: process.version,
    calcit: run("calcit", ["-v"], runtime).trim(),
    times: [1, 0, 0.5, 0.25, 1],
    sameTimeInvalidations: ["model", "resources", "viewport"],
    requests,
    limitations: [
      "GPU 硬件结果独立见 gpuBrowser/gpuInstancesBrowser；设备 mock 不是硬件证据",
      "已验证逻辑生命周期、真实实例表释放和 device loss 后同版本重建；尚未验证动态实例端到端性能",
      "模块缓存可复用；消费者目录和运行产物目录独立",
      "JS-only 显式重编译已验证 :file 与 :inline；watch/热更新未验证",
    ],
  };
  await writeFile(join(artifacts, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        result: "PASS",
        candidate,
        counts,
        standardTransformBrowser,
        instancesCounts,
        presenceCounts,
        recoveryCounts,
        gpuCounts,
        gpuBrowser,
        gpuDualBrowser,
        gpuInstancesBrowser,
        transformGpuBrowser,
        modules: modules.size,
        artifacts,
        runtime,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify({ result: "FAIL", candidate, temporary, error: error.stack, ...hardwareEvidence }, null, 2),
  );
  if (page) await page.screenshot({ path: join(artifacts, "failure.png"), fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await writeFile(join(artifacts, "commands.json"), JSON.stringify(log, null, 2));
  console.log(`独立消费者保留在 ${temporary}，便于检查或复现。`);
}
