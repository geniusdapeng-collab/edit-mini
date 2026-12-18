# 25 项写作要求如何减到 11 项

**适用场景**包括全片空镜、主持人穿插商品镜头、模型漏写个别字段后的续办。共同目标是保留编辑决定，降低反复生成同一批文字的概率。没有拿到线上任务失败样本的完整分母，以下数字只描述可复现实验。

## 两条路线

| 路线 | 优点 | 代价与风险 |
|---|---|---|
| 直接修改原版字段合同 | 正文表示更短 | 要迁移存量合同、审核、字段编号、肖像解析与授权摘要。仅留下 P0 会立刻失配 |
| 缩小创作输入，在编译入口展开 | 编辑只需写 5 项，最多主动控制 11 项。可沿用原版编译与请求校验 | 最终下发文本仍有 25 项。通用配置有时过于笼统，审稿时需针对画面改写可选项 |

选择第二条路线。产品短片的创作输入、证据、审核和提交由独立命令衔接。尚未迁移多租户服务、历史项目与其他渲染模型。

## 字段去向

| 由谁决定 | 进入 Edit 的字段 |
|---|---|
| 每镜创作 | `purpose → director_instruction`、`subject + cast → character`、`scene`、`action`、`framing → composition`、`camera → camera_movement`、`lighting`、`props`、`line → dialogue`、`sound + line → audio` |
| 人物档案和出镜决定 | `portraits`、`costume`、`character_constraint`、`makeup`、`consistency` |
| 项目风格、画幅和时长 | `constraint`、`baseline`、`timeline`、`mood` |
| 普通短片策略 | `negative`、`color_palette`、`depth_of_field`、`bright_constraint`、`pacing`、`transition` |

**A 级源码依据**在 [plan.mjs](plan.mjs) 的 `normalize`、`allocate`、`expand`，以及 [studio.mjs](studio.mjs) 的 `prepare`、`approve`。上游 [字段合同](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/e88fed26bf661948c65c8003d1d0b2a7db0be77f/packages/video-studio/src/prompt-contract.ts) 定义了普通镜头的字段顺序，开启独立标题卡还会增加五项。Mini 不打开标题卡，后期叠加封面。

## 逐环节核验

1. [写稿](write.mjs) 只接收卡片。六种别名统一后检查重复，禁止响应改写商品、人物和总时长。补丁只能填写原缺项。合格卡片按摘要持久化，内容变化会触发整包重编。
2. [初始化](init.mjs) 调用原生规划，核对单镜出镜表、证据文件、引用和授权。空镜的 `portraits` 明确为 `NONE`。人物镜使用同一档案规定的图序。
3. [原编译器](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/e88fed26bf661948c65c8003d1d0b2a7db0be77f/packages/video-studio/src/prompt-compiler.ts) 检查逐值绑定，原 [质量门](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/e88fed26bf661948c65c8003d1d0b2a7db0be77f/apps/server/src/video/prompt-quality-gate.ts) 检查语义和常识。独立复核基于传输正文及素材摘要。未答项和陈旧意见不放行。
4. [HappyWan 适配器](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/e88fed26bf661948c65c8003d1d0b2a7db0be77f/apps/server/src/video/gen/happywan.ts) 识别第 09 项人像和第 26 项标题组。保留原序，校验图片数量、字节与摘要，防止空镜携带人像。
5. [提交和恢复](service.mjs) 以项目和镜头去重。先占位再请求，未知结果停发。凭证与源码仅在需要时加载。 [账本](ledger.mjs) 覆盖并发、超时和费用约束。
6. [后期](post.mjs) 对输入摘要、帧率、时长和音轨做检查，按整帧剪接并输出原声版和字幕版。动作合理性、口播和肖像仍要人工或独立审查。

## B 级离线实验

从已安装依赖的 Edit 根目录运行。`MINI` 为本仓绝对路径。脚本不会调用模型或发单。

