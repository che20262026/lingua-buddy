/* ================================================================
 * 离线包解码 Worker：gzip 解压 + 逐行 JSON.parse 全部在后台线程
 * ----------------------------------------------------------------
 * 主线程只负责把压缩字节传进来、拿结构化行数组回去，避免 1–2MB 包
 * 解压 + 上万行 parse 卡住 UI（低端机掉帧 / 发烫的主因之一）。
 *
 * 协议：
 *   in  { id:number, bytes:ArrayBuffer, gzip:boolean }
 *   out { id, ok:true, rows:unknown[] } | { id, ok:false, error:string }
 * 只处理数据，不碰 IndexedDB / localStorage / 网络（事务仍在主线程按批提交）。
 * ================================================================ */
interface DecodeRequest { id: number; bytes: ArrayBuffer; gzip: boolean }
type DecodeResponse =
  | { id: number; ok: true; rows: unknown[]; text: string }
  | { id: number; ok: false; error: string }

const post = (msg: DecodeResponse) => (self as unknown as Worker).postMessage(msg)

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { id, bytes, gzip } = event.data
  try {
    let text: string
    if (gzip) {
      if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable')
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
      text = await new Response(stream).text()
    } else {
      text = new TextDecoder().decode(bytes)
    }
    const rows: unknown[] = []
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      rows.push(JSON.parse(line))
    }
    post({ id, ok: true, rows, text })
  } catch (err) {
    post({ id, ok: false, error: (err as Error).message || String(err) })
  }
}
