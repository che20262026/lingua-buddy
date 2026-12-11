# LinguaBuddy 语伴英语 · README 精简版

> 压缩自项目根目录 `lingua-buddy/README.md`（5497 行 / 510 KB，41 章 + 10 个补丁小节），约 4% 行数。
> 该源文件与微信备份中的 `README(3).md` 逐字节相同（MD5 一致），本稿同时适用于两者。
> 保留：定位、模块结论、关键契约、数据与部署事实、诚实边界。
> 删去：逐章 diff 明细、完整代码块、逐条验收流水账、单次排错过程。
>
> 修订说明：本版对应 README(3) 新增的 41.6.17–41.6.22 六个小节。三大变化：
> ① **大文本存储迁移 localStorage → IndexedDB**（本版唯一的架构级改动，断言 1580 → 1616）；
> ② 书架 / 首页 / 复习 / 设置四处 UI 打磨；③ 内容大扩充（公版书 5→129、视频 50→105、新增电影卡）。
> 另：三条大肥鱼改名换性格（萝莉→青春、御姐→工作、社畜→吃饭）。

---

## 一、这是什么

一款**移动端优先、完全本地可跑**的英语学习 Agent 应用：

> 粘贴一段英文 → 分析主题/词汇/语法 → 生成原创角色场景 → 与 AI 多轮对话 → 即时温和反馈 → 会话报告 + 间隔重复复习。

- **难度双轨**：CEFR × 雅思口语 Band 4.0–9.0，六档段位按官方四维度（FC / LR / GRA / PR）设计，直接决定句长、用词、提示与反馈维度。
- **发音可测**：录音经 Web Audio 提取语速、停顿、语调起伏、清晰度，换算 FC / PR 练习参考分（明确不冒充官方评分）。
- **五条学习路径**：场景对话 · 文学研读 · 文化视频 · 词场背词 · 大肥鱼自由对话。
- **三条辅助体系**：统一成长系统（XP/等级/连续/成就）· CEFR 等级层 · China Learner Track 本土资源库。
- **三条铁律**：品牌与素材全原创；默认零后端、零密钥（Mock 可完整跑通）；旧数据零破坏（迁移一律幂等、旧键一字不改）。

> 注：自 README(2) 起，正文开头删掉了「一句话定位 / 难度说明 / 原创声明」三段（只剩标题与一句 slogan），此处按上一版保留，事实未变。原文第二节的文件树也未随 41.6.x 更新，新文件以本稿架构节为准。

---

## 二、快速开始

```bash
cd lingua-buddy
npm install
npm run dev          # 开发预览 http://127.0.0.1:5173
npm run build        # tsc --noEmit + Vite 生产构建 → dist/
npm run preview      # 预览产物 http://localhost:4173
npm run smoke        # jsdom 端到端冒烟 + 纯函数单测（必须先 build）
```

| 场景 | 做法 |
| --- | --- |
| 本地全栈联调 | `npm run dev:full`（Express 3001 + Vite 5173，同一份 handler） |
| 零 Key 联调 | `npm run dev:mock` / `-- --no-key`（内置假上游） |
| 局域网/手机测试 | `npx vite --host 0.0.0.0 --port 5173`，用局域网 IP + 二维码页扫码 |
| 桌面一键启动 | 桌面 `LinguaBuddy 语伴英语.lnk` → `start-app.cmd` 探活 → 未运行则起 Vite → 显式选浏览器打开 |

注意：

- 开发/预览**只绑 `127.0.0.1`**，不对外暴露端口（也降低安全软件误报）。
- `dist/index.html` 不能直接双击打开（`file://` 下 ES Module 受 CORS 限制）。
- 麦克风相关功能需在 `localhost` 或 HTTPS 的**独立标签页**里用；预览 iframe 常因权限策略失效。

---

## 三、五条学习路径

