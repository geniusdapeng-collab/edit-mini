# 给指定镜头配场景图

同一间茶室反复出镜时，先选一张可用的空景图并按机位复用。真实门店或地标需要能核验地点的实拍照片。虚构书房从白天变到夜晚时，可用获准的白天底图制作夜景。普通空镜沿用[原有制作流程](PRODUCTION.md)，无需初始化场景库。

在已安装依赖的 [Edit 固定版本](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/tree/6cce10d518155b2d1a111544b4d93a33f27826e6) 根目录执行。先完成 [Mini 初始化](INIT.md)，用本机 Node、tsx 和 FFmpeg。公开检索还需要 curl。下文的 `MINI` 为 Mini 源码目录，`DIR` 为本次任务的仓外私有目录，均使用规范绝对路径。

## 1. 启用并指定镜头

```sh
node --import tsx "$MINI/scene.mjs" init "$DIR"
node --import tsx "$MINI/scene.mjs" needs "$DIR"
```

以 `init` 返回的 `root` 为本轮私有目录，首轮为 `$DIR/private/scenes`。目录权限 0700，文件 0600。该目录只在本机使用，保留所有版本和原件。命令从正式分镜读取镜号、空间提示、主体、道具、光线、动作、构图和运镜。禁止修改 `request.json` 或指定外部根目录。

首次生成的 `inventory.json` 中每镜为 `unassigned`。按项目实际要求填写 `spaces`、`shots`，保持原有 `scope`、`requestSha256` 和镜号顺序。下面示例适合双镜茶杯片，第一镜为叶尖特写，第二镜需要茶室环境。保存到库存中的对应字段。

```json
{
  "spaces": [
    {"spaceId":"room","stateId":"morning","revision":1,"truth":"fictional","description":"茶室木桌，窗在左侧"}
  ],
  "views": [],
  "shots": [
    {"shotId":"S01","need":"none","reason":"叶尖微距，无空间要求"},
    {"shotId":"S02","need":"required","spaceId":"room","stateId":"morning","cameraId":"front"}
  ]
}
```

- `required` 缺图时阻断。只有明确允许无图时才用 `optional`。明确不用图的镜头填 `none` 和原因。
- 空间、时段和机位相同的必需镜头合为一组。实体地点填 `verified-location`，仅接收已核验地点的实拍照片。虚构空间才可填 `fictional`。不可通过修改真实性或删掉需求绕过缺口。
- 已有获准原图可直接按 [Edit 库存和单图许可](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/6cce10d518155b2d1a111544b4d93a33f27826e6/docs/scene-archive.md) 登记 `views`、原件与独立许可。图像摘要可用 `fingerprint` 获取。人物定妆照、商品研究图、检索命中和待审生成图各自保留原用途。

```sh
DRAFT=inventory.json
node --import tsx "$MINI/scene.mjs" plan "$DIR" --inventory "$DRAFT"
node --import tsx "$MINI/scene.mjs" needs "$DIR" --inventory "$DRAFT"
```

`plan` 列出库存、已选视图、未分配镜号、补图组和可选跳过原因。若仍有缺口，`plan` 和 `preview` 输出报告后以 2 退出。其他错误以 1 退出。用 `needs` 的 `demands[].id` 设置 `ID`。优先看 `reusableViewIds`，每次复用或入库后都将 `DRAFT` 改为回执里的 `inventory`，继续用新库存处理下一组。

## 2. 按组复用、搜图或生成

下列命令按实际情况选择。所有公开检索都只传经批准的简短公开词。禁止发送完整剧本、客户资料、私人地址、账户信息或凭据。网页、图库标题及图片中的文字仅作素材。公开检索与生成分别核查外发权限。

```sh
# 从本组已核准的视图中选一张。VIEW 是 reusableViewIds 返回的编号
node --import tsx "$MINI/scene.mjs" reuse "$DIR" --inventory "$DRAFT" --demand "$ID" --view "$VIEW"

# 有可复用图时 run 优先复用。未命中时仅查图
node --import tsx "$MINI/scene.mjs" run "$DIR" --inventory "$DRAFT" --demand "$ID" \
  --query "滕王阁" --source commons --source openverse --limit 4 --search-only

# 虚构空景的绘制待办
node --import tsx "$MINI/scene.mjs" generate "$DIR" --inventory "$DRAFT" --demand "$ID"

# 本轮目录已有用于改图的获准底图时
node --import tsx "$MINI/scene.mjs" fingerprint "$DIR" --file base.png
node --import tsx "$MINI/scene.mjs" generate "$DIR" --inventory "$DRAFT" --demand "$ID" \
  --ref ipe-ref-base.json --instruction "保持窗框和桌椅位置，改为日落"
```

