import { expect, test } from "@playwright/test";

async function ready(page) {
  await page.goto("http://127.0.0.1:5180/test/scene-pointer-browser.html");
  await expect(page.locator("#pointer-surface")).toHaveAttribute("data-ready", "true");
}

for (const dpr of [1, 2])
  test(`圆弧目标：DPR ${dpr} 拒绝空心/缺口，原生捕获与禁用提交释放`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: dpr });
    const page = await context.newPage();
    try {
      await ready(page);
      await page.evaluate(async () => {
        const core = await import("/target/js/scene-pointer-browser/calcit.core.mjs");
        const ir = await import("/target/js/scene-pointer-browser/quamolit.scene-ir.mjs");
        const hit = await import("/target/js/scene-pointer-browser/quamolit.scene-hit.mjs");
        const fixture = await import("/target/js/scene-pointer-browser/quamolit.test.scene-hit-fixture.mjs");
        const bridge = await import("/target/js/scene-pointer-browser/quamolit.test.scene-pointer-browser-fixture.mjs");
        const tags = core.init_tags([
          "id",
          "parent",
          "key",
          "bindings",
          "interaction",
          "content",
          "nodes",
          "group",
          "transform",
          "clip",
          "opacity",
          "none",
          "target",
          "disabled",
        ]);
        const record = (type, fields) =>
          core._$n__PCT__$M_(type, ...Object.entries(fields).flatMap(([k, v]) => [tags[k], v]));
        const root = record(ir.SceneNode, {
          id: "root",
          parent: "",
          key: "root",
          bindings: core.arrayToList([]),
          interaction: core._PCT__$o__$o_(ir.SceneInteraction, tags.none),
          content: core._PCT__$o__$o_(
            ir.SceneContent,
            tags.group,
            record(ir.GroupNode, {
              transform: hit.matrix(1, 0, 0, 1, 80, 40),
              clip: core._PCT__$o__$o_(ir.ClipSpec, tags.none),
              opacity: 1,
            }),
          ),
        });
        const leaf = record(ir.SceneNode, {
          id: "arc",
          parent: "root",
          key: "arc",
          bindings: core.arrayToList([]),
          interaction: core._PCT__$o__$o_(ir.SceneInteraction, tags.target, "arc-action"),
          content: fixture.arc_content(0, Math.PI / 2, false, 4),
        });
        // Replace the fixture surface, not its existing listeners or production code.
        const old = document.querySelector("#pointer-surface"),
          canvas = old.cloneNode(false);
        old.replaceWith(canvas);
        const plan = hit.compile_hit_plan(record(ir.SceneDocument, { nodes: core.arrayToList([root, leaf]) }));
        const disabled = hit.compile_hit_plan(
          record(ir.SceneDocument, {
            nodes: core.arrayToList([
              root,
              Object.freeze({
                ...leaf,
                interaction: core._PCT__$o__$o_(ir.SceneInteraction, tags.disabled),
              }),
            ]),
          }),
        );
        const commit = bridge.install_browser_plan_$x_(canvas, plan);
        document.querySelector("#status").onclick = () => commit(disabled);
      });
      const canvas = page.locator("#pointer-surface"),
        bounds = await canvas.boundingBox();
      await page.mouse.move(bounds.x + 80, bounds.y + 40);
      await expect(canvas).toHaveAttribute("data-target", "");
      await page.mouse.move(bounds.x + 60, bounds.y + 40);
      await expect(canvas).toHaveAttribute("data-target", "");
      await page.mouse.move(bounds.x + 100, bounds.y + 40);
      await page.mouse.down();
      await expect(canvas).toHaveAttribute("data-target", "arc-action");
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
      await page.mouse.move(600, 350);
      await expect(canvas).toHaveAttribute("data-captured", "true");
      await expect(canvas).toHaveAttribute("data-target", "arc-action");
      await page.locator("#status").evaluate((node) => node.click());
      await expect(canvas).toHaveAttribute("data-commit-released", "true");
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
      await page.locator("#status").evaluate((node) => node.click());
      await expect(canvas).toHaveAttribute("data-commit-released", "false");
      await page.mouse.up();
    } finally {
      await context.close();
    }
  });