| 路径 | 入口 | 做什么 | 产出落点 |
| --- | --- | --- | --- |
| **场景对话** Dialogue | 首页对话区 → 粘贴/上传/示例 → 分析 | TextAnalyzer 出主题·CEFR·词·短语·语法·≥3 场景；选场景与角色后 AI 先开口，6 轮可完成；每轮回复+可折叠反馈+提示+朗读 | 报告 / 错题本 / SRS 队列 / XP |
| **文学研读** Literary | 书架（信息流）→ 阅读 | 5 本精读基线书全文 + 129 本公版书目录；原文/分级简化/双语注释三视图；旁侧 60 条牛津式词典；章末苏格拉底研讨（引导者不扮演角色） | 批注/书签/进度 + 新词入复习队列 |
| **文化视频** Culture | 文化页（信息流）→ 观看 | 白名单平台官方嵌入（点击才加载 iframe）；50 条种子 + 55 条 playlist-only = 105 条 + 20 部电影卡；背景卡 + 短引用 + 分段；看完进 4 轮观后讨论（观点 + 语言双反馈） | 收藏表达 / 观后小结 / 复习队列 |
| **词场** Word Lab | 词场 → 选库 → 学习 | 7 个分级词库（初中 3500 → 雅思 7.5，共 352 词，分片加载）；S0 限流 → S1 猜义 → S2 验证 → S2.5 跟读 → S3 拼写 → S4 结算 → S5 排程 | 阶梯进度 / 易错本 / 统一 SM-2 队列 |
| **大肥鱼** Free Talk | 首页对话区按钮 | 6 条人设锁死的鱼，脱离剧本闲聊；结束发一次 `{feeling, pronunciation}` 反馈；桌面悬浮宠物四态 | 仅发一次 XP，**不写**学习记录与队列 |

关键设计点：

- **文学**：绝不把整本书塞进一次调用。payload 只有「单章 + 1–2 句前情 + 卡片 + 问题 + 历史 + 难度」；`validateEvidence()` 把未逐字命中本章原文的引文直接剔除，机制上杜绝编造情节。
- **文化**：只走白名单 + 官方域名嵌入，永不 `search.list`、不抓流、不下字幕；不可嵌入则降级为「新窗口打开原页面」。11 个可验证播放列表、4 个频道白名单。
- **词场**：每日新词硬上限 10–15（默认 12）、单场 5 词，满额后**所有学新词入口禁用**；S3 书写阶段刻意隐藏词形（只给释义/配图/发音）；艾宾浩斯 6 级毕业后并入同一套 SM-2，统一以 `source` 区分来源。
- **大肥鱼**：人设 Prompt 锁在**服务端**防 OOC；仅 8 次/分钟；对话只存内存，不新增任何存储键。六鱼现行名单：精灵(US/少年)、青春(US/青年)、工作(GB/成年，职场黑话 Circle back / Touch base)、吃饭(GB/成年，Yum! / Nom nom!)、摇滚(US)、冲浪(AU)。

---

## 四、难度、评测与成长

### 雅思六档（教学近似，非官方换算）

| 档 | Band | CEFR | 核心目标 | AI 回复 | 建议轮次 | XP |
| --- | --- | --- | --- | --- | --- | --- |
| b4 | 4.0–4.5 | A2 | 把话说完整，允许停顿 | 1 句 / ~8 词 | 4 | ×0.9 |
| b5 | 5.0–5.5 | B1 | 用连接词连成段 | 2 句 / ~11 词 | 5 | ×1.0（默认） |
| b6 | 6.0–6.5 | B2 | 展开、举例、改述 | 2 句 / ~14 词 | 6 | ×1.15 |
| b7 | 7.0–7.5 | C1 | 有立场有层次 | 3 句 / ~17 词 | 6 | ×1.3 |
| b8 | 8.0–8.5 | C1+ | 长段连贯、语用细微 | 3 句 / ~20 词 | 7 | ×1.5 |
| b9 | 9.0 | C2 | 毫无准备痕迹 | 3 句 / ~22 词 | 8 | ×1.7 |

联动：选雅思档一次同步 `ieltsLevel / difficulty / correction / profile.cefr`；选 CEFR 反向匹配最近档；旧存档缺字段默认补 `b5`。

### 语音评测（VoiceAssessmentAgent）

