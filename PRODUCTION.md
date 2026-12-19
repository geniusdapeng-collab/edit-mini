# 在本机审核和生成视频

先读 [初始化说明](INIT.md)。以下命令在相同的 Edit 检出中执行，沿用原来的 `MINI` 和 `DIR`。不要把凭据写进 Git、脚本或命令参数。此路径复用 Edit 源码模块，前期在 Mini 中归档，未接入 Edit 服务的 PostgreSQL、多人角色权限和服务端发布流程。

## 固定运行环境

使用独立 Node 24 和与上游 [package.json](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/6cce10d518155b2d1a111544b4d93a33f27826e6/package.json) 对应的 pnpm。新建目录安装，不覆盖已有工作树。下面的准备方式已在本机用本地缓存验证。渲染和后期还需要本机 FFmpeg、ffprobe 及中文字体。参考 [Node SQLite](https://nodejs.org/api/sqlite.html) 和 [FFmpeg 滤镜](https://ffmpeg.org/ffmpeg-filters.html)。

```sh
git clone https://github.com/geniusdapeng-collab/WorkLoom-video-edit.git edit
cd edit
git switch --detach 6cce10d518155b2d1a111544b4d93a33f27826e6
pnpm install --frozen-lockfile --ignore-scripts
pnpm -C packages/industry-contract build
```

`studio.mjs` 还接受旧基线 `2e6de55baf2aea281847b98a396f3d87fb40b408`（资产搜索/制作基线；G6 为三轮上限）、`9222ea3982206c53600a175803ce5c0c4fd3ec00`（N1 Pro 商品参考固定版，无资产搜索/制作升级）、`97686636ace60f43d70557e4671eab9b2fde0442`（带 N1 Pro 档案，但未接商品参考图）、`755f0511bdc10cf03ee842d4964db8b802c1cf45`（商品图通道初版，未禁止沿用定妆照里的眼镜）、`747720ca4c3088cad52bd206296adb583d466aea`（20 元项目子额度）、`900d92fe78cfae2ec942930b4c737f434d34c0c8`、`e88fed26bf661948c65c8003d1d0b2a7db0be77f` 和 `789602ce5cf4011de551280c3127ab01a9458460`。当前基线 `6cce10d518155b2d1a111544b4d93a33f27826e6` 在 N1 Pro 商品档案、已审商品图 `productReference` 通道和“定妆照不采用其中的眼镜等随身物件”之外，新增了本地资产排序搜索 `rank-search` 与 Assets `studio` 制作引擎的接线，并含 G6 自动修复上限二轮后按显式 waiver 自动放行的修复；`9222ea3982206c53600a175803ce5c0c4fd3ec00` 保留为 N1 Pro 旧基线。旧项目继续使用原检出与原 Mini 版本。每个项目固定检出和业务空间，勿在途更换。启动前核对 [定价](https://help.aliyun.com/zh/model-studio/happywan)、[模型限制](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)、[上游任务授权](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/6cce10d518155b2d1a111544b4d93a33f27826e6/docs/video-task-authorization.md)。价格或能力与本仓不同时停止派单并重新评估。

商品镜头的 `productReference` 走 WorkLoom 的 `product-binding`。服务进程还须设置 `EDIT_ASSET_WORKSHOP_ROOT`（绝对路径）、`EDIT_ASSET_TENANT_ID`、`EDIT_ASSET_WORKSPACE_ID`、`EDIT_PRODUCT_ASSET_ID`、`EDIT_PRODUCT_REVISION_ID`、`EDIT_PRODUCT_VIEW`；`service.mjs` 会把这些变量传给 `render-task-grant`，缺配置时 `prepare` 直接报 `PRODUCT_CONFIG_MISSING`，不会先用纯文本偷偷省掉商品图。

商品要上身（眼镜、服装、鞋帽等）时，**先做“已上身”的 HappyWan 人物参考**：用图像试穿/试戴，或用 HappyWan 官方视频编辑 `reference_task_type:"edit"` 把旧物件换成目标商品，抽帧验收后再作为 manifest 的人物参考。此时传 `EDIT_PRODUCT_WORN_REFERENCE=1`（prepare/check/first/run 都要带）：`studio` 会删除人物服装字段中的旧眼镜句、把 consistency 写成“保持参考图同一人的脸型、发型、服装和 N1 Pro 的外观”，且不追加“不沿用定妆照眼镜”的否定。没有已上身参考时，不能只靠商品图和提示词硬解参考冲突；`productReference` 是外观参考，不会覆盖人物定妆照里原有的旧配饰。

## 原任务和场景

初始化后可以[按需处理场景图](SCENES.md)。一旦启用，必需镜头须先取得获准图片并完成交接。逐镜检查人像排在场景图之前。图像用途、授权、数量、顺序或内容改变时必须重新核验。使用 [status、revise 和 resume](RESUME.md) 查找失败项、追加局部修订或补齐同一终审交接。[回执和费用统计](DISPATCH.md)说明了拒收、待查和受理凭证的区别。

## 审阅

`service.mjs prepare` 在任务目录中保存 `candidate.<摘要>.json` 和 `questions.<摘要>.json`。后者只预填镜头与载荷身份、问题和允许引用的字段。每个判断默认留空。未通过审核时，保留原候选和修改理由，纠正创作稿后再生成新候选。首份正式复核记录与任务授权固定后禁止覆盖。

由独立审阅人或受信任的审稿助手阅读候选、原需求、档案和证据原文，逐项填写意见，保存为准备步骤返回的 `review.<摘要>.json`，权限 0600。未提供分版本审阅时兼容 `$DIR/review.json`。

- `digest` 必须匹配当前候选，`reviewer` 写明实际审阅人或系统。`facts`、`theme`、`requirements`、`continuity`、`delivery` 分别评价证据、主题、需求、连续性与交付，每项包含 `pass` 布尔值和至少六个字符的实际理由 `reason`。
- `shots` 保持原序，保留 `shotId` 和 `payloadHash`。每镜的五个 `checks` 分别核对主体动作、场景道具、相机可行性、光色构图、叙事目的。按 `questions` 选择 `field`，`evidence` 引用本镜该字段原文，`pass` 根据核查结论填写。通过项不要附带失败或修复字段。
- 启用[整片摄影](MOTION.md)时，每镜另填 `motion` 的判断、时间轴原文和接镜理由。核对起落幅、技法来源、实际视角及前后切点。
- 启用[高级酷炫运镜 v2](ADVANCED-MOTION.md)时，候选的 `motion.schema` 为 `edit-mini/motion-v2`，每镜多出 `motion_id`、轨迹、速度、镜头装置、连续性、生成控制、回退与 QC 门限。`motion-edit-v2` 是确定性的摄影审阅记录；原生提示编译仍照常执行。每镜仍需引用时间轴原文，另在 `youth` 块填写[年轻力标准](YOUTH.md)的 `pass`、具体 `evidence` 与 `reason`。缺项或否决会由 `studio.approve` 阻止冻结 G7。
- `commonSense` 记录物理常识观察，包括 `field`、原文 `evidence`、具体预期 `expectation` 和 `verdict`。可选 `plausible`、`conflict`、`uncertain`。有冲突时注明需要怎样修正。未解决的疑问应保留，不得机械填为通过。

在获授权的服务环境中设置 `HAPPYWAN_WORKSPACE_ID`、独立的 `PII_SALT`，以及实际授权的项目上限 `HAPPYWAN_PROJECT_CAP_CNY`。仅需供应商连接时，由受信任的子进程临时注入北京服务的 `DASHSCOPE_API_KEY`。不向写作、Git、音视频工具传递密钥。

```sh
node --import tsx "$MINI/service.mjs" check "$DIR"
```

该命令只核验。会执行原生语义评审解析和合同复验，调用上游 `render-task-grant.mts` 与 `matchRenderTask`。Mini 保存 `g7.json`、`production-shots.json` 与逐镜 `authorization-receipt.json`。它们是本地单机流水线的记录。上游服务没有为这个项目创建审批数据库行。

## 收费与恢复

只在确实获准消费时使用。把 `DIGEST` 设为本次实际复核的候选摘要。`first` 只处理首镜，`run` 按顺序继续。两者都会在提交前核验摘要、时长、请求、费用与有效期。

```sh
node --import tsx "$MINI/service.mjs" first "$DIR" "$DIGEST"
node --import tsx "$MINI/service.mjs" run "$DIR" "$DIGEST"
```

遇到超时、程序中断或磁盘故障，先查原任务。`status` 无需供应商密钥或重编稿。`recover` 只恢复已登记的任务，有待下载镜头时才需要原环境和相同供应商账号。

```sh
node "$MINI/service.mjs" status "$DIR"
node --import tsx "$MINI/service.mjs" recover "$DIR"
```

| 状态 | 处理 |
|---|---|
| `not-submitted` | 未找到该镜提交记录。检查授权与本地证据后才可继续 |
| `reserved` | 已预占而未获任务号，可能已送达。停止新增请求并按账户对账，不自动释放 |
| `accepted` | 有原任务号。查原单，核对供应商秒数、画幅和原片 |
| `settled` | 本地已按可验证用量入账。复用前逐片校验 SHA-256 和音画，最终结算看云账单 |

SQLite 位于系统用户主目录下的 `.workloom/edit-mini/ledger.sqlite`。同一项目与镜头仅一次占位，文件和目录限当前用户。项目视频子额度最多 2000 分，含其他费用的任务最多 3000 分，单账本连续 24 小时最多 20000 分，未决金额持续保留。更低外部上限仍须遵守。无法接入已有日、月共享限额时，工具拒绝带非零共享额度设置的提交。保持原账本和目录，不通过移除设置、换账号、换项目或删除预占记录重试。旧版 v1/v2 账本首次可写打开会在同一事务升级到 v3，重新放开项目视频额度约束，原项目、占位、任务号、结算与 24 小时限额记录保留。

## 本地后期

正式项目使用[按已审稿核对字幕和原片](LANGUAGE.md)的 `--task DIR` 模式。以下示例仅用于独立后期。先对照 `recover` 的已核验记录，逐镜试听原声，根据真实停顿填写字幕时间。`post.mjs` 也能独立处理自有视频。示例中的路径需要指向现有本地媒体，`seconds` 应与源文件匹配。正式制作每镜填写对应原件的 `sha256`，本地修剪版本保留原件和修改后的两份摘要。

```json
{
  "clips": [{"file":"/absolute/path/clip.mp4","seconds":6}],
  "title":"清晨一杯茶",
  "kicker":"山野日常",
  "titlePosition":"lower",
  "coverFrame":60,
  "captions":[{"start":1.5,"end":4,"text":"给自己留一点时间"}]
}
```

```sh
node "$MINI/post.mjs" "$DIR/post.json" "$DIR/master"
```

可选 `bgm` 为已获准音乐的本地绝对路径。封面取自干净母版的零基帧。开头 1.4 秒标题叠在动态画面上，保留原声与总时长。下方布局额外生成透明 PNG。检查 `final.mp4`、`cover.png` 和字幕同步后再交付。工具不向社交平台发送内容。成片、封面和透明标题层禁止任何水印、常驻署名或“AI 生成”标签；`credit` 等叠字段会让 `post.mjs` 报 `WATERMARK_FORBIDDEN`，素材署名请写到报告或发布说明，详见[无水印规则](WATERMARK.md)。

`motion.version: 2` 的项目还有一道硬门禁：正式 `post.mjs --task` 会在渲染前重新运行运镜量测，要求 `motion-acceptance.json` 逐镜签认；缺验收、`DEVIATION`、摘要过期都不会创建输出目录。先按 [MOTION-ACCEPTANCE.md](MOTION-ACCEPTANCE.md) 做交付后的实际回放与签认，不能把候选配额当达成证明。

资产搜索的本地排序入口在固定 Edit 的 `asset-workshop rank-search`，使用前按 [资产搜索与制作](ASSET-SEARCH.md) 设置资产工坊目录并安装随仓的隔离 Python；`derive/composite/inspect` 等制作工序也已随固定 Edit 附带，本轮不需要另起资产服务。
