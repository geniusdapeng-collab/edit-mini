# 资产搜索与制作（Edit Mini P0 接入）

Edit Mini 的正式资产搜索由固定 Edit 依赖里的 `asset-workshop rank-search` 提供；不新增服务器、数据库或账号。旧 `scene.mjs` 公共场景搜图保留，不用它替代本地资产库。

## 前置

在 `edit-pinned` 根目录执行，并设置本机受信环境：

```sh
export EDIT_ASSET_WORKSHOP_ROOT=/absolute/private/workshop
export EDIT_ASSET_TENANT_ID=local-…
export EDIT_ASSET_WORKSPACE_ID=edit-mini-…
export EDIT_ASSET_INBOX=/absolute/private/inbox   # rank-search 的 reference.file 也相对这里
```

`rank-search` 需要本地 Python 资产引擎。首次使用一次安装固定版本（仓库已随带摘要锁）：

```sh
cd vendor/workloom-asset-core
uv sync --locked --python 3.12
cd ../..
# 可选自检（非零就是未装好；不要当成功）
node --import tsx scripts/tools/asset-workshop.mts engine --input /tmp/self-check.json
# {"operation":"self-check","params":{},"files":[]} -> 0 或 ASSET_ENGINE_INSTALL_REQUIRED
```

没有安装时 `rank-search` 只会在真正需要引擎时报错（ASSET_ENGINE_INSTALL_REQUIRED），不会悄悄退回旧精确搜索。

## 搜索

```json
{
  "purpose": "edit.reference",
  "projectId": "short-01",
  "kind": "product",
  "text": "红色包装 新版本 350mL",
  "must": {"skuId": "ivory-350", "packId": "B", "view": "front", "origin": "photo"},
  "prefer": {"clearArea": "right"},
  "limit": 5
}
```

```sh
node --import tsx scripts/tools/asset-workshop.mts rank-search --input query.json
```

- `kind` 可省略（character/product/scene）；`must`、`prefer` 用 Assets `retrieval.py` 的规则；`text` 搜名称、字段和 `claims` 的 evidence；返回 `score/signals/ranks/nearDuplicateOf`。
- 以图查询：`"reference":{"file":"old.jpg","regionNormalized":[0.2,0.3,0.5,0.4]}`（`file` 相对 `EDIT_ASSET_INBOX`）。此时为把字节交给隔离 Python，候选窗口最多 23 张，`bounded:true` 表示只重排了窗口；文字查询不受此限。旧 `similar` 仍是 dHash 的近似比较。
- 搜索只读工作区里的当前可用正式版本，不访问团队平台、外网，也不改档案。返回的 `revisionId`、`view` 仍需照常走 `plan` → `bind` → `read`；搜索分数不是使用授权。
- 只读候选可再 `read` 原图并人工核对后才制作。

## 资产制作

已随固定 Edit 附带的 Assets 制作/质检引擎（不用重写）：

- `engine` 工序：`scene`、`character`、`turntable`、`derive`、`composite`、`inspect`、`pose`、`extract`、`frames`、`catalog-jpeg`。
- 具体 JSON 与坐标约定见 `edit-pinned/docs/asset-workshop.md` →「离线制作和资料提取」；素材的 `draft → review → publish → bind` 状态机不变，引擎产物只是候选。
- `derive`/`composite` 的 `protect` 锁定商品标签、Logo 等不可动区域；`inspect` 的锚点/连续性结果只是筛查线索，仍需复核。

这版没有接：全库向量索引（`index.py` 依赖 PostgreSQL/pgvector）、团队搜索（受现有 `assets/search.py` 消费端精确过滤 bug 影响）、大型生图/三维/声音平台工序。保留到后续。
