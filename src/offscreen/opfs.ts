import {
  ASR_CMVN_FILENAME,
  ASR_MODEL_FILENAME,
  ASR_OPFS_DIR_NAME,
  ASR_TOKENS_FILENAME,
  MODEL_FILENAME,
  MODEL_VERSION,
  OPFS_DIR_NAME,
  TINYASR_MODEL_FILENAME,
  TINYASR_OPFS_DIR_NAME,
  TINYASR_VAD_FILENAME,
  TOKENIZER_FILENAME,
} from "../shared/constants";
import {
  getZipEntryBlob,
  type PackFileRole,
  type PackManifest,
  readAndValidatePack,
} from "../shared/pack";
import type {
  AsrStorageInfo,
  ModelStorageInfo,
  TinyAsrStorageInfo,
} from "../shared/types";

export type ManagedModelFile = typeof MODEL_FILENAME | typeof TOKENIZER_FILENAME;
export type ManagedAsrFile =
  | typeof ASR_MODEL_FILENAME
  | typeof ASR_TOKENS_FILENAME
  | typeof ASR_CMVN_FILENAME;
export type ManagedTinyAsrFile =
  | typeof TINYASR_MODEL_FILENAME
  | typeof TINYASR_VAD_FILENAME;

async function getDir(dirName: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(dirName, { create: true });
}

async function getModelDir(): Promise<FileSystemDirectoryHandle> {
  return getDir(OPFS_DIR_NAME);
}

async function getAsrDir(): Promise<FileSystemDirectoryHandle> {
  return getDir(ASR_OPFS_DIR_NAME);
}

async function getTinyAsrDir(): Promise<FileSystemDirectoryHandle> {
  return getDir(TINYASR_OPFS_DIR_NAME);
}

async function getFileMeta(
  dir: FileSystemDirectoryHandle,
  name: string
): Promise<{ size: number; lastModified: number }> {
  try {
    const handle = await dir.getFileHandle(name);
    const file = await handle.getFile();
    return { size: file.size, lastModified: file.lastModified || 0 };
  } catch {
    return { size: 0, lastModified: 0 };
  }
}

export async function getStorageInfo(): Promise<ModelStorageInfo> {
  const dir = await getModelDir();
  const [modelMeta, tokMeta] = await Promise.all([
    getFileMeta(dir, MODEL_FILENAME),
    getFileMeta(dir, TOKENIZER_FILENAME),
  ]);
  const updatedAt = Math.max(modelMeta.lastModified, tokMeta.lastModified) || null;

  return {
    modelReady: modelMeta.size > 1024 * 1024, // > 1 MiB 视为完整模型
    tokenizerReady: tokMeta.size > 100 * 1024, // > 100 KiB 视为有效词表
    modelSizeBytes: modelMeta.size,
    tokenizerSizeBytes: tokMeta.size,
    modelVersion: MODEL_VERSION,
    updatedAt,
  };
}

export async function readOpfsFileBuffer(
  name: ManagedModelFile
): Promise<ArrayBuffer> {
  const dir = await getModelDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.arrayBuffer();
}

export async function readOpfsFileText(name: ManagedModelFile): Promise<string> {
  const dir = await getModelDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.text();
}

export async function writeOpfsFileBuffer(
  name: ManagedModelFile,
  buffer: ArrayBuffer
): Promise<number> {
  const dir = await getModelDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(buffer);
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return buffer.byteLength;
}

export async function writeOpfsFileFromBlob(
  name: ManagedModelFile,
  file: Blob,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const dir = await getModelDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  const total = file.size;
  let loaded = 0;
  try {
    const reader = file.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
      }
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return loaded;
}

export async function downloadFileToOpfs(
  url: string,
  name: ManagedModelFile,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const resp = await fetch(url, { cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`下载 ${name} 失败: HTTP ${resp.status}`);
  }
  const total = Number(resp.headers.get("content-length") || 0) || 0;
  const dir = await getModelDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();

  let loaded = 0;
  try {
    if (resp.body) {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await writable.write(value);
          loaded += value.byteLength;
          onProgress?.(loaded, total);
        }
      }
    } else {
      const buf = await resp.arrayBuffer();
      await writable.write(buf);
      loaded = buf.byteLength;
      onProgress?.(loaded, total || loaded);
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }

  return loaded;
}

export async function clearOpfsModels(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(OPFS_DIR_NAME, { recursive: true });
  } catch {
    // ignore if directory does not exist
  }
}