```
MediaRecorder → decodeAudioData → analyzePcm（能量分帧 / 静音阈值 / 音节峰 / 自相关 F0）
→ assessVoice（FC·PR 参考分 + 亮点 + 建议 + 波形）→ 对话/报告/复习/进度/设置五处联动
```

- **能测**：节奏、停顿、语速、响度变化、语调起伏、可懂度代理。
- **测不了**：音素准确度、重音位置、连读、口音；`SpeechRecognition` 多数不返回 confidence，缺失就留空不臆造。
- 只有 `measured: true` 的记录才替换报告里的 PR（实测 0.8 + 文本 0.2）与 FC（文本 0.7 + 实测 0.3）；趋势比单次分数可信。
- 复习页的发音引导卡由 `SHOW_PRONUNCIATION_REVIEW = false` 隐藏，但**语音服务、评测数据与「发音待留意」列表全部保留**——只藏门面，不拆引擎。

### 成长系统（与「进度」合并为「我的成长」）

- 唯一入口 `awardXp(event): XpResult`，事件 ID 幂等，账本以磁盘为准（多标签页不重复发）。
- 只奖励「完成单元」（走完五步的词 / 有效表达轮次 / ≥4 轮研讨），**不奖励点击**；断签不清零 XP。
- 等级曲线 `100 + (level-1)×50`；27 枚成就分五类、事件驱动 + 倒排索引；连续学习配冻结卡。
- **合并页** `GrowthHub` 三 Tab：概览 / 趋势 / 成就；旧的 `progress`/`growth`/`achievements` 三个 view 全落到这同一页，默认 Tab 按入参决定，三个旧路径都不 404、不空白。
- 不做技能树、付费货币、排行榜。

### 另外三层

- **CEFR 等级层**：39 个分级单元（对话 12 / 阅读 15 / 视频 12），每条带 `cefrBasis ≥3` 项依据；`LevelFilterService` 三模块共用；可跳级/留级，跳级不锁内容。
- **China Learner Track**：4 轨道 40 个原创单元（去中式化写作、读后续写、开口、诊断）；结构级反馈**只谈结构不给分**；省份配置默认关闭、纯本地；**没有导航项，唯一入口在首页「更多模块」网格**——这就是首页入口不能删的原因。
- **对话语音层**：AI 回复自动朗读（可关且持久化）、只读英文、音色取自真实 `getVoices()`（不硬编码）、TTS 与识别**逻辑互斥**（`micActive` 闸门，不靠回声消除）、`levelProfile` 把等级变成句数/句长/词汇硬约束。

---

## 五、架构

- **前端**：React + TypeScript + Vite + Tailwind；`vite-plugin-pwa`（`registerType: 'prompt'`，绝不自动刷新）做可安装离线壳。
- **状态**：`useAppStore` 是唯一出口；所有 Agent 走「默认 Mock + `setXxx()` 可替换 + 远程失败自动回退」同一模式，组件不关心背后是 Mock 还是 LLM。
- **视图**：25 个视图；**底部导航 7 项**（学习 / 书架 / 文化 / 词场 / 复习 / 我的成长 / 设置），新模块从首页或学习页进入，不往导航里加；书架底部的悬浮工具条用 `role="toolbar"` 而非 `<nav>`，避免撞上「nav 内 button === 7」的冒烟硬断言。
- **存储三层**（41.6.19 起）：
  | 层 | 存什么 | 介质 |
  | --- | --- | --- |
  | 索引层 | 书名/作者/封面/章节数/CEFR/视频元数据等派生指标 | localStorage（**仍是 31 键**） |
  | 正文层 | 章节段落/简化改写/注释/引文/视频分段/背景卡 | IndexedDB（`library_books` / `culture_media` 双表） |
  | 种子层 | 内置书与视频全文 | JS bundle（永远兜底，免网络） |