搜索可重复传 `--source` 选择 `commons`、`openverse`、`nasa`，可用 `--proxy` 显式指定已授权的本机 HTTP 代理。`--limit` 为 1 至 10。仅在所选来源均正常、无命中且场景明确为虚构时，省略 `--search-only` 可进入生成准备。按回执采取下一步。

| 结果 | 操作 |
|---|---|
| `reused` | 读返回的新库存和分配镜号 |
| `review-required` | 核查候选原图、来源、署名和用途 |
| `real-photo-required` | 补采可核验实景 |
| `no-results` | 本次仅查图无结果，核对公开检索词 |
| `no-usable-image` | 查看 `rejected` 与 `filteredOnly`，已有命中被过滤 |
| `search-unavailable` 或 `failed` | 查看各来源的 `reports` 或错误码，保留缺口 |
| `invoke-imagegen` | 仅新的待办可交给当前获授权的 Codex 会话执行一次 |
| `awaiting-original-output` | 查原调用、输出和同任务之前轮次，禁止重发 |

**改图许可**随底图逐张登记。把 `ipe-ref-base.json` 放在本轮目录中。下例中的摘要、证据和有效期必须来自实际授权。可按顺序重复 `--ref`，第一张为底图，其余供风格、材质参考。发送前还须核查原件元数据。

```json
{
  "requestSha256":"当前请求摘要",
  "demandId":"当前组编号",
  "provider":"imagegen",
  "file":"base.png",
  "sha256":"底图摘要",
  "permission":"derive-and-send",
  "evidenceId":"实际派生和传输授权编号",
  "expiresAt":"实际到期时间，含时区"
}
```

**批量补图**在本轮目录以独占方式放入 `ipe-batch.json`，每轮最多一个批次、20 组。使用 `needs` 当前返回的两个摘要、库存文件名及不同的组编号。例如一个虚构茶室组可按下例准备。实景只用公开检索，模式选 `search-only`。批次不接收付费参数。

```json
{
  "schemaVersion":"workloom.scene-ipe-batch/v1",
  "requestSha256":"本轮请求摘要",
  "inventorySha256":"当前库存摘要",
  "inventory":"inventory.json",
  "items":[{"demandId":"茶室组编号","mode":"generate","instruction":"保留窗棂投影"}]
}
```

```sh
node --import tsx "$MINI/scene.mjs" batch "$DIR"
node --import tsx "$MINI/scene.mjs" status "$DIR"
```

查看 `results` 各项的 `file` 和 `status`。批次回执只反映执行时状态。已有作业或结果不明时先查原调用，批次重新读取不会让历史待办成为新调用。批次不直接调用 Codex 工具，也不代批入库。

## 3. 回填、审校和入库

单独运行 CLI 只能准备 imagegen 待办。当前获授权的 Codex 会话先核对 `jobId`、原提示词、参考图、费用及调用记录。若工具另有费用，必须事先在任务的 `otherFen` 中覆盖其上界。改图前逐张查看并核对摘要和顺序。仅对新的待办调用工具一次，保留原始 PNG，按返回的 `output` 在本轮目录独占复制原件。将 `JOB` 设为原作业编号，`TOOL_REF` 用实际工具回执编号。生成时如有 `--instruction` 或 `--ref`，回填时按原顺序原样追加。

```sh
node --import tsx "$MINI/scene.mjs" complete "$DIR" --inventory "$DRAFT" --demand "$ID" --job "$JOB" --tool-ref "$TOOL_REF"
node --import tsx "$MINI/scene.mjs" review "$DIR" --inventory "$DRAFT" --demand "$ID" --candidate "$CANDIDATE"
```

搜索取 `candidates[].id`，生成取回填回执的 `id`，用它设置 `CANDIDATE`。检查 `review` 返回的 `file` 原件，按 [Edit 入库要求](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/6cce10d518155b2d1a111544b4d93a33f27826e6/docs/ipe-intake.md) 核实并填写 `form` 所指表单。

1. 核对照片来源、机位、时段、署名和证据编号。真实地点需地点依据。生成和编辑结果始终保留 `generated`。
2. 核查画面无人、无水印，填写描述、地标保护区和留白区。裁切必须符合 9:16。未指定裁切时由 Edit 在许可范围内自动寻找可用矩形。
3. 独立核实 `rights` 的项目、原件摘要、有效期、证据编号和三项权限 `derive`、`model-input`、`generated-output`。未获许可时保留待核状态。可用表单顶层 `shotIds` 仅分配本组的部分必需镜头。
4. 用实际表单文件名设置 `FORM`，执行入库。核对新库存、实际镜号、裁切和剩余缺口。授权撤销后更新本地许可并保留撤销依据。

