# 从简报生成本机待审稿

`init.mjs` 接收一份分镜稿和操作者已有的授权文件，在 Edit 里调用 `edit.video.workflow.plan`。它会核对原话、时长、预算、商品证据和选角。随后运行 `service.mjs prepare`，得到逐镜待审稿。这两步都不发单，不创建审批意见，不发外部消息。

新项目在简报中写 `"motion":{"version":2,"genre":"travel","intensity":"bold"}`：`plan` 自动从 31 条[高级酷炫运镜](ADVANCED-MOTION.md)库选型并强制执行至少30%酷炫镜头；`prepare` 还要求通过[年轻力标准](YOUTH.md)。`version:1` 的旧稿与无 `motion` 的旧稿不变。

## 先试无人茶杯短片

在 Mini 仓库根目录执行。把 `EDIT_ROOT` 指向已安装锁定依赖、工作树干净、提交与 [studio.mjs](./studio.mjs) 的 `revisions` 中任一项一致的 WorkLoom Video Edit 检出。用独立的 Node 24 运行，确保它可以加载 Edit 的原生依赖。

```sh
MINI="$(pwd -P)"
export EDIT_ROOT="/absolute/path/to/edit"
node --test write.test.mjs init.test.mjs
```

测试从 [example.json](./example.json) 读取两镜茶杯分镜，加入虚构需求，在临时私有目录规划 14 秒无人短片。测试只传入离线夹具和虚拟业务空间，验证待审稿的镜数、时长与空参考图。没有 Edit 或缺少 `tsx` 时，依赖 Edit 的测试显示跳过。其余离线测试仍可独立运行。

## 一、准备简报和分镜

真实任务使用两个仓库以外的私有目录。以下各段在同一终端执行。所有路径应为无软链的真实绝对路径。目录权限用 0700，授权文件和任务文件用 0600。

```sh
umask 077
WORK="$HOME/.workloom/mini-inputs/one-project"
mkdir -p "$WORK"
DIR="$WORK/task"
AUTH="$WORK/authority.json"
```

`$WORK/request.json` 只放创作资料。无人示例可以写成下面这样。

```json
{
  "intent": "做一支14秒的虚构茶杯短片，全片无人出镜。",
  "seconds": 14,
  "style": "清晨自然光，青绿与琥珀色相映",
  "facts": [],
  "character": "none",
  "cast": [false, false]
}
```

保留原话，按实际任务填写时长和资料。每镜必填 `subject`、`cast`、`scene`、`action`、`line`。无台词明确写 `null`。可选项和别名由 [plan.mjs](./plan.mjs) 统一定义。顶层 `cast` 数组可锁定逐镜出镜安排。明确实名角色时，`character` 用其档案 ID，至少一镜为 `true`。

默认离线。第一条命令打印写作指令，Agent 按指令将分镜保存为 `$WORK/response.json`，正文只含 `{"beats":[...]}`，也可用 `shots` 或直接给出数组。第二条命令输出 Mini 分镜稿。

```sh
node "$MINI/write.mjs" "$WORK/request.json"
node "$MINI/write.mjs" "$WORK/request.json" --response "$WORK/response.json" --out "$WORK/draft.json"
```

遇到缺项时，只补报错列出的镜号和字段。例如第二镜少场景和台词，使用 `{"S02":{"scene":"窗边的木桌","line":null}}`，在第二条命令中加 `--fix "$WORK/patch.json"`。已有字段、其他镜头和顶层条件不能借补丁改写。若模型遗漏已指定角色的出镜安排，应先找回原获准的 `cast` 数组。已有符合上述结构并包含 `intent` 和 `beats` 的分镜稿可以直接交给初始化程序。

可选的本地模型路径仅在显式指定 `--local` 时使用。运行前先按 [Ollama 的本机模式说明](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) 在服务端禁用云功能并重启服务，将 `LOCAL_MODEL` 设为本机已经安装的模型名。使用下面的命令代替手工导入。

```sh
node "$MINI/write.mjs" "$WORK/request.json" --local "$LOCAL_MODEL" --out "$WORK/draft.json"
```