- **后端**：Netlify Functions 五个函数（chat / evaluate / freetalk / transcribe / tts），共用 `AI_ENDPOINT` 一个常量；本地 Express 复用同一份 `invokeChat()`，**浏览器里的路径与线上逐字节相同**。
- **大肥鱼语音升级**：`/.netlify/functions/tts` 在服务端用开源 `@andresaya/edge-tts`（GPL-3.0，免密钥）合成二次元声线；前端只收 base64 音频转 Blob 播放，失败/限流自动退回浏览器原生朗读。音色与静音写进既有第 31 键，练习目标写进既有设置键，零新增 localStorage 键、零新增底栏项。语音直发按钮走「录音 → 转写 → 音频节奏统计 + 练习目标隐藏 Prompt → 回复 + 鼓励式建议卡」，原麦克风仍只转文字供核对。
- **CET 听力音频闭环**：`scripts/parse-cet-sqlite.js --audio-root <源题库resources目录>` 会从 `audio_path` 原文推导 `cet4_YYYY_MM_sN` 形式的 `audioId`（CET4/CET6 同年月不串音），把 76 段 m4a 复制为 `public/offline-packs/cet-exams/audio/<audioId>.m4a` 独立静态资源；JSONL 听力题与套卷都带 `audioId`，manifest 的 `audioUnits` 记录文件/字节/sha256。点「下载真题包」即把文本与本包全部音频一次性静默下完（受控并发 2，避免移动端一次驻留数百 MB）：fetch → sha256 校验 → Blob 写入 `cet_audio_blobs`，进度显示「正在下载听力音频（X/Y）」；旧包重新下载会自动补齐缺失音频。进入听力题按 audioId 查表，`URL.createObjectURL` 绑定原生 audio 播放，缺失提示「音频缺失，请重新下载真题包」，全程无文件选择入口；切题/卸载释放对象 URL。备份 JSON 只列音频表清单，不导出二进制。
- **密钥**：只在服务端环境变量（`process.env.LLM_API_KEY`），**绝不 `VITE_` 前缀**（会被打进浏览器 bundle）。
- **限流**：同一份 `netlify/lib/rateLimit.ts`，用桶前缀隔离（`eval:` / `asr:` 等），默认对话 5/50、鱼塘 8/50、转写 6/50（次/分钟 · 次/日）。

```
lingua-buddy/
├── src/
│   ├── pages/          # 首页(对话区+今日目标) / Dialogue / Report / Review / Settings / GrowthHub
│   │                   # + Library(信息流)·Reader·Seminar + CultureHub(信息流+电影Tab)·Watch·PostWatch
│   │                   # + WordLab·WordSession·ErrorBook + ChinaTrack
│   ├── services/       # 全部 Agent 与业务服务
│   ├── lib/            # storage(31 键索引) / db.ts(IndexedDB 双表) / bigText.ts(瘦身·合并·水合)
│   │                   # / speech / 各模块迁移 / 排程器
│   ├── data/           # 种子：书库·文化视频·词库分片·成就·雅思档·CEFR 内容池
│   │   └── expanded/   # 129 书目录 / +55 视频卡 / 电影片单（动态 import，不进首屏 chunk）
│   ├── pwa/            # registerSW(唯一注册) + updateChecker(三条检测时机)
│   ├── components/     # UI 原子 + AppSplash / DailyGoalModal / MoviePlayerModal / CatalogBits …
│   └── store/          # useAppStore：迁移链 + awardXp + bigTextReady 闸门 + 服务 configure
├── netlify/functions/  # chat / evaluate / freetalk / transcribe
├── server.ts           # 本地 Express 联调台（复用函数实现）
└── smoke.mjs           # 端到端冒烟 + 纯函数单测
```

**Agent 名录**：TextAnalyzer · DialogueDirector · Coach · VoiceAssessment · LiteraryCurator / LiteraryAnalyzer / SeminarDirector · CulturePlayer / CultureCurator / CultureAnalyzer / PostWatchDirector · WordCurator / WordMedia / WordCoach · Growth · WritingFeedback · LevelFilter / LevelPreference。

---

## 六、数据与存储

