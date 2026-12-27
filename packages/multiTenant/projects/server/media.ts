import { createHash } from "node:crypto";
import { createReadStream, lstat } from "@toonflow/file";

// ACT: 单进程按单次操作的最大原文件大小预留，避免并发请求无限堆积。转码和存储驱动的额外内存不在此限额内。
let reservedMiB = 0;
export async function withMediaBuffer<T>(limitMiB: number, run: () => Promise<T>) {
  if (reservedMiB + limitMiB > 256) throw Object.assign(new Error("素材处理繁忙，请稍后重试"), { status: 429 });
  reservedMiB += limitMiB;
  try { return await run(); }
  finally { reservedMiB -= limitMiB; }
}

type Snapshot = { bytes: number; digest: string };
export function readMedia(path: string, limitMiB: number): Promise<{ bytes: Buffer; digest: string }>;
export function readMedia(path: string, limitMiB: number, expected: Snapshot): Promise<void>;
export async function readMedia(path: string, limitMiB: number, expected?: Snapshot): Promise<{ bytes: Buffer; digest: string } | void> {
  const info = await lstat(path).catch(error => {
    if (error.code === "ENOENT") throw Object.assign(new Error("样片或素材文件不存在，请重新选择"), { status: 404 });
    throw error;
  });
  const changed = () => Object.assign(new Error("样片或素材已变化，请重新确认版本"), { status: 409 });
  if (expected && info.size !== expected.bytes) throw changed();
  if (!info.isFile() || !info.size || info.size > limitMiB * 1024 * 1024) {
    throw Object.assign(new Error(`请选择不超过 ${limitMiB} MiB 的有效文件`), { status: 400 });
  }
  const hash = createHash("sha256");
  const bytes = expected ? undefined : Buffer.alloc(info.size);
  let offset = 0;
  for await (const chunk of createReadStream(path)) {
    if (offset + chunk.length > info.size) throw changed();
    bytes?.set(chunk, offset);
    hash.update(chunk);
    offset += chunk.length;
  }
  const digest = hash.digest("hex");
  if (offset !== info.size || expected && digest !== expected.digest) throw changed();
  if (bytes) return { bytes, digest };
}
