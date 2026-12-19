# 从运镜预览到原片复盘

**新项目用 v2：** 在简报顶层加入 `"motion":{"version":2}`，系统就会进入[高级酷炫运镜](ADVANCED-MOTION.md)主链路，从 31 条库自动选型并强制至少30%酷炫镜头。v2 的简报不要写自由文本 `camera`；要指定某镜请用 `motion.shots.S03.motion_id`。`prepare` 与 `approve` 同时执行[年轻力标准](YOUTH.md)。

本页以下说明 `version:1` 的基础运镜兼容路径，也适用于不加 `motion` 的旧稿。新建项目若用 `"motion": {}` 且没有指定 version，仍沿用 v1 的旧输出。旧稿不加开关就保留原来的镜长、请求及改稿比较。已绑定项目始终保留原版程序与原检出。

## 先看三种强度

在 Mini 根目录执行以下命令。第一条不写项目，可以对没有开关的旧稿做试算。第二条以实际稿件为准，返回选中的镜头、入镜关系、保留或排除理由和时间窗。也可用[双镜移焦示例](MOTION-PLAN.md)替换茶园示例。

```sh
node motion-preview.mjs example.json
node plan.mjs example.json
```

比较同一镜在 `calm`、`balanced` 和 `bold` 下的视线落点和停稳时间。明确指定的动作可能三版相同。将选中的强度填入 `motion.intensity`，只用原始分镜稿初始化。预览报告及归一化卡片不可代替草稿。每镜的 `risks` 提示需要回看的动作和切点，`fallback` 是供改稿时参考的备选，不会自动改稿或提交。

## 写稿、供图与审核

1. 用[写作与初始化流程](INIT.md)准备稿件。通过 `--response` 导入原稿时，明确写出的机位、构图与导演意图默认为创作者给定。导入模型建议时在同一命令加 `--model-response`，本地模型入口会自动标记。混合稿可逐镜用 `motion.shots.S02.modelFields` 列出实际来自模型的 `camera`、`framing`、`purpose`。来源分别记为 `authored`、`model`、`specified` 或 `planned`。来源仅说明写稿过程，没有审批效力。已写入的方向与显式约束冲突时需改稿。
2. 正式制作使用[固定 Edit 检出](PRODUCTION.md)。若某镜需要一张场景图，在该镜的运镜配置中先声明 `"view": "single"`。预留起幅和落幅空间。时间窗、焦点、构图和机位参与[选图与锁版](SCENES.md)。不兼容时报 `SCENE_MOTION_VIEW_MISMATCH` 加镜号。实际照片中是否看得到指定物体仍须逐图核对。
3. 运行 `service.mjs prepare` 后，检查 [Edit 的片型、景别、节奏及摄影技法建议](MOTION-EDIT.md)。最终机位及其他七个摄影字段都要能在真实请求中找到。编译时核对写入导演意图的实际技法，候选中的 `motion.edit` 覆盖整份上游结果。
4. 独立审阅人逐项填写原有问题，并在每镜的 `motion` 中保留计划摘要、上镜落幅和下镜起幅，首尾缺项保留 null。填写 `pass`、至少六个字符的实际理由 `reason` 以及本镜 `fields.timeline` 连续原文 `evidence`，至少包含主要动作段的四个连续字符。可引用整条时间轴。逐镜看主体方向、移焦和台词、相邻接镜及参考视角，缺失、否决、错引或摘要失效均不能通过。
5. 终审前按[原任务修订](RESUME.md)。例如将以下内容作为修订文件的 `patch` 值，另填当前摘要和实际原因。单镜的 `motion` **整项替换**，要保留的视角、起落幅等一起写入。不能补写模型来源或变更已锁定机位。原稿若已写出相反机位，应在同一镜一并修正 `camera`。保留原文件，每个新版本都需独立复审。

```json
{"S02":{"motion":{"view":"single","mode":"hold","window":[54,78],"focus":{"from":"杯沿","to":"茶叶"},"match":"杯沿弧线"}}}
```

变更的机位、焦点或时窗会提示两侧镜头重新核对切点，邻镜实际载荷变更单独显示。场景请求变化时按场景流程新建一轮并核对新图。终审后保持原审批和账本，不可改写或重投。

## 交付后怎么看

已经结算的运镜项目复用[正式后期输入](LANGUAGE.md)，包括已核对的逐镜字幕、路径、时长和原件摘要。在私有目录运行，输入文件权限为 0600。先核对账本、原计划、审核、回执与媒体，再用本机 Python、NumPy、FFmpeg 及 ffprobe 计算。缺少这些工具时可在同一台机器补齐后再做复盘，不影响原有交付。

```sh
umask 077
node "$MINI/motion-report.mjs" "$DIR/post.json" --task "$DIR" > "$DIR/motion-report.json"
```

先看 `review` 和 `shots[].beats`，再回放 `cuts` 两侧。报告没有付款、改账或重拍权限。置信度、画面方向和对焦代理的限制详见[测量说明](MEASURE.md)。系统不判定真人身份、建筑真伪、精确对焦距离或听觉节拍，不接收视频参考和轨迹坐标。

**v2 的交付不是报告写完就结束。** `motion-report.json` 会附带 `reportDigest` 与待填的 `acceptanceTemplate`；必须把后者另存为 `motion-acceptance.json`，由审稿人看过实际结算原片后逐镜签认，`post.mjs --task` 才允许开始渲染。任何 `DEVIATION` 直接拒绝；`UNVERIFIED` 必须有逐镜人工证据，不能拿选型配额当达成证明。完整门禁规则与 JSON 示例见 [MOTION-ACCEPTANCE.md](MOTION-ACCEPTANCE.md)。

## 离线回归

在 Mini 根目录设置好 `EDIT_ROOT` 后运行。检查有无跳过项。集成测试使用临时本地项目和合成素材，不需要生产凭据。

```sh
node --test *.test.mjs
python3 -B measure-motion.test.py
```