仅访问本机 `127.0.0.1:11434`。先核对 [服务云功能状态](https://github.com/ollama/ollama/blob/main/api/client.go) 和[本机模型列表](https://docs.ollama.com/api/tags)，再调用[非流式 JSON 生成](https://docs.ollama.com/api/generate)。如果实验性的 `/api/status` 不可用、云功能开启、模型未安装或属于远程模型，程序在发送简报前停止。最多额外请求一次，仅补缺失的必填字段。请使用受信任的本机服务，默认离线模式完全不连接 Ollama。

全片地点、场地和口播语言可以分别使用 `location`、`scene`、`language`。参考[语言与字幕](LANGUAGE.md)。涉及场景供图时使用新版 Edit 检出，先完成初始化，再按[场景图片](SCENES.md)准备项目内图片。不要在镜头字段里加入图片路径或授权。

## 二、核对外部授权

`$AUTH` 由实际获授权的操作者在私有目录提供。文件不得带有 API 密钥。程序只核对字段和范围，无法判断陈述是否真实。授权原件按字节保留。不要用测试夹具申请生产。

| 字段 | 要求 |
|---|---|
| `uid` | 当前本机用户数字 UID |
| `projectId` | 本次真实项目 ID，8 至 120 个英文字母、数字、下划线或连字符。续办不得更换 |
| `intent`、`authority` | 原话逐字匹配分镜稿，授权依据须真实、非空且覆盖本次操作 |
| `capFen` | 该项目视频费上限，整数分，覆盖预计视频费且最多 2000 分 |
| `otherFen`、`taskCapFen`、`expiresAt` | 生产授权三项须齐全。其他费用计入已用、在途和未核实费用的上界。项目上限加其他费用不得超过任务上限，任务最多 3000 分。到期时间须为未来 24 小时内的 UTC ISO 时间，结尾为 Z |
| `imageCapFen` | 可选，默认 0。显式选择付费出图时，单独预留的图片费上限，单位为整数分。视频上限、图片额度和其他费用之和不得超过同一任务总额。不要在其他费用中重复计入这笔预留 |

只做离线预览时同时省略生产授权三项及图片额度，无法通过付费资格校验。初始化不会自动增加额度或延长授权。当前 Mini 的 Edit 交付规格固定为竖屏 9:16、HappyWan 480p、24 帧、原生声音、烧录字幕、片头封面、无标题卡。按 [plan.mjs](./plan.mjs) 的每秒 30 分估算，预算上可承载 5 至 66 个整秒；对外的产品规格为默认 30 秒、最长 60 秒（60 秒为 1800 分），较低项目额度会进一步限制。其他时长仍可单独做分镜预览。规格不符时应保留真实需求并停止本入口，不调整原片长度或分辨率凑预算。

## 三、初始化

### T2V 无人文生视频

`character` 省略或为 `none`，每镜 `cast=false`。不传肖像清单。无商品且无现实主张的虚构片可以省略证据包，程序会写入空来源和使用限制。

```sh
cd "$EDIT_ROOT"
node --import tsx "$MINI/init.mjs" --brief "$WORK/draft.json" --authority "$AUTH" --dir "$DIR"
```

### R2V 单人参考图

先核查本次真人肖像授权及选用版本。使用 Edit 的 `docs/video-task-authorization.md` 与 `scripts/tools/happywan-portrait-manifest.mts`。操作者提供的私有决策文件须包含以下九项。

- `tenantId` 为 `local-<uid>`，`workspaceId` 为 `edit-mini-<uid>`，`taskId` 等于本次 `projectId`。
- `characterId` 与分镜稿角色一致，`version` 为获准的当前有效版本整数，`ownerStatement` 为本人真实授权依据，`rawIntent` 原样保留本次原话。
- `modelId` 为 `happywan`，`purpose` 为 `video-reference-only`。肖像使用不包含声音模仿或对外发布授权。

已有本任务对应清单时直接使用原目录。仅在本次清单尚未生成且确有授权时执行以下两条准备命令。

```sh
cd "$EDIT_ROOT"
mkdir -p "$DIR/private"
node --import tsx scripts/tools/happywan-portrait-manifest.mts \
  --decision "$WORK/portrait-decision.json" --out "$DIR/private/manifest.json"
```

随后初始化。独占绑定保存在清单所在目录，不能通过搬移、复制或重建清单改变绑定。程序先核对角色、原话、任务和工作区，然后调用 Edit 的原生肖像校验。无人镜头必须保持 `cast=false`。

```sh
node --import tsx "$MINI/init.mjs" --brief "$WORK/draft.json" --authority "$AUTH" \
  --dir "$DIR" --manifest "$DIR/private/manifest.json"
```

### 商品与现实主张

在以上任一初始化命令中增加 `--evidence "$WORK/evidence"`。商品片须在简报填入 Edit 内置商品档案 ID `product`，用 `facts` 列出已有核准事实，另用 `approvedLines` 数组给出逐字核准的台词。未给出该数组时，商品台词只能逐条照录 `facts`。禁用台词时使用空数组和 `line=null`。

证据包顶层须有 `facts.json`。其中 `limits` 写明使用限制，`sources` 每项包含顶层简单文件名 `file`、原件 SHA-256 小写十六进制摘要 `sha256`、原文中可逐字找到的引文 `quote`，引文去掉首尾空白后至少四个字符。带商品时还须提供 `productSha256`，对应 Edit 的 `bundles/ai-video/library/products/<product>/profile.json` 原始字节。商品或事实主张至少关联一份来源。

允许 UTF-8 文本，扩展名为 md、txt、html、json，每个文件不超过 4 MiB。工作副本统一命名为 `source-1.txt` 等，保持原扩展名、字节与摘要，避免来源冒充评审文件。匹配摘要和引文不能判定营销语义，仍须人工或监制核对实际主张与证据。

## 四、生成待审稿

成功后检查 `brief.json`、`route.json`、`facts.json` 和 `private/authority.json`。重复初始化只接受相同字节。已进入审核或提交的任务保留原项目、原账本和回执，禁止换目录重投。

在受信任的 Edit 环境中提供本次批准的北京业务空间 `HAPPYWAN_WORKSPACE_ID`，用于编译请求摘要。预览无需供应商密钥。

```sh
cd "$EDIT_ROOT"
node --import tsx "$MINI/service.mjs" prepare "$DIR"
```

回执给出待审稿的路径、摘要和镜头数。核对逐镜台词、人物出镜和参考图、总时长、商品事实、原生声音与画幅。待审稿只供后续审核，缺少独立评审、逐镜资格或有效费用授权时不得提交。初始化会把原始输入摘要和 Edit 提交号写入 `private/input-pin.json`，不会生成审稿意见、审批凭据或视频。改稿按[原任务续修](RESUME.md)办理。