export async function getAsrStorageInfo(): Promise<AsrStorageInfo> {
  const dir = await getAsrDir();
  const [modelMeta, tokensMeta, cmvnMeta] = await Promise.all([
    getFileMeta(dir, ASR_MODEL_FILENAME),
    getFileMeta(dir, ASR_TOKENS_FILENAME),
    getFileMeta(dir, ASR_CMVN_FILENAME),
  ]);
  return {
    modelReady: modelMeta.size > 10 * 1024 * 1024, // > 10 MiB
    tokensReady: tokensMeta.size > 50 * 1024, // > 50 KiB
    cmvnReady: cmvnMeta.size > 1024, // > 1 KiB
    modelSizeBytes: modelMeta.size,
    tokensSizeBytes: tokensMeta.size,
    cmvnSizeBytes: cmvnMeta.size,
  };
}

export async function readAsrFileBuffer(name: ManagedAsrFile): Promise<ArrayBuffer> {
  const dir = await getAsrDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.arrayBuffer();
}

export async function readAsrFileText(name: ManagedAsrFile): Promise<string> {
  const dir = await getAsrDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.text();
}

export async function writeAsrFileFromBlob(
  name: ManagedAsrFile,
  file: Blob,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const dir = await getAsrDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  const total = file.size;
  let loaded = 0;
  try {
    const reader = file.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
      }
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return loaded;
}

export async function downloadAsrFileToOpfs(
  url: string,
  name: ManagedAsrFile,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const resp = await fetch(url, { cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`下载 ASR ${name} 失败: HTTP ${resp.status}`);
  }
  const total = Number(resp.headers.get("content-length") || 0) || 0;
  const dir = await getAsrDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();

  let loaded = 0;
  try {
    if (resp.body) {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await writable.write(value);
          loaded += value.byteLength;
          onProgress?.(loaded, total);
        }
      }
    } else {
      const buf = await resp.arrayBuffer();
      await writable.write(buf);
      loaded = buf.byteLength;
      onProgress?.(loaded, total || loaded);
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return loaded;
}

export async function clearOpfsAsrModels(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(ASR_OPFS_DIR_NAME, { recursive: true });
  } catch {
    // ignore if directory does not exist
  }
}

export async function getTinyAsrStorageInfo(): Promise<TinyAsrStorageInfo> {
  const dir = await getTinyAsrDir();
  const [modelMeta, vadMeta] = await Promise.all([
    getFileMeta(dir, TINYASR_MODEL_FILENAME),
    getFileMeta(dir, TINYASR_VAD_FILENAME),
  ]);
  return {
    modelReady: modelMeta.size > 5 * 1024 * 1024, // > 5 MiB
    vadReady: vadMeta.size > 100 * 1024, // > 100 KiB
    modelSizeBytes: modelMeta.size,
    vadSizeBytes: vadMeta.size,
  };
}

export async function readTinyAsrFileBuffer(
  name: ManagedTinyAsrFile
): Promise<ArrayBuffer> {
  const dir = await getTinyAsrDir();
  const handle = await dir.getFileHandle(name);
  const file = await handle.getFile();
  return file.arrayBuffer();
}

export async function writeTinyAsrFileFromBlob(
  name: ManagedTinyAsrFile,
  file: Blob,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const dir = await getTinyAsrDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  const total = file.size;
  let loaded = 0;
  try {
    const reader = file.stream().getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await writable.write(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
      }
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return loaded;
}

export async function downloadTinyAsrFileToOpfs(
  url: string,
  name: ManagedTinyAsrFile,
  onProgress?: (loaded: number, total: number) => void
): Promise<number> {
  const resp = await fetch(url, { cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`下载 tinyasr ${name} 失败: HTTP ${resp.status}`);
  }
  const total = Number(resp.headers.get("content-length") || 0) || 0;
  const dir = await getTinyAsrDir();
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  let loaded = 0;
  try {
    if (resp.body) {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          await writable.write(value);
          loaded += value.byteLength;
          onProgress?.(loaded, total);
        }
      }
    } else {
      const buf = await resp.arrayBuffer();
      await writable.write(buf);
      loaded = buf.byteLength;
      onProgress?.(loaded, total || loaded);
    }
    await writable.close();
  } catch (err) {
    await writable.abort();
    throw err;
  }
  return loaded;
}

export async function clearOpfsTinyAsrModels(): Promise<void> {
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry(TINYASR_OPFS_DIR_NAME, { recursive: true });
  } catch {
    // ignore if directory does not exist
  }
}

