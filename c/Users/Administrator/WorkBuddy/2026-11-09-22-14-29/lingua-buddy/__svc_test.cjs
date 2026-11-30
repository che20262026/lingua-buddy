"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/services/offlinePackService.ts
var offlinePackService_exports = {};
__export(offlinePackService_exports, {
  abortPack: () => abortPack,
  configureOfflinePacks: () => configureOfflinePacks,
  downloadOfflinePack: () => downloadOfflinePack,
  downloadPackBytes: () => downloadPackBytes,
  fetchManifest: () => fetchManifest,
  getOfflinePackService: () => getOfflinePackService,
  getOfflineTelemetry: () => getOfflineTelemetry,
  listPackCatalog: () => listPackCatalog,
  markChunksVerified: () => markChunksVerified,
  mockOfflinePackService: () => mockOfflinePackService,
  offlinePackService: () => realService,
  packUrl: () => packUrl,
  removeOfflinePack: () => removeOfflinePack,
  removePackCascade: () => removePackCascade,
  resetOfflineTelemetry: () => resetOfflineTelemetry,
  setOfflinePackService: () => setOfflinePackService,
  setOfflinePackTestHooks: () => setOfflinePackTestHooks,
  verifyOrRedownload: () => verifyOrRedownload,
  writeEntries: () => writeEntries
});
module.exports = __toCommonJS(offlinePackService_exports);

