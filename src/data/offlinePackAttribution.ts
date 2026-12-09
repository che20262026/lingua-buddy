/**
 * [阶段 5 · 合规展示] 离线包署名内置兜底
 * 与 public/offline-packs/attribution.json 同步；网络失败时用这份常量展示，
 * 保证 CC BY 4.0 署名永远可见（合规红线）。
 * 由 scripts/build-offline-packs.mjs 生成时保持同源。
 */
export interface AttributionSource {
  id: string
  name?: string
  url: string
  license: string
  licenseUrl?: string
  contentLicenseUrl?: string
  modifications: string
  attribution?: string
}
export interface AttributionExcluded { id: string; url: string; license: string; reason: string }
export interface AttributionDoc {
  generatedAt: string
  sources: AttributionSource[]
  excluded: AttributionExcluded[]
}

export const BUILTIN_ATTRIBUTION: AttributionDoc = {
  generatedAt: '2026-11-29T14:57:51.949Z',
  sources: [
    {
      id: 'designfuchen/word-atlas',
      name: 'Word Atlas contributors (词光)',
      url: 'https://github.com/designfuchen/word-atlas',
      license: 'CC BY 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      contentLicenseUrl: 'https://github.com/designfuchen/word-atlas/blob/main/CONTENT_LICENSE.md',
      modifications: '从 data/word-atlas.json 提取 w/uk/us/senses/ex/syn/cefr/topic；按 CEFR 分组切片，每包 ≤200 词；中文释义取 senses[0].zh，英文释义存 defEn；IPA 取英式 uk；例句取 ex[0]。未修改原释义文本，仅字段映射与切片。',
      attribution: 'Word Atlas contributors (词光) — CC BY 4.0 — https://github.com/designfuchen/word-atlas',
    },
    {
      id: 'lingua-buddy/russianDecks',
      url: 'local://src/data/wordDecks/russianDecks.ts',
      license: 'self-authored',
      modifications: '俄语测试包使用项目自写词条，无第三方版权。',
    },
    {
      id: 'Badestrand/russian-dictionary',
      name: 'OpenRussian.org dictionary contributors',
      url: 'https://github.com/Badestrand/russian-dictionary',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      contentLicenseUrl: 'https://github.com/akinakkusru-max/russian-word-mcp/blob/main/DATA_LICENSE.md',
      modifications: '从 data/dictionary.json.gz 提取 w/pos/en/f/i；保留源重音写法、变位形式单独入库；英文释义兜底；按上游顺序近似分 A1–C2，不冒充官方 CEFR 定级；独立清单 offline-packs/ru/manifest.json，不写主清单。',
      attribution: 'OpenRussian.org dictionary via Badestrand/russian-dictionary — CC BY-SA 4.0',
    },
  ],
  excluded: [
    {
      id: 'kamronsaparbaev/cefr-dataset',
      url: 'https://github.com/kamronsaparbaev/cefr-dataset',
      license: 'license:null（仓库未声明许可）',
      reason: '数据集本身无明确 LICENSE，授权不明，不用于正式项目。',
    },
    {
      id: 'bivex/aot',
      url: 'https://github.com/bivex/aot',
      license: 'LGPL-2.1',
      reason: 'fork 且词表在二进制 submodule；LGPL 非 CC/公版，与契约冲突。',
    },
  ],
}
