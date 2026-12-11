# LinguaBuddy 维护手册

> 面向维护者：外部依赖清单、故障降级表现、资源生命周期约定、数据备份范围。
> 本手册随 `2026-12-08` 全项目健壮性巡检产出。核心原则：**任何外部服务挂掉，应用都必须可用，只是少一项增强能力**。

---

## 一、外部依赖总览

| # | 依赖 | 用途 | 密钥 / 成本 | 挂掉后的降级表现 | 用户是否可见 |
|---|------|------|-------------|------------------|--------------|
| 1 | DeepSeek Chat（OpenAI 兼容） | 文本分析 / 对话 / 文学 / 文化 / 查询 AI / 记忆压缩 / 评测 / 友好建议 | `LLM_API_KEY` 必填；按量付费 | 各服务返回 `fallback:true` + Mock 数据，界面照常出内容；AI 错误卡按 401/5xx=danger、429/网络=warn 分类 | 顶部轻提示卡 |
| 2 | DeepSeek ASR（或 `LLM_ASR_URL` 自定义） | 语音转写（`/api/transcribe`） | 复用 `LLM_API_KEY` | 转写失败 → 结构化原因（invalid / rate-limited / unavailable），麦克风下方提示「转写服务暂不可用，可直接打字」；文字输入不受影响 | 输入框提示 |
| 3 | Edge TTS（`@andresaya/edge-tts`） | 大肥鱼二次元声线合成（`/api/tts`） | 免密钥、免费；非官方接口，GPL-3.0 | 失败 / 限流 / 自动播放被拦 → 自动改用浏览器原生 `speechSynthesis`；再失败则静音，聊天不中断 | 无感（声线变干瘪） |
| 4 | 浏览器原生 `speechSynthesis` | 全局朗读 + TTS 兜底 | 免费、设备自带 | 无音色设备 → 演示模式（模拟朗读）；完全不支持 → 隐藏朗读控件 | 小字提示 |
| 5 | 浏览器 `SpeechRecognition` | 桌面语音实时出字 | 免费、Chrome/Edge | 连不上（国内 Android 高频）→ 自动切 MediaRecorder 本地录音 + 自家 ASR | 提示「已切到本地录音」 |
| 6 | 浏览器 `MediaRecorder` + `getUserMedia` | 语音输入 / 发音跟读 | 免费 | 无权限 / 非安全上下文 / 微信内嵌 → `VoiceSupportDialog` 弹窗说明「请在浏览器打开或直接用文字」 | 弹窗 |
| 7 | Supabase Auth + Database | 云同步（可选） | `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` | 未配置 → 云同步入口隐藏；网络失败 → 横幅显示错误；本地数据始终是唯一真相 | 首页横幅 / 设置账号卡 |
| 8 | YouTube（含 nocookie） | 文化视频嵌入播放 | 免费 | iframe 加载失败 / 无 videoId → 海报 + 标题降级卡，不显示空白播放器 | 播放器占位 |
| 9 | TED / embed.ted.com | 文化视频备用源 | 免费 | 同上 | 同上 |
| 10 | 静态资源 CDN（离线包 / manifest / CET 听力音频） | 词库包、CET 真题包、随包全量音频下载 | 免费 | 文本失败 → 结构化失败原因 + 重试；音频失败 → 题目照常可做，提示「音频缺失，请重新下载真题包」；已缓存音频断网可听，无任何文件选择入口 | 下载进度（X/Y）/ 悬浮栏提示 |
| 11 | GitHub Actions（每日同步） | 文化视频列表定时更新 | 免费额度 | 同步失败 → 沿用上一版种子列表，前端健康度面板标注 | 设置页健康度 |
| 12 | PWA Service Worker | 离线缓存 / 更新提示 | 免费 | 注册失败 → 纯在线使用；发现新版本只提示「下次导航生效」，**绝不自动刷新** | 更新提示条 |

---

## 二、服务端函数（Netlify Functions / 本地同源）

