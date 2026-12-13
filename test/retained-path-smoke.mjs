import assert from "node:assert/strict";
import { test } from "node:test";
import * as core from "../target/js/binary-tree/calcit.core.mjs";
import * as tree from "../target/js/binary-tree/quamolit.examples.binary-tree.mjs";
import * as retained from "../target/js/binary-tree/quamolit.retained-path.mjs";
import * as fixture from "../target/js/binary-tree/quamolit.test.frame-fixture.mjs";
const plain = core.to_js_data;

test("1000 帧保持静态 Scene、拓扑和局部几何身份，对照全量树的全部顶点", () => {
  const initial = fixture.counted_tree_plan(0, 5);
  const scene = initial.scene,
    props = initial.props;
  const local = plain(scene).nodes;
  const nodes = scene.nodes,
    geometry = nodes[0].content.fields[0];
  for (let i = 0; i < 63; i++) assert.equal(nodes[i].content.fields[0], geometry);
  let plan = initial;
  for (let i = 0; i < 1000; i++) {
    const time = ((i % 2 ? -1 : 1) * (i + 1)) / 31;
    plan = retained.sample_plan_at(plan, time);
    assert.equal(plan.scene, scene);
    assert.equal(plan.props, props);
    const transforms = plain(plan.transforms);
    const reference = plain(tree.scene_at(time, 5)).nodes;
    local.forEach((node, j) => {
      const m = transforms[j],
        path = node.content[1],
        expected = reference[j].content[1];
      assert.equal(node.id, reference[j].id);
      path.points.forEach((p, k) => {
        assert.ok(Math.abs(m.a * p.x + m.c * p.y + m.e - expected.points[k].x) < 1e-9);
        assert.ok(Math.abs(m.b * p.x + m.d * p.y + m.f - expected.points[k].y) < 1e-9);
      });
      assert.ok(Math.abs(path.width * Math.hypot(m.a, m.b) - expected.width) < 1e-10);
    });
  }
  assert.equal(fixture.path_sample_calls(), 1000);
  assert.equal(plan.samples, 1001);
  const repeated = retained.sample_plan_at(plan, -1000 / 31);
  assert.equal(repeated.transforms, plan.transforms);
  assert.equal(fixture.path_sample_calls(), 1000);
  assert.equal(repeated.skipped, 1);
  const rebuilt = tree.build_plan(-1000 / 31, 3);
  assert.equal(plain(rebuilt.scene).nodes.length, 15);
  assert.notEqual(rebuilt.scene, scene);
});

test("采样失败不污染旧计划，变换数量和有限性受检", () => {
  const plan = tree.build_plan(0, 0);
  const before = plain(plan.transforms);
  for (const time of [NaN, Infinity]) assert.throws(() => retained.sample_plan_at(plan, time), /invalid-path-time/);
  const emptyPlan = fixture.constant_path_sample_plan(plan, []);
  assert.throws(() => retained.sample_plan_at(emptyPlan, 1), /invalid-path-transforms/);
  const invalid = Object.freeze({ ...plan.transforms[0], a: NaN });
  const invalidPlan = fixture.constant_path_sample_plan(plan, [invalid]);
  assert.throws(() => retained.sample_plan_at(invalidPlan, 1), /invalid-path-transforms/);
  assert.deepEqual(plain(plan.transforms), before);
  for (const depth of [-1, 9, 1.5]) assert.throws(() => tree.build_plan(0, depth));
});
