# 酷炫运镜交付门禁（motion.version 2）

`motion.version: 2` 的 30% 酷炫配额只证明**候选里选了足够多的 cool 镜头**。它不能证明生成结果真的拍了。HappyWan 请求没有相机轨迹参数，运镜只能写在受审提示词里；`motion-report` 的二维背景代理对 v2 的复合/装置运镜也通常只能给 `UNVERIFIED`。因此，**没有额外门禁时“配额通过”会被误当成“成片达标”**。

现在 `post.mjs --task` 在渲染前强制执行以下门禁，不能跳过：

1. 读取候选；若 `candidate.motion.schema === 'edit-mini/motion-v2'`，先重新跑一次 `motion-report.measureTask`（重新验原账、G7、审稿、逐镜 SHA、媒体）。
2. **任何 `report.shots[].status === 'DEVIATION'` 一票否决**，不管是否有审稿人签过。
3. 必须有 `$DIR/motion-acceptance.json`。没有、时间戳缺失、关联摘要过期、有镜未签名、`pass!==true`、缺时间点证据或理由不足，渲染都不会开始，输出目录也不会创建（错误码 `MOTION_ACCEPTANCE_*`）。
4. `UNVERIFIED` 不是通过，也不是失败；它只能由**成片后回看真实交付媒体的审稿人**逐镜签认。所有镜头（包括非 cool）都必须有可追溯的通过记录。签认必须引用 `reportDigest`；验收回执在 `post.mjs` 的标准输出 JSON 的 `motionGate` 字段中。

门禁代码：`motion-gate.mjs`；调用点：`post.mjs` 的 `renderTask`；报告生成：`motion-report.mjs`。旧 `motion.version:1` 项目和无 motion 的旧稿不受影响。

## 正式流程

```sh
umask 077
cd /path/to/edit-mini

# 1) 用正式 post.json + 已结算任务生成报告；不要在渲染后才做这一步
node motion-report.mjs "$DIR/post.json" --task "$DIR" > "$DIR/motion-report.json"

# 2) 取出现成的、与本次报告绑定的待填模板
jq '.acceptanceTemplate' "$DIR/motion-report.json" > "$DIR/motion-acceptance.json"
chmod 600 "$DIR/motion-acceptance.json"
```

把 `reviewer`、`reviewedAt` 和每镜的 `pass` / `evidence` / `reason` 填完整。审批人须在播放器里看**实际结算原片**（对照报告的 `beats[].frames`），而不是读提示词或只看计划。`evidence` 至少 24 字符且必须写至少一个时间数字（如 `0.5–2.0秒`、`1.25s`）；`reason` 至少 12 字符。`measurementStatus` 必须等于当前报告的状态，不要手改。

```json
{
  "schema": "edit-mini/motion-acceptance-v1",
  "digest": "<G7/候选摘要>",
  "motionDigest": "<candidate.motion.digest>",
  "reportDigest": "<motion-report.reportDigest>",
  "reviewer": "实际审稿人",
  "reviewedAt": "2026-12-19T08:00:00.000Z",
  "shots": [
    {
      "shotId": "S02",
      "motionId": "B1",
      "name": "长焦压缩动态视差",
      "cool": true,
      "measurementStatus": "UNVERIFIED",
      "pass": true,
      "evidence": "0.5–2.0秒眼镜主体基本保持大小，背景窗格与远岸相对镜框向左移动；……",
      "reason": "逐段回放后确认透镜纵深的视差和两层速度差，和 B1 的时间窗一致。"
    }
  ]
}
```

（示意，实际必须覆盖全部镜头。不要把某个镜头没实际看到的效果写成 `pass:true`。若审稿结论是否决：按该镜 `fallback` 改稿，新任务/新候选重新走完独立审阅，不能覆盖原 G7。）

```sh
# 3) 通过后正常发布；门禁通过时会多出 motionGate 回执
node post.mjs "$DIR/post.json" "$DIR/master" --task "$DIR"
```

## 为什么报告摘要不能乱改

`motion-report` 在原有报告后加了 `reportDigest`（对报告主体的 fingerprint）和 `acceptanceTemplate`。门禁从内存重新测量后计算同一摘要，并比对 `motion-acceptance.json`；修改报告里的状态、镜头摘要、来源摘要都会报 `MOTION_REPORT_DIGEST` 或 `MOTION_ACCEPTANCE_REQUIRED_OR_STALE`。`reportDigest` 与 `acceptanceTemplate` 本身不参与摘要计算。

## 边界

- 门禁保证“没有做量测与人工正式签认的 v2 成片不能进入正式 `post --task` 交付”；它不把模型变成真正的相机控制，也不能把 `UNVERIFIED` 变成 `CONSISTENT`。
- 独立审阅人的真实播放观察仍是不可省略的环节；这只是与 G6/G7 同级的结构化留痕，不能替代判断。
- `post.mjs` 不带 `--task` 的本地独立后期路径不在此门禁内，不得用于冒充正式生产。
- 若门禁失败：**不要改账本、覆盖 G7、删摘要或伪造 `measureTask` 的输入**。重跑 `motion-report`，按实际结论签；不合格镜头改稿新做。

## 回归

`motion-gate.test.mjs` 覆盖：缺验收、摘要过期、`DEVIATION` 一票否决、缺镜/伪状态/空证据等。`post.test.mjs` 覆盖：v2 没有 `motion-acceptance.json` 时 `post --task` 在创建输出目录前失败。`motion-report.test.mjs` 验证报告摘要与模板。