五个函数统一在 `netlify/functions/`，本地由 `server.ts` 直接复用 `invokeXxx()`（真源），浏览器路径线上本地逐字节一致。

| 函数 | 上游 | 限流桶 | 超时 | 失败契约 |
|------|------|--------|------|----------|
| `chat` | DeepSeek Chat | `chat:` 5/分 50/天（vision 独立桶） | 20s | `{ok:false, fallback:true, ...}` |
| `evaluate` | DeepSeek Chat | `eval:` 5/分 50/天 | — | 同上 |
| `freetalk` | DeepSeek Chat | `freetalk:` 8/分 50/天 | 20s | 同上；coaching 建议可选 |
| `transcribe` | DeepSeek ASR | `asr:` 6/分 50/天 | — | 同上 |
| `tts` | Edge TTS | `tts:` 8/分 50/天 | 9s | 同上；失败前端降级原生朗读 |

- 429 统一契约：`{ok:false, fallback:true, rateLimited:true, scope, error}` + `Retry-After` 头。
- 限流算法与响应头唯一真源：`netlify/lib/rateLimit.ts`。
- `TTS_ENABLED=0` 可全局关闭服务端合成；额度可由 `RATE_LIMIT_*` / `FREETALK_*` / `ASR_*` / `TTS_*` / `VISION_*` / `MEMORY_*` 调整。
- `.env.example` 属冻结文件，新增变量只写本节与 `README-精简版.md`。

---

## 三、资源生命周期约定（2026-12-08 巡检结论）

### 3.1 已确认清理完整（勿回退）

- **打字机** `useTypewriter` / `typewriter.ts`：effect cleanup 同时停 interval、cancel 流 reader、置 `cancelledRef`。
- **视频音轨提取** `videoAudio.ts`：`finally` 清进度 interval + watchTimer，断开 source/processor/gain，关闭 AudioContext，revoke objectURL。
- **PWA 更新检查** `updateChecker.ts`：`startUpdateChecks()` 返回清理函数，清 interval + 三个事件监听。
- **朗读** `useSpeech` / `useFatFishVoice`：卸载 cancel 当前 session、stop 全部朗读；TTS 音频 `stopTtsAudio()` 暂停并 revoke URL。
- **CET 听力播放器** `useAudioPlayer`：换源 / 切题 / 卸载统一 `release()`（pause → removeAttribute('src') → load() → revokeObjectURL），`audioReqRef` 守卫异步回写旧题；音频 Blob 存 `cet_audio_blobs`，删包级联清理。
- **AbortController** `useAbortableRequest`：卸载 abort 最后一次请求；新请求先取消上一次。
- **耳机** `useVoiceDictation` / `speech.ts`：卸载 `cancel()` 释放麦克风、清 handle。
- **云同步** `useSyncData`：会话订阅是应用级单例（设计如此，不随组件卸载），防抖 timer 有 cleanup。
- **网络服务**：全部 fetch 都有超时 + `try/catch` + 结构化失败返回（queryAi / freetalk / ttsAudio / visionQuery / transcribe / evaluate / 五个 Director / 下载服务）。

### 3.2 本轮修复的两处泄漏

1. **摄像头取景器** `useCameraCapture.ts`：`setTimeout(0)` 绑定 `srcObject` 原先未保存句柄，快速关闭 / 卸载时会把**已停止的流**绑回 video。现保存 `bindTimerRef`，`stop()` 与卸载都清它，并在回调里校验 `streamRef.current === stream`。
2. **语音听写** `useVoiceDictation.ts`：`await startRecording()` 的异步窗口内若卸载 / 切角色，返回的 handle 因 epoch 已变不会进 ref、`release()` 够不着 → 麦克风指示灯长亮。现补 `handle.cancel()` + epoch 守卫。

### 3.3 手动录音铁律（不可违反）

