/**
 * [CET 历年真题] 共享类型契约
 * ---------------------------------------------------------------
 * 一条 CetExamSet = 一套卷的一个 part（reading/listening/translation）。
 * 数据只含题干原文 / 选项 / 答案字母 / 答题所需原文材料；
 * 任何第三方解析都在解析脚本阶段被剔除，AI 解析由我们服务端生成。
 * 该文件被 lib/cetExamDb.ts 与 services/cetExamPackService.ts 共用。
 */

export type CetExamType = 'CET4' | 'CET6'
export type CetExamPart = 'reading' | 'listening' | 'translation'

export interface CetExamOption {
  key: string
  text: string
}

export interface CetExamQuestion {
  qNo: number
  question: string
  options: CetExamOption[]
  /** 单个答案字母；空串 = 翻译题或题库缺答案，由服务端 AI 生成解析 */
  answer: string
  requiresAi?: boolean
  /** 听力题对应的音频单元 id；与 manifest.audioUnits / cet_audio_blobs 严格一一对应 */
  audioId?: string
}

export interface CetExamMaterial {
  id: string
  kind: 'passage' | 'paragraphs' | 'wordBank' | 'transcript' | string
  text: string
}

/** 落库记录：cet_exam_sets 表 */
export interface CetExamSet {
  id: string
  examType: CetExamType
  year: number
  month: number
  setNo: number
  part: CetExamPart
  materials: CetExamMaterial[]
  questions: CetExamQuestion[]
  /** 遗留相对路径，仅作展示；播放一律以 audioId 为准 */
  audioUrl?: string
  audioId?: string
  /** 反查所属包，删除包时连带清理 */
  packId: string
  dataVersion: string
  importedAt: number
}

/** IndexedDB cet_audio_blobs 表记录：二进制 Blob 独立存储，绝不写 localStorage */
export interface CetAudioBlobRecord {
  audioId: string
  blobData: Blob
  mimeType: string
  packId: string
  bytes: number
  sha256: string
  updatedAt: number
}

/** manifest 中单个听力音频单元：二进制独立静态资源，绝不进 JSONL */
export interface CetAudioUnit {
  audioId: string
  file: string
  mimeType: string
  bytes: number
  sha256: string
}

/** manifest 中单个真题包 */
export interface CetExamManifestItem {
  id: string
  kind: 'cet-exam'
  examType: CetExamType
  years: [number, number]
  recordCount: number
  questionCount: number
  file: string
  bytes: number
  rawBytes: number
  sha256: string
  rawSha256: string
  title: string
  /** 本包听力题引用的音频单元；按 audioId 下载，不进 precache */
  audioUnits?: CetAudioUnit[]
  synthetic?: boolean
}

export interface CetExamManifestStats {
  records: number
  questions: number
  answered: number
  noAnswer: number
  droppedWriting: number
  droppedNoStem: number
  droppedNoOptions: number
  droppedBadPaperKey: number
  removedFields: Record<string, number>
  audioUnits?: number
  audioBytes?: number
  audioMissing?: number
}

/** public/offline-packs/cet-exams/manifest.json 根结构 */
export interface CetExamManifest {
  manifestVersion: number
  generatedAt: string
  kind: 'cet-exam'
  encoding: string
  maxPackBytes: number
  primaryManifest?: string
  stats?: CetExamManifestStats
  packages: CetExamManifestItem[]
}

/** 已下载包元数据：cet_exam_packs 表 */
export interface CetExamPackMeta extends CetExamManifestItem {
  status: 'ready' | 'error'
  downloadedAt: number
  dataVersion: string
}

/** 单题作答记录：cet_exam_progress 表 */
export interface CetExamProgressRecord {
  id: string
  setId: string
  qNo: number
  choice: string
  correct: boolean
  answeredAt: number
  /** 只保存我们服务端生成的解析，绝不来自题库 */
  explanation?: string
}

/** 下载进度回调（与离线词库包保持同构） */
export interface CetExamProgress {
  packId: string
  status: 'checking' | 'downloading' | 'decompressing' | 'verifying' | 'writing'
    | 'downloading-audio' | 'ready' | 'error' | 'aborted'
  bytesDownloaded: number
  bytesTotal: number
  recordsWritten: number
  /** 音频下载字节数，文本与音频分开计数，避免进度条跳动 */
  audioBytesDownloaded?: number
  audioBytesTotal?: number
  /** 音频段数进度，用于「正在下载听力音频（X/Y）」文案与进度条 */
  audioDone?: number
  audioTotal?: number
  message?: string
}

export interface CetExamDownloadResult {
  ok: boolean
  packId: string
  code?: 'OK' | 'ABORTED' | 'CHECKSUM_FAILED' | 'NETWORK' | 'QUOTA_EXCEEDED' | 'UNSUPPORTED'
  recordsWritten: number
  message?: string
}