// src/lib/offlinePackDb.ts
var OFFLINE_DB_NAME = "lingua_offline_store";
var OFFLINE_DB_VERSION = 1;
var STORE_PACKS = "offline_packs";
var STORE_ENTRIES = "lexicon_entries";
var STORE_CHUNKS = "offline_pack_chunks";
var IDX_LEMMA_LANG = "byLemmaLang";
var IDX_PACK = "byPack";
function createMemoryOfflineBackend() {
  const packs = /* @__PURE__ */ new Map();
  const entries = /* @__PURE__ */ new Map();
  const chunks = /* @__PURE__ */ new Map();
  const chunkKey = (p, i) => `${p}:${i}`;
  return {
    async putPack(m) {
      packs.set(m.id, m);
    },
    async getPack(id) {
      return packs.get(id) ?? null;
    },
    async listPacks() {
      return [...packs.values()];
    },
    async deletePack(id) {
      packs.delete(id);
    },
    async putEntries(list) {
      for (const e of list) entries.set(e.id, e);
    },
    async getEntry(normalized, lang) {
      for (const e of entries.values()) if (e.lemmaNormalized === normalized && e.lang === lang) return e;
      return null;
    },
    async queryByPrefix(prefix, lang, limit) {
      const p = prefix.toLowerCase();
      return [...entries.values()].filter((e) => e.lang === lang && e.lemmaNormalized.startsWith(p)).slice(0, limit);
    },
    async deleteEntriesByPack(packId) {
      for (const [k, e] of entries) if (e.packId === packId) entries.delete(k);
    },
    async putChunk(rec) {
      chunks.set(chunkKey(rec.packId, rec.index), rec);
    },
    async getChunk(packId, index) {
      return chunks.get(chunkKey(packId, index)) ?? null;
    },
    async deleteChunksByPack(packId) {
      for (const [k, c] of chunks) if (c.packId === packId) chunks.delete(k);
    },
    async clear() {
      packs.clear();
      entries.clear();
      chunks.clear();
    }
  };
}
var injected = null;
function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    let req;
    try {
      req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PACKS)) {
        db.createObjectStore(STORE_PACKS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        const s = db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
        s.createIndex(IDX_LEMMA_LANG, ["lemmaNormalized", "lang"], { unique: false });
        s.createIndex(IDX_PACK, "packId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const c = db.createObjectStore(STORE_CHUNKS, { keyPath: "key" });
        c.createIndex(IDX_PACK, "packId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}
function tx(store, mode, run) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    let request;
    try {
      const transaction = db.transaction(store, mode);
      request = run(transaction.objectStore(store));
    } catch (err) {
      db.close();
      reject(err);
      return;
    }
    request.onsuccess = () => {
      resolve(request.result);
      db.close();
    };
    request.onerror = () => {
      reject(request.error);
      db.close();
    };
  }));
}
function putEntriesBatch(entries) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    try {
      const transaction = db.transaction(STORE_ENTRIES, "readwrite");
      const store = transaction.objectStore(STORE_ENTRIES);
      for (const e of entries) store.put(e);
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onerror = () => {
        db.close();
        reject(transaction.error);
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error);
      };
    } catch (err) {
      db.close();
      reject(err);
    }
  }));
}
var nativeBackend = {
  async putPack(m) {
    await tx(STORE_PACKS, "readwrite", (s) => s.put(m));
  },
  async getPack(id) {
    try {
      return await tx(STORE_PACKS, "readonly", (s) => s.get(id)) ?? null;
    } catch {
      return null;
    }
  },
  async listPacks() {
    try {
      return await tx(STORE_PACKS, "readonly", (s) => s.getAll()) ?? [];
    } catch {
      return [];
    }
  },
  async deletePack(id) {
    await tx(STORE_PACKS, "readwrite", (s) => s.delete(id));
  },
  async putEntries(list) {
    if (list.length) await putEntriesBatch(list);
  },
  async getEntry(normalized, lang) {
    try {
      const req = await tx(
        STORE_ENTRIES,
        "readonly",
        (s) => s.index(IDX_LEMMA_LANG).get([normalized, lang])
      );
      return req ?? null;
    } catch {
      return null;
    }
  },
  async queryByPrefix(prefix, lang, limit) {
    try {
      const range = IDBKeyRange.bound([prefix, lang], [prefix + "\uFFFF", lang]);
      const rows = await tx(
        STORE_ENTRIES,
        "readonly",
        (s) => s.index(IDX_LEMMA_LANG).getAll(range, limit)
      );
      return rows ?? [];
    } catch {
      return [];
    }
  },
  async deleteEntriesByPack(packId) {
    await openDb().then((db) => new Promise((resolve, reject) => {
      try {
        const transaction = db.transaction(STORE_ENTRIES, "readwrite");
        const idx = transaction.objectStore(STORE_ENTRIES).index(IDX_PACK);
        const req = idx.getAllKeys(IDBKeyRange.only(packId));
        req.onsuccess = () => {
          const store = transaction.objectStore(STORE_ENTRIES);
          for (const key of req.result) store.delete(key);
        };
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    }));
  },
  async putChunk(rec) {
    await tx(STORE_CHUNKS, "readwrite", (s) => s.put(rec));
  },
  async getChunk(packId, index) {
    try {
      return await tx(
        STORE_CHUNKS,
        "readonly",
        (s) => s.get(`${packId}:${index}`)
      ) ?? null;
    } catch {
      return null;
    }
  },
  async deleteChunksByPack(packId) {
    await openDb().then((db) => new Promise((resolve, reject) => {
      try {
        const transaction = db.transaction(STORE_CHUNKS, "readwrite");
        const idx = transaction.objectStore(STORE_CHUNKS).index(IDX_PACK);
        const req = idx.getAllKeys(IDBKeyRange.only(packId));
        req.onsuccess = () => {
          const store = transaction.objectStore(STORE_CHUNKS);
          for (const key of req.result) store.delete(key);
        };
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    }));
  },
  async clear() {
    await openDb().then((db) => new Promise((resolve, reject) => {
      try {
        const transaction = db.transaction([STORE_PACKS, STORE_ENTRIES, STORE_CHUNKS], "readwrite");
        transaction.objectStore(STORE_PACKS).clear();
        transaction.objectStore(STORE_ENTRIES).clear();
        transaction.objectStore(STORE_CHUNKS).clear();
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      } catch (err) {
        db.close();
        reject(err);
      }
    }));
  }
};
function backend() {
  return injected ?? (typeof indexedDB !== "undefined" ? nativeBackend : createMemoryOfflineBackend());
}
async function putPack(meta) {
  try {
    await backend().putPack(meta);
    return true;
  } catch {
    return false;
  }
}
async function getPack(id) {
  try {
    return await backend().getPack(id);
  } catch {
    return null;
  }
}
async function listOfflinePacks() {
  try {
    return await backend().listPacks();
  } catch {
    return [];
  }
}
async function deletePackMeta(id) {
  try {
    await backend().deletePack(id);
  } catch {
  }
}
async function putLexiconEntries(entries) {
  try {
    await backend().putEntries(entries);
    return true;
  } catch {
    return false;
  }
}
async function deletePackEntries(packId) {
  try {
    await backend().deleteEntriesByPack(packId);
  } catch {
  }
}
async function putPackChunk(rec) {
  try {
    await backend().putChunk(rec);
  } catch {
  }
}
async function getPackChunk(packId, index) {
  try {
    return await backend().getChunk(packId, index);
  } catch {
    return null;
  }
}
async function deletePackChunks(packId) {
  try {
    await backend().deleteChunksByPack(packId);
  } catch {
  }
}

// src/services/offlinePackService.ts
var MANIFEST_URL = "offline-packs/manifest.json";
var PACK_DIR = "offline-packs/";
var BATCH_SIZE = 500;
var DEFAULT_CHUNK_SIZE = 64 * 1024;
var telemetry = {
  downloads: 0,
  cacheHits: 0,
  resumedChunks: 0,
  checksumRetries: 0,
  writes: 0,
  aborts: 0,
  errors: 0
};
function getOfflineTelemetry() {
  return { ...telemetry };
}
function resetOfflineTelemetry() {
  telemetry.downloads = 0;
  telemetry.cacheHits = 0;
  telemetry.resumedChunks = 0;
  telemetry.checksumRetries = 0;
  telemetry.writes = 0;
  telemetry.aborts = 0;
  telemetry.errors = 0;
}
var testHooks = {};
function setOfflinePackTestHooks(hooks) {
  testHooks = hooks ?? {};
}
var bytesToArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
async function defaultFetcher(url, opts) {
  const headers = opts?.range ? { Range: `bytes=${opts.range[0]}-${opts.range[1]}` } : {};
  const res = await fetch(url, { headers, signal: opts?.signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { bytes: new Uint8Array(await res.arrayBuffer()), status: res.status };
}
async function defaultDecompressor(bytes) {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream unavailable");
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([bytesToArrayBuffer(bytes)]).stream().pipeThrough(ds);
  return await new Response(stream).text();
}
async function defaultHasher(bytes) {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytesToArrayBuffer(bytes));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  throw new Error("crypto.subtle unavailable");
}
async function defaultParser(text, packId) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const e = JSON.parse(line);
    out.push({ ...e, packId });
  }
  return out;
}
async function defaultEstimate() {
  if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    return { usage: e.usage || 0, quota: e.quota || 0 };
  }
  return { usage: 0, quota: 0 };
}
var fetcher = () => testHooks.fetcher ?? defaultFetcher;
var decompressor = () => testHooks.decompressor ?? defaultDecompressor;
var hasher = () => testHooks.hasher ?? defaultHasher;
var parser = () => testHooks.parser ?? defaultParser;
var estimate = () => testHooks.estimate ?? defaultEstimate;
var controllers = /* @__PURE__ */ new Map();
function abortPack(packId) {
  const c = controllers.get(packId);
  if (c) {
    c.abort();
    controllers.delete(packId);
  }
}
var mockOfflinePackService = {
  async listAvailable() {
    return [];
  },
  async download(packId) {
    return { ok: false, packId, code: "UNSUPPORTED", entriesWritten: 0, message: "\u6F14\u793A\u6A21\u5F0F\uFF1A\u672A\u63A5\u5165\u79BB\u7EBF\u5305\u6E90" };
  },
  pause() {
  },
  async remove() {
  },
  async listDownloaded() {
    return [];
  }
};
var manager = mockOfflinePackService;
function setOfflinePackService(service) {
  manager = service ?? mockOfflinePackService;
}
function getOfflinePackService() {
  return manager;
}
async function listPackCatalog() {
  try {
    return await manager.listAvailable();
  } catch {
    return await mockOfflinePackService.listAvailable();
  }
}
async function downloadOfflinePack(packId, opts) {
  try {
    return await manager.download(packId, opts);
  } catch (err) {
    const r = await mockOfflinePackService.download(packId);
    return { ...r, message: `\u6F14\u793A/\u964D\u7EA7\u6A21\u5F0F\uFF1A${err.message}` };
  }
}
async function removeOfflinePack(packId) {
  try {
    await manager.remove(packId);
  } catch {
  }
}
var manifestCache = null;
async function fetchManifest() {
  const { bytes } = await fetcher()(`${"./"}${MANIFEST_URL}`);
  const text = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.packages)) throw new Error("manifest \u683C\u5F0F\u9519\u8BEF");
  manifestCache = parsed;
  return parsed;
}
function packUrl(item) {
  return `${"./"}${PACK_DIR}${item.file}`;
}
async function downloadPackBytes(item, opts = {}) {
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
  const total = item.bytes;
  const chunks = Math.ceil(total / chunkSize);
  const parts = new Uint8Array(total);
  let resumed = 0;
  for (let i = 0; i < chunks; i++) {
    if (opts.signal?.aborted) throw new Error("ABORTED");
    const start = i * chunkSize;
    const end = Math.min(total, start + chunkSize) - 1;
    const done = await getPackChunk(item.id, i);
    if (done?.verified && done.data) {
      const cached = Uint8Array.from(atob(done.data), (c) => c.charCodeAt(0));
      if (cached.length === end - start + 1) {
        parts.set(cached, start);
        telemetry.resumedChunks += 1;
        resumed += 1;
        opts.onProgress?.({
          packId: item.id,
          status: "downloading",
          chunksDone: i + 1,
          chunksTotal: chunks,
          bytesDownloaded: Math.min(total, end + 1),
          bytesTotal: total,
          message: "\u7EED\u4F20"
        });
        continue;
      }
    }
    const { bytes } = await fetcher()(packUrl(item), { range: [start, end], signal: opts.signal });
    const piece = bytes.subarray(0, end - start + 1);
    parts.set(piece, start);
    let encoded = "";
    if (typeof btoa === "function") {
      encoded = btoa(String.fromCharCode(...piece));
    }
    await putPackChunk({
      key: `${item.id}:${i}`,
      packId: item.id,
      index: i,
      start,
      end,
      bytes: piece.length,
      verified: true,
      at: Date.now(),
      data: encoded
    });
    opts.onProgress?.({
      packId: item.id,
      status: "downloading",
      chunksDone: i + 1,
      chunksTotal: chunks,
      bytesDownloaded: Math.min(total, start + bytes.length),
      bytesTotal: total
    });
  }
  return { bytes: parts, resumed };
}
async function verifyOrRedownload(item, bytes, signal) {
  const hash = await hasher()(bytes);
  if (hash === item.sha256) return { ok: true, bytes, retried: false };
  telemetry.checksumRetries += 1;
  const again = await fetcher()(packUrl(item), { signal });
  const hash2 = await hasher()(again.bytes);
  return { ok: hash2 === item.sha256, bytes: again.bytes, retried: true };
}
async function writeEntries(entries, packId) {
  let written = 0;
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE).map((e) => ({ ...e, packId }));
    const ok = await putLexiconEntries(batch);
    if (!ok) break;
    written += batch.length;
  }
  telemetry.writes += written;
  return written;
}
async function removePackCascade(packId) {
  await deletePackMeta(packId);
  await deletePackEntries(packId);
  await deletePackChunks(packId);
}
async function markChunksVerified(packId, total, chunkSize = DEFAULT_CHUNK_SIZE) {
  for (let i = 0; i < total; i++) {
    const rec = await getPackChunk(packId, i);
    if (rec) await putPackChunk({ ...rec, verified: true });
  }
}
var realService = {
  async listAvailable() {
    try {
      return (await fetchManifest()).packages;
    } catch {
      const local = await listOfflinePacks();
      return local.map((m) => ({
        id: m.id,
        lang: m.lang,
        level: m.level,
        count: m.count,
        file: m.file,
        bytes: m.bytes,
        rawBytes: m.rawBytes,
        sha256: m.sha256
      }));
    }
  },
  async download(packId, opts) {
    telemetry.downloads += 1;
    const signal = opts?.signal;
    const controller = new AbortController();
    const relay = () => controller.abort();
    signal?.addEventListener("abort", relay, { once: true });
    controllers.set(packId, controller);
    const report = (status, extra = {}) => opts?.onProgress?.({ packId, status, chunksDone: 0, chunksTotal: 0, bytesDownloaded: 0, bytesTotal: 0, ...extra });
    try {
      report("checking");
      const existing = await getPack(packId);
      if (existing?.status === "ready") {
        telemetry.cacheHits += 1;
        report("ready", { message: "\u5DF2\u4E0B\u8F7D\uFF0C\u76F4\u63A5\u4F7F\u7528\u672C\u673A\u7F13\u5B58" });
        return { ok: true, packId, code: "OK", entriesWritten: existing.count, message: "cache hit" };
      }
      const manifest = manifestCache || await fetchManifest();
      const item = manifest.packages.find((p) => p.id === packId);
      if (!item) return { ok: false, packId, code: "UNSUPPORTED", entriesWritten: 0, message: "\u5305\u4E0D\u5B58\u5728\u4E8E manifest" };
      const space = await estimate()();
      if (space.quota > 0 && space.quota - space.usage < item.bytes * 2) {
        return { ok: false, packId, code: "NO_SPACE", entriesWritten: 0, message: "\u672C\u673A\u7A7A\u95F4\u4E0D\u8DB3" };
      }
      report("downloading");
      const { bytes, resumed } = await downloadPackBytes(item, { ...opts, signal: controller.signal });
      if (controller.signal.aborted) {
        telemetry.aborts += 1;
        return { ok: false, packId, code: "ABORTED", entriesWritten: 0, message: "\u5DF2\u53D6\u6D88" };
      }
      report("decompressing");
      const text = await decompressor()(bytes);
      report("verifying");
      const verified = await verifyOrRedownload(item, bytes, controller.signal);
      if (!verified.ok) {
        await putPack({
          id: packId,
          lang: item.lang,
          level: item.level,
          count: item.count,
          file: item.file,
          bytes: item.bytes,
          rawBytes: item.rawBytes,
          sha256: item.sha256,
          status: "error",
          chunksDone: 0,
          chunksTotal: 1,
          downloadedAt: Date.now(),
          dataVersion: manifest.generatedAt,
          error: "SHA-256 \u6821\u9A8C\u5931\u8D25\uFF08\u5DF2\u91CD\u8BD5\u4E00\u6B21\uFF09"
        });
        return { ok: false, packId, code: "CHECKSUM_FAILED", entriesWritten: 0, message: "\u6821\u9A8C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5" };
      }
      report("writing");
      const entries = await parser()(text, packId);
      const written = await writeEntries(entries, packId);
      await putPack({
        id: packId,
        lang: item.lang,
        level: item.level,
        count: written,
        file: item.file,
        bytes: item.bytes,
        rawBytes: item.rawBytes,
        sha256: item.sha256,
        status: "ready",
        chunksDone: 0,
        chunksTotal: 0,
        downloadedAt: Date.now(),
        dataVersion: manifest.generatedAt
      });
      await deletePackChunks(packId);
      report("ready", { bytesDownloaded: item.bytes, bytesTotal: item.bytes });
      return { ok: true, packId, code: "OK", entriesWritten: written };
    } catch (err) {
      const aborted = controller.signal.aborted || err.message === "ABORTED";
      if (aborted) {
        telemetry.aborts += 1;
        await putPack({
          id: packId,
          lang: "en",
          level: "",
          count: 0,
          file: "",
          bytes: 0,
          rawBytes: 0,
          sha256: "",
          status: "paused",
          chunksDone: 0,
          chunksTotal: 0,
          downloadedAt: Date.now(),
          dataVersion: ""
        }).catch(() => {
        });
        return { ok: false, packId, code: "ABORTED", entriesWritten: 0, message: "\u5DF2\u6682\u505C\uFF0C\u4E0B\u6B21\u53EF\u7EED\u4F20" };
      }
      telemetry.errors += 1;
      return { ok: false, packId, code: "NETWORK", entriesWritten: 0, message: err.message };
    } finally {
      signal?.removeEventListener("abort", relay);
      controllers.delete(packId);
    }
  },
  pause(packId) {
    abortPack(packId);
  },
  async remove(packId) {
    await removePackCascade(packId);
  },
  async listDownloaded() {
    return listOfflinePacks();
  }
};
function configureOfflinePacks(enabled) {
  setOfflinePackService(enabled ? realService : null);
}
configureOfflinePacks(true);
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  abortPack,
  configureOfflinePacks,
  downloadOfflinePack,
  downloadPackBytes,
  fetchManifest,
  getOfflinePackService,
  getOfflineTelemetry,
  listPackCatalog,
  markChunksVerified,
  mockOfflinePackService,
  offlinePackService,
  packUrl,
  removeOfflinePack,
  removePackCascade,
  resetOfflineTelemetry,
  setOfflinePackService,
  setOfflinePackTestHooks,
  verifyOrRedownload,
  writeEntries
});
