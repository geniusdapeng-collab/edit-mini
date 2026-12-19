# 高级酷炫运镜：v2 自动主链路

Edit Mini 的 `motion.version: 2` 把《高级酷炫运镜方案》做成了主链路里的确定性规划器，不是贴在提示词末尾的灵感清单。31 条运镜都有独立 `motion_id`、机器字段、约束、连续性规则、生成控制、回退与 QC 门限。`version: 1` 和未启用运镜的项目保持原输出。

```json
{"motion":{"version":2,"genre":"travel","intensity":"bold"}}
```

新项目推荐省略 `camera`。`plan.mjs` 会按每镜的主体、动作、细节、出镜和时长，从 31 条中选出最匹配的方案，再结合整片切点做动态规划。`write.mjs` 的 v2 写作提示明确要求不要填写 `camera`。若确需指定，用 `motion.shots.S03.motion_id`，例如 `"motion_id":"B8"`；`locked:true` 时必须给出 `motion_id`。

仓库自带 24 秒四镜示例 [`example-advanced.json`](example-advanced.json)：`node plan.mjs example-advanced.json` 会自动得到 `B8 → D6 → B8 → D1`，配额 4/4、年轻力 100。

## 一条短片的硬门槛

`cool` 是高级库里真正高能的那一档：`A4–A7` 与全部 `B1–B16`、`D1–D7`，共 27 条。基础匹配 `A1–A3` 和手持 `A8` 仍是高级运动，但**不计入**酷炫配额，避免用普通横移凑数。

- 每片至少 `max(1, ceil(镜头数 × 30%))` 个镜头是酷炫运镜。5 镜片至少 2 镜，10 镜片至少 3 镜。
- 自动规划在满足硬约束的所有候选路径里，找整片成本最低且达到配额的路径。片中有 3 镜入配额时，结果写 `policy.count:3`、`policy.share:0.6`、`policy.satisfied:true`。
- 若锁定运镜、单一视角、密集口播等硬约束导致配额不可能达成，规划直接报 `MOTION_COOL_QUOTA`，不会悄悄用 `A8` 凑数，也不会削弱门槛。解锁镜头或换用兼容的 `motion_id` 后再规划。
- 镜时长、视角、设备线索、出镜要求都是硬过滤：`single` 只能选 `trajectory.space=single` 的运镜；`multi` 才能选 360° 环绕；`D2 Snorricam` 必须有人出镜；密集口播只保留 `A8`/`D2` 保护脸部与口型；带有 `focus` 移焦的镜头优先交给 `D6` 的焦平面。

## 31 条运镜在哪里

唯一数据源是 [`motion-library.mjs`](motion-library.mjs)，可机器读取 `MOTION_LIBRARY.motions`，按 `motion_id` 取 `MOTION_BY_ID[id]`。导出的结构固定含：

| 字段 | 内容 |
|---|---|
| `motion_id` `name` `category` | 编号、中文名、基础匹配/冲击复合/装置耦合 |
| `trajectory` | 轨迹类型、轴、可见空间、详细路径；单镜结果还附 `move_frames` |
| `speed_profile` | 匀速、加速、速度斜坡、环绕等节奏和数值约束 |
| `lens_device` | 焦段、镜头、装置和耦合方式 |
| `start_end` | 起幅/落幅规则；单镜结果给出实际 `opening`、`landing` |
| `continuity` | 动作相位、方向、焦距、遮挡与速度的连续性规则 |
| `control` | 中英文生成提示、prompt tags、默认关键帧/相机轨迹/焦平面 |
| `fallback` | 不达标时的可用回退 `motion_id` |
| `qc` | 轨迹误差≤5%、速度曲线误差≤15%、主体锁定≤10%、焦段跳变≤20%等阈值 |
| `tags` | 可检索的运镜关键词 |

`A` 组是基础运动与匹配（A1 同向横移匹配、A2 同向升降匹配、A3 相似构图运动匹配、A4 前景遮罩推进、A5 甩镜运动模糊、A6 推拉变焦、A7 移动延时、A8 手持有机晃动）。`B` 组是冲击与复合运镜（B1–B16：长焦压缩、螺旋环绕英雄、冲撞贴地推进、速度斜坡、旋转芭蕾、介质穿透、深焦反向、升降横移建立、Steadicam 穿越、车内旋转、弧形正反打、注意力选择、360 群像、战斗涟漪、失重走廊、头盔内视角）。`D` 组是装置耦合（D1 FPV 倾角耦合、D2 Snorricam、D3 子弹时间阵列、D4 高速机械臂、D5 虚拟制片同步、D6 移轴焦平面、D7 变形宽银幕横向挤压）。完整原文与数值在数据模块中。

库同时导出 `continuityRules`（E1 动作接力、E2 尺度/机位接力、E3 遮挡揭示接力）、`overlays`（可叠加、需限制、互斥、优先级）与 `qcDefaults`。`speed_profile.detail`、`lens_device.focal` 等会进入生成提示，不依赖额外模型调用来“解释规格”。