```sh
node --experimental-transform-types "$MINI/experiments/baseline.mjs" .
node --import tsx "$MINI/experiments/quality.mjs"
node --import tsx "$MINI/experiments/mini.mjs"
```

| 前提和操作 | 预期 | 本机实测 |
|---|---|---|
| 同一合格食物空镜，分别单删、置空白、置空数组 | 找出可自动补齐的旧字段 | 每组 25 次均拦截 24 次，仅人像项可由明确无人推导 |
| 原版只保留 12 个 P0 字段 | 观察能否直接减项 | 13 个缺项错误 |
| 双镜中首镜删除化妆项，模拟第二镜审稿通过 | 定位整包失败 | 首镜退回上游，第二镜通过，整包拒绝 |
| 无审阅人、坏 JSON、缺常识证据、通过项夹带空修复、无变化修复 | 均不得获资格 | 五种错误均被拦截 |
| 对茶园双镜枚举六个可选项的有无 | 每种组合均能编译并校验请求 | 64 组共 128 镜均通过，未获得真实付费资格 |
| 逐次删除第二镜一个必填字段并单独补回 | 首镜不变，修复后恢复原稿 | 5/5 符合 |

历史版本记录见 [Mini 首次合并](https://github.com/geniusdapeng-collab/edit-mini/pull/2)。当时的两个上游提交均已复验。`node --test *.test.mjs` 在固定 Edit 依赖齐备时通过 44 项，覆盖正常、边界、错误、权限、并发和回归。无上游时三项原生集成测试会跳过。Ollama 路径用模拟本机响应验证，未实测本机模型推理。此前有一次五镜真实生成和本地交付验证，制作文件未随源码发布。

**D 级边界**。单次实片与离线组合能验证链路可行。要判断线上提速和失败率，需在同一类真实任务中统计首稿用时、缺项所在阶段、定向修复次数、最终通过率和耗费，并分开记录供应商耗时。

## 原任务续修版的离线复验

先按[制作说明](PRODUCTION.md)准备固定版本，再从 Mini 根目录运行。测试使用合成分镜、临时私有目录、临时账本、模拟的网络响应和 FFmpeg 生成的本地色卡与音轨。真实生产上限、外部计费和素材许可仍须单独核对。

```sh
export EDIT_ROOT="/absolute/path/to/edit"
node --test --test-concurrency=2 *.test.mjs
```

- `900d92fe` 是完整验收环境。原任务续修版有 80 项测试，加上下列两项后期回归，预期 82 项通过且无跳过。旧基线 `e88fed26` 和 `789602ce` 不含场景供图工具，各通过 76 项，跳过 6 项场景集成测试。旧适配器缺少可信的拒收摘要时，提交结果保持待查。
- [后期测试](post.test.mjs)新增两项，分别验证中英文标点处理和实际字幕画面。带标点输入与预期无标点输入的画面应一致，纯标点字幕不应留下底板。原有片头和封面测试同时核对右上角不再有固定文字与底板，显式署名仍然可见。
- [原任务续修测试](revisions.test.mjs)在最新固定版本中将场景图只放进第二镜。它模拟第一镜受理后中断、业务空间切换和恢复，核对两个镜头各一次模拟提交，再核对已审台词与原片。多次运行测试不代表不同的实际生产订单。
- [混合出镜测试](mixed.test.mjs)使用四张色卡验证人像档案的图序，空镜不得继承人像。测试验证了没有本人授权时，真人专用入口会拒绝合成档案。
- [场景测试](scene.test.mjs)区分无命中、检索故障、实景缺图和虚构环境。检查改图输入、跨轮预占、离线取回和同图换授权。未使用真实图库、真实生图和视频服务。
- [回执测试](dispatch.test.mjs)让一个进程在保存受理结果后立即退出，再用两个进程恢复。另测未知回执、明确拒绝、旧账本与错单。升级前请先读[账本迁移说明](DISPATCH.md)。
