export type PackFileRole =
  | "sponsor_model"
  | "sponsor_tokenizer"
  | "asr_model"
  | "asr_tokens"
  | "asr_cmvn"
  | "tinyasr_model"
  | "tinyasr_vad";

export interface PackFileEntry {
  role: PackFileRole;
  path: string;
  size: number;
  sha256?: string;
}

export interface PackManifest {
  format: "bsb-model-pack";
  schemaVersion: 1;
  variant?: string;
  name: string;
  version: string;
  createdAt?: string;
  files: PackFileEntry[];
}

export interface ZipEntryLocation {
  path: string;
  method: number; // 0 = STORE
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const VALID_ROLES = new Set<PackFileRole>([
  "sponsor_model",
  "sponsor_tokenizer",
  "asr_model",
  "asr_tokens",
  "asr_cmvn",
  "tinyasr_model",
  "tinyasr_vad",
]);

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_EOCD_SEARCH = 65557; // 22 bytes + 65535 max comment

const textDecoder = new TextDecoder("utf-8");

async function readSlice(blob: Blob, start: number, length: number): Promise<DataView> {
  const buf = await blob.slice(start, start + length).arrayBuffer();
  return new DataView(buf);
}

/**
 * 解析标准 ZIP 文件尾部 EOCD + Central Directory（仅读取几 KB，零全量加载内存）
 */
export async function readZipDirectory(blob: Blob): Promise<Map<string, ZipEntryLocation>> {
  const totalSize = blob.size;
  if (totalSize < 22) {
    throw new Error("文件过小，不是有效的 ZIP 整合包");
  }

  const tailLen = Math.min(totalSize, MAX_EOCD_SEARCH);
  const tailStart = totalSize - tailLen;
  const tail = await readSlice(blob, tailStart, tailLen);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === SIG_EOCD) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("未找到 ZIP EOCD 记录，文件可能已损坏或未下载完整");
  }

  const cdSize = tail.getUint32(eocdPos + 12, true);
  const cdOffset = tail.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > totalSize) {
    throw new Error("ZIP 中央目录越界，文件可能已损坏");
  }

  const cd = await readSlice(blob, cdOffset, cdSize);
  const entries = new Map<string, ZipEntryLocation>();

  let pos = 0;
  while (pos + 46 <= cdSize) {
    if (cd.getUint32(pos, true) !== SIG_CENTRAL) break;
    const method = cd.getUint16(pos + 10, true);
    const compressedSize = cd.getUint32(pos + 20, true);
    const uncompressedSize = cd.getUint32(pos + 24, true);
    const nameLen = cd.getUint16(pos + 28, true);
    const extraLen = cd.getUint16(pos + 30, true);
    const commentLen = cd.getUint16(pos + 32, true);
    const localHeaderOffset = cd.getUint32(pos + 42, true);

    const nameBytes = new Uint8Array(cd.buffer, cd.byteOffset + pos + 46, nameLen);
    const path = textDecoder.decode(nameBytes).replace(/\\/g, "/");

    entries.set(path, {
      path,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * 定位 ZIP 条目的实际数据区 Blob 切片（仅支持 ZIP_STORED method=0）
 */
export async function getZipEntryBlob(
  blob: Blob,
  entry: ZipEntryLocation
): Promise<Blob> {
  if (entry.method !== 0) {
    throw new Error(
      `整合包内文件 ${entry.path} 使用了压缩 (method=${entry.method})，请使用 ZIP_STORED（零压缩）打包`
    );
  }
  const lfh = await readSlice(blob, entry.localHeaderOffset, 30);
  if (lfh.getUint32(0, true) !== SIG_LOCAL) {
    throw new Error(`ZIP 本地文件头损坏: ${entry.path}`);
  }
  const nameLen = lfh.getUint16(26, true);
  const extraLen = lfh.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.uncompressedSize;
  if (dataEnd > blob.size) {
    throw new Error(`整合包内文件 ${entry.path} 数据截断`);
  }
  return blob.slice(dataStart, dataEnd);
}

/**
 * 读取并校验整合包中的 pack.json
 */
export async function readAndValidatePack(blob: Blob): Promise<{
  manifest: PackManifest;
  directory: Map<string, ZipEntryLocation>;
}> {
  const directory = await readZipDirectory(blob);
  const manifestLoc = directory.get("pack.json");
  if (!manifestLoc) {
    throw new Error("整合包缺少根目录 pack.json 清单文件");
  }

  const manifestBlob = await getZipEntryBlob(blob, manifestLoc);
  let manifest: PackManifest;
  try {
    manifest = JSON.parse(await manifestBlob.text()) as PackManifest;
  } catch {
    throw new Error("pack.json 不是合法的 JSON");
  }

  if (manifest.format !== "bsb-model-pack" || manifest.schemaVersion !== 1) {
    throw new Error(`不支持的整合包格式: ${manifest.format} v${manifest.schemaVersion}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error("pack.json 中 files 列表为空");
  }

  for (const item of manifest.files) {
    if (!VALID_ROLES.has(item.role)) {
      throw new Error(`未知的文件角色: ${String(item.role)}`);
    }
    const loc = directory.get(item.path);
    if (!loc) {
      throw new Error(`pack.json 声明的文件不存在于包内: ${item.path}`);
    }
    if (loc.method !== 0) {
      throw new Error(`文件 ${item.path} 必须以零压缩 (ZIP_STORED) 存储`);
    }
    if (item.size > 0 && loc.uncompressedSize !== item.size) {
      throw new Error(
        `文件 ${item.path} 大小不匹配（清单 ${item.size} vs 实际 ${loc.uncompressedSize}）`
      );
    }
  }

  return { manifest, directory };
}