## 自动选择结果怎样读

对启用 v2 的简报运行 `node plan.mjs BRIEF.json` 或 `node motion-preview.mjs BRIEF.json`。每镜 `shots[i].motion` 包含：

- `motion_id`、`name`、`category`、`cool`、`advanced:true`
- `trajectory`、`speed_profile`、`lens_device`、`start_end`、`continuity`、`control`、`fallback`、`qc`、`tags`
- `fields` 八个直接进入供应商提示的字段：`camera_movement`、`composition`、`action`、`depth_of_field`、`timeline`、`pacing`、`director_instruction`、`transition`
- `beats` 三段帧区间（准备/运动/落稳）、`startFrame`、`frames`；`mode:'custom'`、`direction:'unknown'` 是对旧测量接口的兼容值，实际轨迹看 `motion_id` 与 `trajectory`
- `candidates` 是进入动态规划的短名单，`rejected` 写未被选的兼容性理由，`reason` 解释本镜为何最佳匹配，`incoming` 保存切点成本与接续判断。

整片 `motion.policy` 由 `coolQuota()` 生成，包含 `minimumShare`、`total`、`minimum`、`count`、`share`、`satisfied` 与计入的 `countedMotionIds`。`motion.catalog` 为 31，`motion.library` 为库版本。两套结果都参与 `fingerprint`，摘要改变会使旧审核失效。

## 生成链路中的位置

1. `write.mjs`：v2 写作指令带着[年轻力标准](YOUTH.md)，提醒模型不写 `camera`，把动作写具体。
2. `plan.mjs`：`applyMotion` 调 `planAdvancedMotion`，自动选型、成本动态规划、写 8 个字段并生成 `creativeStandard`、`youth`。无任何网络或模型调用。
3. `prepare` / `motion-edit.mjs`：`enrichMotion` 识别 `edit-mini/motion-v2`，返回 `edit-mini/motion-edit-v2` 的确定性摄影审阅记录，不再把未知的“装置耦合”词汇送入只识别单轴的旧技法路由。原生 Edit `compilePromptPackage`、提示合同和 `verifiedProviderPrompt` 照常走，不能绕过编译硬门槛。
4. 审阅：每镜 `motion` 依旧要求引用本镜时间轴原文至少四字、核对上下起落幅、digest；另外 `youth` 块必须由独立审阅人填 `pass`、`evidence`、`reason`。`studio.approve` 两者都核对后才冻结 G7。
5. 生成后**强制门禁**：`motion-report.mjs` 仍核对原账、原计划、审核和逐镜 SHA；v2 的复杂路径以 `custom/unknown` 进入测量，二维背景代理只能筛看明显偏差，3D/装置/复合运动通常为 `UNVERIFIED`。`UNVERIFIED` 不是通过；v2 的正式 `post.mjs --task` 现在会在渲染前重新测量，必须存在绑定本次 `reportDigest` 的 `motion-acceptance.json`，全部镜头有独立审稿人的逐镜通过记录；任何 `DEVIATION` 一票否决。缺文件不会创建输出目录。详见 [MOTION-ACCEPTANCE.md](MOTION-ACCEPTANCE.md)。

## 连续性、叠加与回退

- 匹配类 `A1–A3` 只有给出 `match` 线索才会自动进入候选；前后动作要同方向、速度趋势不反转。`A4` 必须有上下镜、`match` 和同一遮挡物；`E3` 要求下一镜确实揭示新信息。
- `B4` 慢动作单次≤1.5 秒；`D1` 倾角 30°–45°、视场 145°–160°、60–120fps；`D3` 不能和单机连续跟拍同用；`D2` 与自由轨迹/环绕互斥；`B15` 与固定水平构图互斥；具体见库的 `overlays` 与各条 `continuity`。
- 同一运镜连续、推拉方向反转、重复运镜都会提高切点成本；有 `match` 可减免，下一镜带来新的动势。长镜头里基础运镜与酷炫运镜交替，配额仍由全片 DP 保证。
- 每条结果都带 `fallback` 与 `fallback_condition`。生成后若出现主体丢失、穿模或轨迹失败，按对应条目回退（如 `D1→B8`、`D3→B2`、`B3→A1`），改稿后重新走独立审阅；系统不会未经审阅悄悄重写已审镜头。固定 `version:1` 的旧项目与原 `fallback` 语义不变。

## 离线验证

```sh
node --test advanced-motion.test.mjs advanced-workflow.test.mjs motion-gate.test.mjs
# 有固定 Edit 依赖时，主链路编译测试也会实际运行
EDIT_ROOT=/absolute/path/to/edit node --test advanced-motion.test.mjs advanced-workflow.test.mjs
```

完整回归在 Mini 根目录运行 `node --test *.test.mjs`。测试检查 31 条字段完整性、不同镜数的 30% 配额、锁定后不可达成、视角/人物/口播/移焦冲突、自动匹配、`motion-preview`、`expand` 的 25 字段、原生提示编译、缺少年轻力审阅时 G7 不可冻结等。