- **三层存储**：localStorage 31 键只留索引（旧 8 键名称与语义一字未改），大正文进 IndexedDB 双表，bundle 种子永远兜底。
- **IndexedDB 迁移规则**（41.6.19）：`migrateBigTextStorage` 幂等，**先写库成功、后删本地正文**；`bigTextReady` 闸门保证水合完成前不落盘（2.5s 超时兜底解锁）；写库失败 `disableSlimming()` 退回 localStorage——宁可占地方，也不丢正文；无 IndexedDB 环境降级为不瘦身，旧行为逐字不变。
- **水合优先级**：内置书/视频永远以 bundle 当前版本为准，绝不被 IndexedDB 里可能过期的缓存覆盖；索引保留派生指标（字数/CEFR/段落数），列表页显示与全量时逐字一致。
- **迁移三原则**（localStorage 侧）：只补完全缺失的键与字段 · 已有值一律不覆盖 · 异常静默跳过；全部幂等。
- **队列统一**：阅读、视频、词场产生的新词都写回 `lingua_review_queue`，用 `source` 区分来源，共用同一套间隔重复。
- 清空全部数据需**两次确认**；扩展目录（129 书 / 电影卡）**不读写 localStorage**。
- 开场动画已播标记存 `sessionStorage`（会话级），不新增 localStorage 键。

---

## 七、部署

- 生产：**Netlify 全栈**（`npm run build` → `dist` + `netlify/functions`）。Vercel CLI 已退场，`vercel.json` 与 `api/chat.ts` 作为历史基线冻结保留。
- 环境变量：`LLM_API_KEY`（必填，chat / evaluate / freetalk / transcribe 共用）· `LLM_API_BASE` / `LLM_MODEL`（默认 DeepSeek）· `LLM_ASR_URL`（选填）· 四组限流额度（`RATE_LIMIT_*` / `FREETALK_*` / `ASR_*` / `TTS_*`）。TTS 服务端不需要额外密钥；`TTS_ENABLED=0` 可全局关闭服务端合成（浏览器原生朗读仍可用）。`.env.example` 为冻结基线，新增变量只在本说明里登记。
- Netlify 适配：函数为缓冲式响应，`stream:true` 时攒成完整 body 返回；上游超时取 9s（低于平台 10s 上限），保证一定返回可降级的 JSON 而不是 502。
- PWA：App Shell 预缓存可离线打开；新版本**只提示不自动刷新**，必须用户点「立即更新」。更新检测由 `src/pwa/updateChecker.ts` 负责（挂载即探 + 60min 周期 + 回前台/恢复网络各一次，60s 节流）；`controllerchange` 只置会话标记，**不重载、不打断对话与录音**。
- 云同步：Supabase 单表 JSON 快照 + RLS（用户只能读写自己那行，delete 已收回）；首页 `SyncBanner` **已登录时不再渲染**，黄金位让给今日目标与对话区。

---

## 八、质量与验证

```bash
npx tsc --noEmit     # 通过
npm run smoke        # 1616 项断言全绿，控制台 0 错误
npm run build        # 通过（约 1.27MB 单 chunk 为既有基线；扩展目录动态加载不进主 chunk）
```

- 冒烟测试分两层：esbuild 纯函数单测（算法、闸门、迁移、契约）+ jsdom 加载**生产构建产物**真实点完五条路径。
- 断言演变：1580 → 1594（IndexedDB 迁移 +14）→ 1614（内容扩充 +20）→ **1616**（电影改造改写）。UI 打磨只改判据不删断言，零回归。
- 门禁经验：`smoke` 读 `dist/assets`，**必须先 build 再 smoke**；冒烟按 textContent 匹配不看可见性（置顶卡不带作答按钮、快讯不放书名，都是为了不和别处文案抢首次命中）。
- 真机验证：Edge CDP + 375×667 / 390×844 双视口，横滚、44px 热区、16px 输入、导航 7 项逐项复测。
- 源码级护栏：词库图片字段不含中文释义、payload 类型层面无 `transcript/captions/url`、导航项数被冒烟锁定、配色护栏、内容对照逐字无缺失。

---

## 九、版本演进（一图流）

