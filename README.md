# Quamolit / Calcit 声明式动画

用 Calcit 声明组件，以显式 Model 和时间生成动画帧。应用决定动画意图，框架负责执行与绘制；没有历史依赖的动画可以直接 seek、倒放和截图，有历史的模拟另走固定 tick。

## 从哪里开始

- **看效果**：`yarn demo` 打开[统一导航](demos/README.md)。原有动画与图表 UI 作品使用全屏 Canvas、可收起 DOM 浮层；[恢复清单](docs/demo-restoration.md)说明原有11个示例的验收边界。
- **写动画**：稳定 alpha 入口目前只有 [`quamolit.ui-motion`](docs/ui-motion-components.md)。下面的代码可直接执行，不是拟议 API。
- **多态组件与状态槽（实验）**：`quamolit.hooks` 提供 `QuamolitPlugin`（`.ui` 统一投影）、`DrawableTransformable`（在 `Shape` 上提供不可变链式变换 `.at` / `.with-alpha` / `.with-rotation` / `.with-scale`，可直接用 `->` 组合），以及面向组件状态树的类型化 `QuamolitStateSlot<S>`（`.get` / `.cursor` / `.set!` / `.update!` / `.reset!`）、`use-toggle`、`use-number`、`bind-states-op` 与 `dispatch-state!`。
- **声明和绘制组件**：[独立 Calcit 消费者](examples/retained-consumer/README.md)贯通安装、组件、可控时间、Canvas 与受限 WebGPU。它仍使用实验 API，不代表完整渲染面已稳定。
- **迁移旧项目**：[API 清单与迁移合同](docs/api-contract.md)区分稳定、实验、旧入口和内部实现。旧 `paint` / `tick-tree` 的迁移说明集中在那里；不再以旧 DSL 作为首页教程，历史示例仍可查 Git 历史，旧实现不在本轮删除。

