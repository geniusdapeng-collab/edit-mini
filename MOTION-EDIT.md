# 审稿前的 Edit 摄影建议

**v2 高级运镜**：`"motion":{"version":2}` 会由 [`advanced-motion.mjs`](advanced-motion.mjs) 从 31 条库确定性选型，`enrichMotion` 返回 `edit-mini/motion-edit-v2` 并保留原生提示编译门槛；它不调用下面这套只识别单轴机位的旧技法路由。v2 的审阅看每镜 `motion.motion_id`、`trajectory`、`continuity`、`control`、`fallback`、`qc` 和 `youth`，不复用旧路由的 `technique.instruction`。本页其余内容仍适用于 v1。

在新简报顶层写入 `"motion": {}` 即可启用[全片运镜规划](MOTION-PLAN.md)。本地 `plan` 预览先确定机位、构图和时窗。正式准备审稿时，Mini 从已核验的 Edit 检出中读取景别、片型、节奏规则和摄影技法。这个阶段只读，不调用模型、写项目或发起生成。旧稿不启用此流程。

## 审稿时看哪里

| 问题 | 在候选稿里查看 |
|---|---|
| 本镜具体增加了什么 | `shots[i].technique.instruction` 是实际追加到 `fields.director_instruction` 的一句摄影动作。空串表示保留原文，原因在 `reason`。 |
| 建议来自哪里 | `directives` 保留 Edit 选出的完整原文、卡片文件名、行号和摘要。只采用其中一条时，用 `techniqueHash` 对应原件。其余条目仅供比对。 |
| 原有景别是否保留 | `technique.scale.original` 取自当前有效构图，`source` 标明原稿或规划。未识别到单一肯定景别时记为 null。`preferred` 和 `suggested` 分别表示单镜偏好和全片建议，不会覆盖原景别。 |
| 整片有没有跳景或节奏过平 | `motion.advice.scaleRhythm` 对照当前构图。`motion.advice.rhythm` 记录计划切点、动作窗口、保护区和提示。台词尚未实测时保留整镜。 |
| 片型规则是否匹配 | `motion.advice.scenePolicy` 给出选择原因、时长配比及缺项。片型只从全片意图、风格与出镜安排选择，单镜插入的题材不影响选型。 |
| 如何定位本次检查 | `motion.advice` 保存 Edit 提交、技法库摘要与运镜计划摘要，`motion.edit` 绑定整份摄影检查。逐镜的 `sourceHash`、`contextHash` 和 `directiveHash` 分别绑定上游输入、技法上下文和指令原文。 |

举例来说，画面里出现向右飞行的鸟，摄影机保持固定。适用技法可以建议把画框边缘的一处轮廓作为参照，检查起幅和落幅是否对齐。它不会给机位再加跟拍。明确指定两处焦点的静机镜头，如果准备和停稳时间都存在，则优先采用一次交接焦点的技法。实际匹配结果随镜头内容、其他镜头及技法库版本变化。

## 采用与拒绝

- `motion-edit.mjs` 的 `enrichMotion(brief,shots,editRevision)` 在导入 Edit 代码前复算 `plan(brief)`，逐项比对分镜，再用 `studio.verifyCheckout` 复核当前工作目录和 `revisions.currentEdit`。旧稿、过期版本、镜序或内容变化会报错。坏索引、缺失源卡、缺失质检条目和摘要冲突均中止准备。
- `planNarrativeCamera` 使用景别代码、镜头职能、动作和时长求解。片型检查使用 `selectScenePolicy` 和 `auditScenePolicy`。逐镜主标签仅依据原稿构图中的肯定描述推定，运动标签来自有效机位，再核对机位用词。不会填写缺失服装或伪造豁免。缺证据时可见缺项，不能把推定标签当作者签字。
- 片型检查为 `failed` 或选择为 `unresolved` 时，整片不追加摄影动作，问题留在候选中供审稿。没有对应条目时标注 `not_applicable`，其余检查照常运行。Mini 的片型分析不替代正式审核。
- `auditRhythmPlan` 只分析已声明的时间轴。没有成片或音乐证据时状态为 `unverified`。不会据此调整速度、重排镜头或宣称精准卡点。
- `verifiedCinematicRegistry` 从源卡复核索引。旅拍、人物和商品采用纪实摄影词库偏好，动作类使用动作片偏好。`planCinematicSkills` 不传模型调用器。用 `bindCinematicPlan` 和 `readCinematicDirectives` 逐镜核对原件，再用实际机位文本运行 `inspectCinematicConflicts`。技法迁移只检查本次借用的指令，原卡在另一环境下的禁用项单列在 `sourceAdvisories`。
- 已锁定、方向无法核对、机位或禁用项冲突的镜头不追加。只有与既定操作相容的摄影动作可入稿。移除源卡另附的节奏句，保留原稿时窗，不增加人物表演。若加入后超出导演字段上限，保留原文。原始卡片文件名及技法编号不会写入供应商提示词。
- 文本兼容仍需逐镜复审。只能从可见的实际画面验证景别、焦点、视差和口型，详见[运镜复盘](MEASURE.md)。

## 离线复验

在 Mini 目录运行 `node --test motion-edit.test.mjs`。使用 `EDIT_ROOT` 指向已装依赖且工作树干净的固定 Edit 检出，可以运行真实库测试。默认查找相邻的 `../edit`。找不到该依赖时，测试框架明确标记集成项跳过，仍检查旧稿、错误版本、篡改和缺镜。

真实库测试在隔离的本地子进程中运行。它构造水鸟、混合出镜、茶汤移焦和美食片分镜，核对指令、禁用项、景别、片型配比、时间窗、同片并行结果，以及 90 镜 180 秒的预览上界。测试不创建制作项目，不发送订单。