- `lib/speech.ts` 的 `finish('emit')` 是唯一出口，**只有 `handle.stop()`（用户点停止）可达**；禁止任何静音 / 时长 / maxMs 定时器替用户结束。
- 原生 `onend` / no-speech / aborted 只续听（40 次上限），不提交。
- 每轮结束 / 失败清空 `recordingRef`。
- 英语 S2.5 的 10 秒上限只在其服务层计时并调 `stop()`，与底层手动模式正交。

---

## 四、数据备份范围（设置页 → 数据备份 → 导出备份 JSON）

此前设置页只有「清空」没有「导出」，新增数据完全无法迁移。现由 `src/lib/dataBackup.ts` + `DataBackupSettings.tsx` 覆盖：

- **localStorage 31 键**：`storage.ts` 的 `KEYS` 全量，逐键原样保存字符串。
- **IndexedDB 6 库 12 表**：

| 库 | 表 | 内容 |
|----|----|------|
| `lingua_buddy_store` | `library_books` / `culture_media` | 书籍全文、文化长文 |
| `lingua_freetalk_store` | `free_talk_memory` | 鱼的记忆 |
| `lingua_cet_exam_store` | `cet_exam_sets` / `cet_exam_packs` / `cet_exam_progress` | CET 真题 / 包 / 进度 |
| `lingua_cet_exam_store` | `cet_audio_blobs`（`skipContent`） | 听力音频 Blob；**列入清单但不导出二进制**，换设备后按需重下 |
| `lingua_offline_store` | `offline_packs` / `lexicon_entries` / `offline_pack_chunks` | 离线词库包 |
| `lingua_query_store` | `dict_packs` | 离线词典 |
| `lingua_vision_store` | `vision_cache` | OCR 缓存 |

- 结构：`{format, version, exportedAt, appVersion, localStorage, indexedDB, warnings, skipped, counts}`。
- 单表失败只进 `warnings`，不阻断其余导出；下载被拦明确提示，绝不假装成功。
- **新增库 / 表时**：必须同步 `BACKUP_STORES` 常量（冒烟逐项核对）。本功能不新增 localStorage 键、不碰 XP。

---

## 五、故障自查速查表

| 症状 | 先查 | 预期降级 |
|------|------|----------|
| AI 回复变成固定模板 | 设置页 AI 模式徽章 / 控制台 401/429 | Mock 文案 + 轻提示，属正常降级 |
| 大肥鱼声音变干瘪 | `TTS_ENABLED` / 网络 / 浏览器自动播放策略 | 原生朗读，聊天不中断 |
| 麦克风点了没反应 | HTTPS / 微信内嵌 / 权限 | `VoiceSupportDialog` 提示换浏览器 |
| 转写一直失败 | `LLM_ASR_URL` / 密钥 / 音频格式 | 文字可直接输入 |
| 云同步失败 | `VITE_SUPABASE_*` 是否配置 | 本地数据仍在，横幅报错 |
| 视频播不出来 | videoId / 网络 / iframe 策略 | 海报降级卡 |
| 词库下载卡住 | manifest 可达性 / `.jsonl.pkg` 后缀 | 已下载包继续可用，回退种子词 |
| 底部多了/少了一个入口 | 底栏固定 7 项，冒烟硬锁 | 新模块只能从首页入口卡进入 |

---

## 六、不可回退的冻结契约

1. 底栏固定 7 项；localStorage 固定 31 键；PWA `registerType:'prompt'`，无自动刷新。
2. XP 唯一入口 `awardXp()`；五步背词闭环 S1→S5 逐字锁定。
3. 服务端失败一律 `fallback:true`；错误卡统一 `AiErrorCard`。
4. 冻结七文件零改：`api/chat.ts`、`dialogueDirector/aiStatus/llmStream`、`vercel.json`、`vite.config.ts`、`.env.example`。
5. 门禁：`tsc --noEmit` + `npm run build` + `npm run smoke` 全绿、0 控制台错误。
6. 动效只动 transform/opacity；`prefers-reduced-motion` 下关闭。