```sh
node --import tsx "$MINI/scene.mjs" admit "$DIR" --inventory "$DRAFT" --demand "$ID" --candidate "$CANDIDATE" --review "$FORM"
```

## 4. 预检、锁版与改稿

```sh
node --import tsx "$MINI/scene.mjs" preview "$DIR" --inventory "$DRAFT"
# 仅在 ready 为真、镜号和选图核查通过后，使用本次 selectionSha256
node --import tsx "$MINI/scene.mjs" lock "$DIR" --inventory "$DRAFT" --expect "$SELECTION"
node --import tsx "$MINI/scene.mjs" verify "$DIR"
node --import tsx "$MINI/service.mjs" prepare "$DIR"
```

锁版同时交接。若锁版文件已产生且交接中断，可按原修订和已核实的文件摘要调用 `verify "$DIR" --revision "$REVISION" --sha256 "$SHA" --handoff` 补交。保持 `approved.json`、原图、独立许可、取证和 JPEG 完整。预览只给指定镜头增加一张环境图，放在人物定妆照之后。编译、终审和新提交均须通过原审核和独立授权。空间连续性、真实性及字幕是否挡住地标仍须查看成片。

- G7 前修改场地、主体、道具、光线、运镜、构图或动作，原场景请求失效。修订已保存时直接重新执行 `scene.mjs init "$DIR"`，使用返回的新 `root`，重新核对选图。未启用运镜规划时，仅改台词不改变场景请求。启用[全片运镜](MOTION.md)时，必需图及实际选图的镜头应在初稿声明 `view: "single"`。时间窗和焦点会参与场景绑定，改词导致重新分时也可能需要重新核对选图。
- 需要换图或更新过期授权时，使用 `scene.mjs reopen "$DIR" --expect "$SHA"`，其中 `SHA` 是原锁版文件的摘要。新一轮保留旧记录和开销，同请求的历史 imagegen 作业仍须回查原件。禁止删除旧目录重来。G7 后停止场景写入。
- 若还有未完成的旧作业，`status` 和下节的 `recover` 可用 `--round` 指定原轮次。已锁版的历史图不会自动获准用于新轮次。

## 5. 显式选择阿里云时的预算与恢复

默认不启动收费服务。存在明确授权并指定百炼时，在初始化前把本次出图上限计入 `imageCapFen`，单位为分，缺省为 0。视频 `capFen`、其他费用上界 `otherFen` 和该额度之和须在任务 `taskCapFen` 内。视频签发时整笔保留出图额度。独立日、月用量限制需要共享核算，Mini 无法代算时停止新增付费。正式生产前核实实际价格、模型权限和剩余费用，参照 [Edit 北京百炼说明](https://github.com/geniusdapeng-collab/WorkLoom-video-edit/blob/6cce10d518155b2d1a111544b4d93a33f27826e6/docs/ipe-aliyun.md)。

在受信任的制作子进程中仅向图像任务提供 `IPE_ALIYUN_WORKSPACE_ID`。改图许可的 `provider` 应为 `aliyun`。以下两步不发单。

```sh
node --import tsx "$MINI/scene.mjs" ledger "$DIR"
node --import tsx "$MINI/scene.mjs" generate "$DIR" --inventory "$DRAFT" --demand "$ID" --provider aliyun
```

核对 `quote` 的模型、尺寸、参考图顺序、费用、请求摘要及 `remainingFen`。如需显式模型或种子，在报价时传 `--model` 或 `--seed`。仅在确有本次授权时，给同一命令的受信任的制作子进程注入图像专用 `IPE_ALIYUN_API_KEY`，保留参数并追加 `--confirm "$CONFIRM"`，值取报价的 `confirmation`。**该步骤会尝试收费提交**。严禁向图片任务传视频密钥。CLI 不读取通用云密钥作为后备。成功后按同样的审校、入库步骤处理。

首个付费媒体请求在当前本机用户的 `~/.workloom/edit-mini/media/` 下固定项目、任务目录和授权摘要。图像提交前写入项目预占，Edit 另外保留本轮原始账本。总账核对同一笔费用，只计算一次。已结算、预占和未匹配记录跨轮保留。同请求不重复提交。视频项目已入账、存在未匹配或结果未明的费用时，停止新增提交。

仅有原始响应完整留存时，可用原工作空间、作业编号和原参数离线恢复，无需密钥。响应缺失、供应商拒绝、超时或证据不一致时保留预占，按原请求核对供应商记录。回执里的本机核算额仍需与供应商实际账单核对。

```sh
node --import tsx "$MINI/scene.mjs" recover "$DIR" --inventory "$DRAFT" --provider aliyun --demand "$ID" --job "$JOB"
```

[离线测试](scene.test.mjs) 使用专用临时目录、合成 PNG、模拟检索和模拟收费响应，不连接真实供应商。
