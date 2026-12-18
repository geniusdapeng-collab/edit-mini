# 地点、出镜、语言与正式字幕

一段片子共用同一地点、场景或发声语言时，在简报顶层指定即可。逐镜仍只需填写主体、是否有人出镜、具体空间、动作和台词。下面的例子可以直接保存为 `draft.json`，在 Mini 根目录运行 `node plan.mjs draft.json` 离线检查。

```json
{
  "intent": "拍一支七秒的虚构茶园短片，全片无人出镜。第二镜用英语旁白。",
  "seconds": 7,
  "language": "en",
  "style": "清晨自然光，青绿与琥珀色相映",
  "location": "山坡上的茶园",
  "scene": "同一座木屋及窗外相邻的茶垄",
  "facts": [],
  "beats": [
    {
      "subject": "一片茶树嫩叶",
      "cast": false,
      "scene": "木屋窗外",
      "action": "露珠滑落，叶片轻弹",
      "line": null
    },
    {
      "subject": "白瓷杯里的茶叶",
      "cast": false,
      "scene": "窗边的木桌上",
      "action": "茶汤注入杯中，茶叶渐渐舒展",
      "line": "It's morning. Slowly enjoy your tea."
    }
  ]
}
```

## 写作和预览

- `location` 写全片地点，`scene` 写全片环境。两者可分别省略。每镜 `scene` 仍须写具体空间。预览和正式请求会同时保留全片要求与本镜描述。文字设定本身不会发起搜图、出图或证明场地真实性。需要指定图片时按[场景图片](SCENES.md)办理。
- `cast` 按镜判断。主持人开场、羊群空镜、主持人收尾可以用 `[true,false,true]` 锁定顺序，并按[初始化](INIT.md)绑定角色。空镜的旁白写到 `line`，静默镜头明确写 `null`。无人镜头若描述“一名男子走进画面，双手举杯”，会提示镜号和冲突字段。“没有人入画，山羊低头吃草”可以保留。此项检查只覆盖明确的人物和动作词，仍需核对隐含的人物、歧义和最终画面。
- `language` 默认为 `zh`，按每秒约 4.2 个非标点、非空白字符估算。选 `en` 时，请直接填写英语台词，镜头描述仍可使用中文。每秒约 2.5 个词，缩写、带连字符的词和小数按一个词计。程序保留原文，不翻译。中英文有声镜头各另留 0.65 秒，向上取整，最短 2 秒。无台词镜头最短 3 秒。整片时长不够会报错。
- 上例第一镜 3 秒，第二镜 4 秒。英语口播或旁白也会写入生成提示。语速、重音、发音、真实停顿与口型最终以回听、观看原片为准。
- 台词会用于烧录字幕，不能含花括号、反斜杠或不可见格式符。英语单个词连同紧邻的标点最多 26 个字符。请在送审前检查超长单词或长串数字。

## 从已审台词制作正式字幕

在[审核和生成](PRODUCTION.md)完成后使用 `--task`。原任务目录须有当前版本产生的输入锁定记录、带逐镜原文和起点的终审候选、审核记录、授权与原片回执。本机原账本的相关镜头均须已经结算。后期只读核对已有记录，不请求生成，也不重开过期的付费授权。

先试听各镜。下例仅适用于上面那份七秒分镜，`DIR` 为真实任务的私有绝对路径，`MINI` 为本仓根目录。脚本从原片回执读取时长和摘要，按实际停顿调整字幕起止秒数后再执行。重复运行不会覆盖已有配置。

```sh
node --input-type=module - "$DIR" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.argv[2]
const clips = ['S01','S02'].map(shotId => {
  const {seconds,sha256} = JSON.parse(readFileSync(join(dir,shotId+'.receipt.json'),'utf8'))
  return {file:join(dir,shotId+'.mp4'),seconds,sha256}
})
const captions = [
  {shotId:'S02',start:3.1,end:4.5,text:"It's morning."},
  {shotId:'S02',start:4.6,end:6.9,text:'Slowly enjoy your tea.'}
]
const spec = {clips,title:'Morning Rituals',kicker:'Tea',captions}
writeFileSync(join(dir,'post.json'),JSON.stringify(spec,null,2),{flag:'wx',mode:0o600})
JS
node "$MINI/post.mjs" "$DIR/post.json" "$DIR/master" --task "$DIR"
```

| 核验项 | 规则 |
|---|---|
| 原片 | `clips` 按已审顺序列出每镜原件的真实绝对路径、`seconds` 与 `sha256`。如附 `shotId`，也要对应。核对逐镜任务号、请求、结算和回执，再对实际解码的副本重算摘要。 |
| 字幕 | 各条填写 `shotId`、`start`、`end`、`text`。时间按全片秒数，不能出本镜、重叠或短于 0.1 秒。每镜可分多条，依次还原已审台词。保留大小写、数字、标点和英文词界。空白按排版处理。无台词镜头不放字幕。 |
| 排版 | 自动沿用已审语言。英文标题每行最多 14 个字符，字幕每行最多 26 个字符，各最多两行。自动换行保留完整单词。放不下时分成多条带时间的字幕，勿删字。中文标题和字幕各最多 16 和 30 个字符。 |
| 文案与结果 | `title`、`kicker` 与可选 `credit` 独立于口播，需另审。命令回执的 `source` 记录项目、语言、终审候选和审核摘要、字幕摘要、逐镜时间和原片摘要。程序不做自动语音识别，须试听成片检查同步。 |

自有素材可按[独立后期](PRODUCTION.md)运行，不带 `--task`。可在独立配置顶层填写 `"language": "en"` 启用英文排版。独立模式没有正式任务的来源回执。旧项目缺少逐镜原文时保留原稿和原片，按原版流程复核，勿改写历史回执或重新发单。
