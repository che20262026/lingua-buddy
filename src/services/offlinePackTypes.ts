/**
 * [阶段 2 · 离线词库包] 共享类型契约
 * 由 offlinePackDb 与 offlinePackService 共用，避免循环依赖。
 */

/** manifest.json 中单个包的声明 */
export interface PackManifestItem {
  id: string
  lang: 'en' | 'ru'
  level: string
  count: number
  file: string
  bytes: number
  rawBytes: number
  sha256: string
  /** gzip 原文的 SHA-256；服务器自动解压时用它校验未压缩字节（旧 manifest 可能没有） */
  rawSha256?: string
  /** 包类型：缺省 = CEFR 全量切片；legacy = 旧界面词库的策展包（四级核心 / 雅思 5.5…）；openrussian = 独立清单的 OpenRussian 词典词包 */
  kind?: 'cefr' | 'legacy' | 'openrussian'
  /** [OpenRussian] 数据许可与来源，仅用于 UI 署名展示，不参与下载校验 */
  license?: string
  licenseUrl?: string
  source?: string
  attribution?: string
  /** 展示名（legacy 包自带，如「四级核心」）；CEFR 包缺省时 UI 从 level 推导 */
  title?: string
  /** UI 分组：CEFR / CET / IELTS / ТРКИ */
  band?: string
  /** 整级包由多少个原 200 词分片合并而来（仅说明用，UI 不展示「第 N 片」） */
  shardsMerged?: number
  /** legacy 包对应的原 deckId，用于「开始学习」映射到既有 7 库 / 俄语库 */
  legacyDeck?: string
}

/** manifest.json 里的构建统计（主源优先 + 老词库补缺的可核验数字） */
export interface PackBuildStats {
  primary: number
  legacyTotal: number
  legacyFilled: number
  legacySkipped: number
  /** 老词库专属包数量（7 英语 + 2 俄语） */
  legacyPacks?: number
  byDeck?: Record<string, {
    total: number
    filled: number
    skipped: number
    byLevel: Record<string, number>
  }>
}

/** manifest.json 根结构 */
export interface PackManifest {
  manifestVersion: number
  generatedAt: string
  maxWordsPerPack: number
  encoding: string
  queryIndex: string
  /** 可选：旧 manifest 无此字段，读取方必须容忍缺失 */
  stats?: PackBuildStats
  packages: PackManifestItem[]
}

/** 包的下载状态机 */
export type PackStatus = 'idle' | 'checking' | 'downloading' | 'decompressing' | 'verifying' | 'writing' | 'ready' | 'paused' | 'error' | 'checksum-retry'

/** 落库的包元数据（offline_packs 表） */
export interface OfflinePackMeta {
  id: string
  lang: 'en' | 'ru'
  level: string
  count: number
  file: string
  bytes: number
  rawBytes: number
  sha256: string
  status: PackStatus
  /** 已完成片数（断点续传） */
  chunksDone: number
  chunksTotal: number
  downloadedAt: number
  /** 数据版本，来自 manifest.generatedAt */
  dataVersion: string
  /** legacy 包对应的原 deckId，归库时优先于 level 映射 */
  legacyDeck?: string
  error?: string
}

/** 落库词条（lexicon_entries 表） */
export interface LexiconEntry {
  id: string
  lemma: string
  lemmaNormalized: string
  lang: string
  pos: string
  ipaOrStress: string
  senses: Array<{ def: string; defEn?: string; examples: string[] }>
  level: string
  freq: number
  tags: string[]
  synonyms?: string[]
  /** [OpenRussian] 变位形式：54 个格位槽 → 带重音词形数组，供 S3 拼写与离线查词使用 */
  forms?: Record<string, string[]>
  tip?: string
  media?: { id: string; hasIllustration: boolean }
  source: string
  license: string
  /** 反查所属包（删除包时连带清空） */
  packId: string
}

/** 断点续传记录（offline_pack_chunks 表） */
export interface PackChunkRecord {
  key: string
  packId: string
  index: number
  start: number
  end: number
  bytes: number
  /** 已通过校验的片标记 */
  verified: boolean
  at: number
  /** 片字节（base64）；断点续传时无需重新下载已校验片 */
  data?: string
}

/** 下载进度回调 */
export interface PackProgress {
  packId: string
  status: PackStatus
  chunksDone: number
  chunksTotal: number
  bytesDownloaded: number
  bytesTotal: number
  message?: string
}

/** analyze 结果类型（风格对齐其他 service） */
export interface DownloadPackResult {
  ok: boolean
  packId: string
  code?: 'OK' | 'ABORTED' | 'PAUSED' | 'CHECKSUM_FAILED' | 'NO_SPACE' | 'NETWORK' | 'QUOTA_EXCEEDED' | 'UNSUPPORTED'
  entriesWritten: number
  message?: string
}

export interface OfflinePackService {
  /** 拉取 manifest，返回可用包列表（远程失败回退本地缓存/空数组） */
  listAvailable(): Promise<PackManifestItem[]>
  /** 下载并写入一个包 */
  download(packId: string, opts?: {
    signal?: AbortSignal
    onProgress?: (p: PackProgress) => void
    chunkSize?: number
  }): Promise<DownloadPackResult>
  /** 暂停（把当前包标 paused，取消在途 fetch） */
  pause(packId: string): void
  /** 删除包及其全部词条、分片记录 */
  remove(packId: string): Promise<void>
  /** 已下载列表 */
  listDownloaded(): Promise<OfflinePackMeta[]>
}