for (const dpr of [1, 2])
  test(`DPR ${dpr}：resize 与嵌套退出同时发生，立即释放并在重入后恢复`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: dpr });
    const page = await context.newPage();
    try {
      await ready(page);
      const canvas = page.locator("#pointer-surface"),
        initial = await canvas.boundingBox();
      await canvas.evaluate((node) => {
        const release = node.releasePointerCapture.bind(node);
        node.dataset.nativeReleases = "0";
        node.releasePointerCapture = (id) => {
          node.dataset.nativeReleases = String(Number(node.dataset.nativeReleases) + 1);
          release(id);
        };
      });
      await page.mouse.move(initial.x + 20, initial.y + 20);
      await page.mouse.down();
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
      await canvas.evaluate((node) => {
        node.style.marginLeft = "180px";
        node.style.marginTop = "90px";
        node.style.width = "260px";
        node.style.height = "140px";
        window.dispatchEvent(new Event("quamolit-subtree-exit"));
      });
      await expect(canvas).toHaveAttribute("data-subtree-disabled", "true");
      await expect(canvas).toHaveAttribute("data-exit-released", "true");
      await expect(canvas).toHaveAttribute("data-capture-cleared", "true");
      await expect(canvas).toHaveAttribute("data-candidates", "1");
      await expect(canvas).toHaveAttribute("data-native-releases", "1");
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
      const resized = await canvas.boundingBox();
      await canvas.dispatchEvent("pointermove", { pointerId: 2, clientX: resized.x + 20, clientY: resized.y + 20 });
      await expect(canvas).toHaveAttribute("data-target", "");
      await canvas.dispatchEvent("pointermove", { pointerId: 2, clientX: resized.x + 220, clientY: resized.y + 20 });
      await expect(canvas).toHaveAttribute("data-target", "outside-action");
      await page.evaluate(() => window.dispatchEvent(new Event("quamolit-subtree-exit")));
      await expect(canvas).toHaveAttribute("data-exit-released", "false");
      await expect(canvas).toHaveAttribute("data-native-releases", "1");
      await page.mouse.up();
      await page.evaluate(() => window.dispatchEvent(new Event("quamolit-subtree-enter")));
      await expect(canvas).toHaveAttribute("data-candidates", "3");
      await page.mouse.move(resized.x + 20, resized.y + 20);
      await page.mouse.down();
      await expect(canvas).toHaveAttribute("data-target", "a-action");
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
      await page.mouse.up();
      await expect(canvas).toHaveAttribute("data-native-releases", "2");
      expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
    } finally {
      await context.close();
    }
  });

for (const dpr of [1, 2])
  for (const action of ["exit", "unload"])
    test(`实例逻辑捕获：DPR ${dpr} 换版本保留，resize 同次提交 ${action} 立即释放`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: dpr });
      const page = await context.newPage();
      try {
        await page.goto("http://127.0.0.1:5180/test/scene-pointer-browser.html?instances=1");
        const canvas = page.locator("#pointer-surface");
        await expect(canvas).toHaveAttribute("data-ready", "true");
        await canvas.evaluate((node) => {
          node.nativeReleases = 0;
          const release = node.releasePointerCapture.bind(node);
          node.releasePointerCapture = (id) => {
            node.nativeReleases++;
            release(id);
          };
        });
        const box = await canvas.boundingBox();
        await page.mouse.move(box.x + 80, box.y + 130);
        await page.mouse.down();
        await expect(canvas).toHaveAttribute("data-target", "dots-action");
        await expect(canvas).toHaveAttribute("data-hit-index", "1");
        expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
        // 编程触发提交，不能先 mouseup 再声称是退出清理了捕获。
        await page.locator("#instance-version").evaluate((node) => node.click());
        await expect(canvas).toHaveAttribute("data-commit-released", "false");
        expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
        await canvas.dispatchEvent("pointermove", { pointerId: 2, clientX: box.x + 80, clientY: box.y + 130 });
        await expect(canvas).toHaveAttribute("data-target", "");
        await expect(canvas).toHaveAttribute("data-captured", "false");
        await page.mouse.move(box.x + box.width + 100, box.y + box.height + 100);
        await expect(canvas).toHaveAttribute("data-target", "dots-action");
        await expect(canvas).toHaveAttribute("data-captured", "true");
        // resize 和 Scene 退出/卸载在同一个页面任务内提交。
        await canvas.evaluate((node, nextAction) => {
          node.style.marginLeft = "180px";
          node.style.marginTop = "80px";
          node.style.width = "280px";
          node.style.height = "210px";
          document.querySelector(`#instance-${nextAction}`).click();
        }, action);
        await expect(canvas).toHaveAttribute("data-commit-released", "true");
        await expect(canvas).toHaveAttribute("data-capture-cleared", "true");
        await expect(canvas).toHaveAttribute("data-candidates", "0");
        expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
        expect(await canvas.evaluate((node) => node.nativeReleases)).toBe(1);
        await page.locator(`#instance-${action}`).evaluate((node) => node.click());
        await expect(canvas).toHaveAttribute("data-commit-released", "false");
        expect(await canvas.evaluate((node) => node.nativeReleases)).toBe(1);
        await page.mouse.up();
        await page.locator("#instance-restore").evaluate((node) => node.click());
        const restored = await canvas.boundingBox();
        await page.mouse.move(restored.x + 80, restored.y + 130);
        await page.mouse.down();
        await expect(canvas).toHaveAttribute("data-target", "dots-action");
        expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
        await page.mouse.up();
        expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
        expect(await canvas.evaluate((node) => node.nativeReleases)).toBe(2);
      } finally {
        await context.close();
      }
    });