| 版本 | 主题 |
| --- | --- |
| v1.0 | 核心闭环：文本分析 → 场景对话 → 报告 / 复习；三 Agent；雅思六档；语音评测 |
| v1.1–1.3 | Vercel 部署 + PWA 上线自检；更新提示闭环；本地手机扫码页 |
| v1.4–1.5 | Supabase 表结构与 RLS；前端账号与云同步（防抖推送、三路分流） |
| v1.6–1.6.1 | 真实 AI 对话（Serverless + 服务层改造）；code-review 加固、卸载取消、404 排错 |
| v1.7–1.9 | 打字机双路径；骨架屏 + 错误兜底；纯本地 Express 联调；全局 ErrorBoundary |
| v2.0–2.4 | 迁移 Netlify 全栈；隐藏平台徽章；防刷限流；RLS 加固；异常三层防线 |
| v2.5–2.8 | `useRegisterSW`；AI 发音评测；大肥鱼 + 语音输入 + Desktop Pet；文化信息流；词场 UI 重构 |
| v2.9 | 词场首屏精简 · PWA 更新链路补严 · 成长与进度合并（导航 8→7）· 设置页移动端修复 |
| v3.0 | **存储迁移 IndexedDB（三层存储）** · 书架信息流（搜索+5 Tab+大图头条）· 首页重构（开场动画+今日目标弹窗+入口 2×2 收敛）· 复习页降噪 + 设置页原生分组 · 内容大扩充（129 书 / 105 视频 / 20 电影卡）· 电影合规改造（预告嵌入 + 正版跳转）· 修掉全局 float-in 动画缺陷 |

---

## 十、明确不做与诚实边界

- 四项分数都是**练习参考分**，UI 处处标注「不是官方雅思评分」；发音仍建议真人老师或专业评测。
- 浏览器测不了音素级发音；识别无置信度就留空，不编数字。
- 不提供整本书上传，只收用户自有公版短篇（≤20,000 字符）。
- 文化模块不搜索、不抓流、不下字幕；电影**不嵌全片、不编造 BV 号**：embedUrl 留空即海报降级，watchUrl 只指向 B站/爱奇艺/腾讯/1905 的**站内搜索页**；公版书目录只链古登堡「按书名搜索页」，**绝不编造 ebook ID**。
- 不把 129 本目录塞进 `BUILTIN_BOOKS`：该数组被白名单、三视图对齐、词条覆盖三条断言锁死，且内置书全文由 bundle 兜底——「5 本基线全文 + 129 本元数据目录」是唯一零破坏解。
- 词场不复制商业词书，释义自写并压到 ≤20 字；配图默认本地 SVG/emoji，零第三方图片字节。
- 不承诺提分、不做「保过/押题」话术；不伪造识别结果（降级时明确标注自评/演示模式）。
- 不擅自引入 URL 路由：`navigate` 是纯 state 机，没有 `history.replace` 语义；合并页用「三旧 view 指同一组件」等价实现。
- 纯内存 IP 限流是 Serverless 实例级近似：挡得住刷屏与失控重试，挡不住有组织的分布式攻击（需换 Redis / Upstash）。

---

## 十一、想看细节就看原文对应章

| 想知道 | 原文章节 |
| --- | --- |
| 快捷方式为什么这么造、安全软件误报怎么收敛 | 一、十二 |
| 完整文件树（⚠️ 未随 41.6.x 更新）与各文件职责 | 二 |
| Agent 输入输出与可替换接口 | 三、13.4、14.4、16.6 |
| 雅思六档参数与一档之差的示范 | 四 |
| 声学特征算法与评分公式 | 五 |
| 31 个存储键的逐键定义与迁移细节 | 六、17.6、18.7 |
| 文学 / 文化 / 储量 / 词场 / 跟读 / 成长 / China Track / CEFR / 语音层 | 十三 – 二十一 |
| PWA、部署、更新闭环、二维码页 | 二十二 – 二十五、39 |
| Supabase、真实 AI、Express 联调、错误边界、Netlify、限流 | 二十六 – 三十九 |
| AI 发音评测、大肥鱼、词场 UI 重构 | 四十、四十一 |
| 词场首屏 / PWA 检测 / 成长合并 / 设置页移动端 | 41.6.13 – 41.6.16 |
| 书架信息流 / 首页重构 / **IndexedDB 迁移** / 复习·设置降噪 / 内容扩充 / 电影合规 | 41.6.17 – 41.6.22 |