实验 Scene 已提供[原生圆弧](docs/scene-ir-core.md#原生圆弧212)：Calcit 描述弧度、方向、圆头与描边，Canvas 直接绘制，无应用侧折线离散。原生绘制已发布于 alpha.4；main 另已支持纯 Calcit 弧命中、保留 alpha 绑定与 Presence 出入，后者尚未发布新 tag。WebGPU 和中心/半径/角度等几何标量绑定仍不支持，不把 main 能力套到旧 tag。

## 最小动画 / Minimal animation

第3个柱条延迟0.2秒进入，动画持续0.4秒；在绝对时间0.4秒采样，进度为0.5，宽度由40变到104的中点是72。下列代码仅调用稳定入口，返回动画数据，不创建 Canvas、GPU 或隐藏时钟。

```cirru
let
    stagger $ quamolit.ui-motion/smooth-stagger 0 0.1 0.4
    progress $ quamolit.ui-motion/stagger-at stagger 2 0.4
    width $ quamolit.ui-motion/morph-number 40 104 progress
  assert |midpoint-width $ = width 72
  println width
```

在仓库根目录执行 `calcit eval --dep ./calcit.cirru --stdin`，粘贴代码后结束输入。`yarn check:api-inventory` 会执行 README 的全部 Cirru 示例，并检查它们仅引用稳定合同内的定义；现有 `yarn test:ui-motion` 检查数值、非法输入和出入场语义。不把这段纯动画采样当作完整组件或 GPU 教程。

## 开发与验证

本候选需要 Calcit／runtime **0.62.0-alpha.5**、Node.js **24**、Yarn **4.18.0**；Touch Control 0.0.57 与 Pointed Prompt 0.0.44 均已发布正式标签。依赖以 `deps.cirru` 和 lockfile 为准，使用 node-modules linker。独立消费者使用当前候选模块。发布前，本地可用 `QUAMOLIT_CONSUMER_REF=<已推送的候选提交> yarn compile` 构建完整画廊。

集合长度维护改用接收者的公开 `.len`，保持列表项数、Map/Set 成员数和字符串 Unicode 标量计数不变；不改动画时间、层序、资源释放、采样结果或原断言。`count` 仍是合法的通用 Countable API，不把 Struct/Enum 或未收窄的旧宿主值机械替换成集合方法。迁移范围和仍保留的 legacy 边界见[工具链合同](docs/calcit-027-upgrade.md#集合长度维护)。

```sh
corepack enable
yarn install --immutable
caps --ci
yarn check:api-inventory
yarn test:ui-motion
yarn demo
```

`yarn compile && yarn release` 将统一画廊与真实动画构建到 `dist/`；根 URL 保留分享参数进入 `/demos/index.html`。`release:demos` 是同一构建配置的 `dist-demos/` 兼容输出。27 个原编译命令改用主 Snapshot 的命名 entry，例如 `yarn compile:todolist` 使用 `--entry todolist`；`calcit config show` 可查看配置。default 仍为 bootstrap，`compile:bootstrap` 只供 runtime smoke，不能代表应用验收。独立安装消费者仍使用自己的 Snapshot，entry 不是发布隔离机制。现有 `test:demo-nav` 从普通发布产物运行根入口、交互与导航，并检查 entry 与脚本对应关系。关键链路和硬件范围见[检验规则](docs/verification.md)；SKIP、编译或上传计数不代表性能达标。

M1 动画与组件逻辑合同已验收；M2 的保留执行与 WebGPU、M3 的完整绘制/交互、M4 的性能发布仍在推进。当前状态与下一项只在[计划 v3](docs/plan-v3.md)维护；编码前读 [AGENTS.md](AGENTS.md)。暂不扩展性能优化，复用现有公共入口、消费者与门禁。

## 前端部署

Upload 保留原来的手动生产部署与 `repo.tiye.me/Quamolit/quamolit/` 路径；main push 只检查和构建，不自动发布生产。相同仓库 PR 发布到 `pr/<编号>/`，fork 只检查、不使用部署密钥。

前端 `dist/` 使用 COS Action `v1.2.0` 上传，并以 `public-base-url` 启用内置逐文件校验，不另建验证脚本。Vite 的 JS/CSS 资源 base 指向 `https://cos-sh.tiye.me/Quamolit/quamolit/`；PR 使用 `pr/<编号>/<run>/<attempt>/` 隔离资源。页面与相对导航仍由原 rsync 入口提供；库源码、服务端和编译缓存不上传。现有相对 base 的发布/导航门禁不变，校验上传不等于浏览器或 GPU 验收。

## English

Quamolit is a declarative animation library written in Calcit. Components describe the scene; explicit models and time determine animation values. Stateless motion supports direct seeking and deterministic frames; stateful simulation uses fixed ticks.

Start with the [demo gallery](demos/README.md) (`yarn demo`) and the [API stability inventory](docs/api-contract.md). Only `quamolit.ui-motion` currently has a guarded alpha contract. The executable example above staggers the third bar, samples its midpoint at 0.4 seconds, and prints a width of 72. It is pure animation data—not a complete renderer—and uses only stable definitions. `yarn check:api-inventory` validates and executes every Cirru example in this README.

For polymorphic canvas widgets and typed local state (experimental), `quamolit.hooks` provides `QuamolitPlugin` (`.ui`), `DrawableTransformable` on `Shape` (fluent immutable `.at`, `.with-alpha`, `.with-rotation`, `.with-scale` composable with `->`), and `QuamolitStateSlot<S>` (`.get`, `.cursor`, `.set!`, `.update!`, `.reset!`) with `use-toggle`, `use-number`, `bind-states-op`, and `dispatch-state!`.

The [standalone consumer](examples/retained-consumer/README.md) demonstrates component declarations, retained execution, Canvas and a supported WebGPU subset through Calcit imports. Those renderer/resource interfaces remain experimental. See the [verification rules](docs/verification.md) for actual coverage and hardware limits; passing compilation is not proof of application behavior or performance. The [migration contract](docs/api-contract.md#旧入口弃用计划) replaces the old homepage DSL tutorial; historical code remains in Git history and is not removed here.

The experimental Scene API includes [native arcs](docs/scene-ir-core.md#原生圆弧212), declared in Calcit and drawn through typed Canvas APIs without application-side polyline tessellation. Native drawing shipped in alpha.4. Main additionally supports Calcit arc hit testing, retained alpha bindings and Presence transitions; those extensions have not shipped in a new tag. Arc GPU rendering and geometric scalar bindings remain unsupported. Do not assume main capabilities exist in an older tag.

This candidate uses Calcit/runtime 0.62.0-alpha.5, Node.js 24 and Yarn 4.18.0. Touch Control 0.0.57 and Pointed Prompt 0.0.44 are released. To build against an unpublished candidate, use `QUAMOLIT_CONSUMER_REF=<pushed candidate commit> yarn compile` to build the gallery with the isolated consumer. `yarn compile && yarn release` builds the unified gallery and animations into `dist/`; the root URL preserves shared parameters and redirects to that same page. `release:demos` uses the same configuration with a compatibility output directory. The 27 existing compilation scripts select named entries in the main Snapshot; inspect them with `calcit config show`. The default/bootstrap remains smoke-only, and the independently installed consumer retains its own Snapshot. Entries do not isolate distributed code. Navigation tests check entry/script consistency and exercise the ordinary release output, not source fallback. Follow [plan v3](docs/plan-v3.md) for milestone status.

Collection-length maintenance uses the receiver's public `.len`, preserving collection counts and Unicode-scalar string lengths without changing animation, ordering, resource lifecycle or assertions. Generic `count` remains a valid Countable API; Struct/Enum and unresolved legacy host values are not mechanically rewritten. See the [maintenance scope](docs/calcit-027-upgrade.md#集合长度维护).

## History and license

Quamolit began as a CoffeeScript experiment in 2014, was rewritten in [ClojureScript](https://github.com/Quamolit/quamolit.cljs) in 2016, and is now developed in Calcit. The goal remains declarative components with explicit, controllable animation state.

MIT