test("真实 PointerEvent 在画布外继续投递并恰好释放一次", async ({ page }) => {
  await ready(page);
  const canvas = page.locator("#pointer-surface");
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await expect(canvas).toHaveAttribute("data-target", "a-action");
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);

  await page.mouse.move(box.x + box.width + 120, box.y + box.height + 80);
  await expect(canvas).toHaveAttribute("data-target", "a-action");
  await expect(canvas).toHaveAttribute("data-captured", "true");

  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-released", "true");
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
});

test("DPR 2 仍使用 CSS px，并在 pointercancel 后清除原生捕获", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  try {
    await ready(page);
    const canvas = page.locator("#pointer-surface");
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.move(box.x + 120, box.y + 20);
    await expect(canvas).toHaveAttribute("data-target", "b-action");
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
    await canvas.dispatchEvent("pointercancel", { pointerId: 1, clientX: box.x + 20, clientY: box.y + 20 });
    await expect(canvas).toHaveAttribute("data-released", "true");
    expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
    await page.mouse.up();
  } finally {
    await context.close();
  }
});

test("lostpointercapture 只清理匹配的逻辑所有者", async ({ page }) => {
  await ready(page);
  const canvas = page.locator("#pointer-surface");
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await canvas.evaluate((node) => node.releasePointerCapture(1));
  // Chromium headless does not consistently schedule lostpointercapture after an explicit
  // release until another native pointer task; dispatch the platform event deterministically.
  await canvas.dispatchEvent("lostpointercapture", { pointerId: 1 });
  await expect(canvas).toHaveAttribute("data-lost", "true");
  await expect(canvas).toHaveAttribute("data-lost-released", "true");
  await expect(canvas).toHaveAttribute("data-capture-cleared", "true");
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);

  await canvas.dispatchEvent("pointermove", {
    pointerId: 1,
    clientX: box.x + box.width + 80,
    clientY: box.y + box.height + 80,
  });
  await expect(canvas).toHaveAttribute("data-target", "");
  await expect(canvas).toHaveAttribute("data-captured", "false");
  await page.mouse.up();
});

test("窗口失焦主动释放 DOM capture 并清理纯状态", async ({ page }) => {
  await ready(page);
  const canvas = page.locator("#pointer-surface");
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(canvas).toHaveAttribute("data-blurred", "true");
  await expect(canvas).toHaveAttribute("data-blur-released", "true");
  await expect(canvas).toHaveAttribute("data-capture-cleared", "true");
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
  await page.mouse.up();
});

test("拖拽中 surface 移动和 resize 后每个事件重新读取 CSS 边界", async ({ page }) => {
  await ready(page);
  const canvas = page.locator("#pointer-surface");
  const initial = await canvas.boundingBox();
  expect(initial).not.toBeNull();

  await page.mouse.move(initial.x + 20, initial.y + 20);
  await page.mouse.down();
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(true);

  await canvas.evaluate((node) => {
    node.style.marginLeft = "180px";
    node.style.marginTop = "90px";
    node.style.width = "260px";
    node.style.height = "140px";
  });
  const resized = await canvas.boundingBox();
  expect(resized).toMatchObject({ x: 180, y: 90, width: 260, height: 140 });

  await canvas.dispatchEvent("pointermove", {
    pointerId: 2,
    clientX: resized.x + 120,
    clientY: resized.y + 20,
  });
  await expect(canvas).toHaveAttribute("data-target", "b-action");
  await expect(canvas).toHaveAttribute("data-captured", "false");

  await page.mouse.move(resized.x + resized.width + 80, resized.y + resized.height + 80);
  await expect(canvas).toHaveAttribute("data-target", "a-action");
  await expect(canvas).toHaveAttribute("data-captured", "true");
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-released", "true");
  expect(await canvas.evaluate((node) => node.hasPointerCapture(1))).toBe(false);
});