const TEMP_PACK_NAME = "__bsb_tmp_pack.zip";

function mapRoleToTarget(role: PackFileRole): {
  kind: "sponsor" | "asr" | "tinyasr";
  fileName: ManagedModelFile | ManagedAsrFile | ManagedTinyAsrFile;
} {
  switch (role) {
    case "sponsor_model":
      return { kind: "sponsor", fileName: MODEL_FILENAME };
    case "sponsor_tokenizer":
      return { kind: "sponsor", fileName: TOKENIZER_FILENAME };
    case "asr_model":
      return { kind: "asr", fileName: ASR_MODEL_FILENAME };
    case "asr_tokens":
      return { kind: "asr", fileName: ASR_TOKENS_FILENAME };
    case "asr_cmvn":
      return { kind: "asr", fileName: ASR_CMVN_FILENAME };
    case "tinyasr_model":
      return { kind: "tinyasr", fileName: TINYASR_MODEL_FILENAME };
    case "tinyasr_vad":
      return { kind: "tinyasr", fileName: TINYASR_VAD_FILENAME };
  }
}

/**
 * 从本地 File 或 OPFS 临时 Blob 中流式解包写入对应 OPFS 文件（零解压、极低内存）
 */
export async function importPackFromBlob(
  blob: Blob,
  onProgress?: (pct: number, label: string) => void
): Promise<PackManifest> {
  onProgress?.(0, "校验 pack.json...");
  const { manifest, directory } = await readAndValidatePack(blob);

  const totalBytes = manifest.files.reduce(
    (sum, item) => sum + (directory.get(item.path)?.uncompressedSize ?? 0),
    0
  );
  let writtenBytes = 0;

  for (const item of manifest.files) {
    const loc = directory.get(item.path);
    if (!loc) continue;
    const entryBlob = await getZipEntryBlob(blob, loc);
    const target = mapRoleToTarget(item.role);

    const onFileProg = (loaded: number) => {
      if (totalBytes > 0) {
        const pct = Math.min(99, Math.round(((writtenBytes + loaded) / totalBytes) * 100));
        onProgress?.(pct, `写入 ${item.path} (${pct}%)`);
      }
    };

    if (target.kind === "asr") {
      await writeAsrFileFromBlob(target.fileName as ManagedAsrFile, entryBlob, onFileProg);
    } else if (target.kind === "tinyasr") {
      await writeTinyAsrFileFromBlob(
        target.fileName as ManagedTinyAsrFile,
        entryBlob,
        onFileProg
      );
    } else {
      await writeOpfsFileFromBlob(target.fileName as ManagedModelFile, entryBlob, onFileProg);
    }
    writtenBytes += loc.uncompressedSize;
  }

  onProgress?.(100, `导入完成: ${manifest.name}`);
  return manifest;
}

/**
 * 从远程 URL 流式下载整合包 .zip 到 OPFS 临时文件，解包写入后自动清理临时文件
 */
export async function downloadAndImportPack(
  url: string,
  onProgress?: (pct: number, label: string) => void
): Promise<PackManifest> {
  const cleanUrl = url.trim();
  if (!cleanUrl) {
    throw new Error("请先填写整合包 .zip 的 URL");
  }

  const root = await navigator.storage.getDirectory();
  const tmpHandle = await root.getFileHandle(TEMP_PACK_NAME, { create: true });

  try {
    onProgress?.(0, "连接远程整合包...");
    const resp = await fetch(cleanUrl, { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`下载整合包失败: HTTP ${resp.status}`);
    }
    const total = Number(resp.headers.get("content-length") || 0) || 0;
    const writable = await tmpHandle.createWritable();
    let loaded = 0;
    try {
      if (resp.body) {
        const reader = resp.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            await writable.write(value);
            loaded += value.byteLength;
            if (total > 0) {
              const pct = Math.min(75, Math.round((loaded / total) * 75));
              onProgress?.(
                pct,
                `下载中 ${(loaded / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MiB`
              );
            }
          }
        }
      } else {
        const buf = await resp.arrayBuffer();
        await writable.write(buf);
      }
      await writable.close();
    } catch (err) {
      await writable.abort();
      throw err;
    }

    const file = await tmpHandle.getFile();
    return await importPackFromBlob(file, (pct, label) => {
      const mapped = 75 + Math.round(pct * 0.25);
      onProgress?.(mapped, label);
    });
  } finally {
    try {
      await root.removeEntry(TEMP_PACK_NAME);
    } catch {
      // ignore cleanup error
    }
  }
}
