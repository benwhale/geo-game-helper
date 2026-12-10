import { Inflate } from "fflate";

/** One file inside a zip archive, located from the central directory. */
export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** Offset of the entry's local file header. */
  headerOffset: number;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 0x100000000;

/**
 * List the files in a zip archive without decompressing anything. Handles
 * Zip64, which national GTFS feeds need once a file passes 4 GB.
 */
export function listZip(zip: Uint8Array): ZipEntry[] {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (u32(zip, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  let count = u16(zip, eocd + 10);
  let cdOffset = u32(zip, eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && u32(zip, loc) === 0x07064b50) {
      const z64 = u64(zip, loc + 8);
      count = u64(zip, z64 + 32);
      cdOffset = u64(zip, z64 + 48);
    }
  }
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (u32(zip, p) !== 0x02014b50) throw new Error("Corrupt zip central directory");
    const nameLen = u16(zip, p + 28);
    const extraLen = u16(zip, p + 30);
    const commentLen = u16(zip, p + 32);
    let compressedSize = u32(zip, p + 20);
    let size = u32(zip, p + 24);
    let headerOffset = u32(zip, p + 42);
    // Zip64 extra field holds whichever values overflowed, in this order.
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = u16(zip, e);
      const len = u16(zip, e + 2);
      if (id === 1) {
        let q = e + 4;
        if (size === 0xffffffff) (size = u64(zip, q)), (q += 8);
        if (compressedSize === 0xffffffff) (compressedSize = u64(zip, q)), (q += 8);
        if (headerOffset === 0xffffffff) headerOffset = u64(zip, q);
      }
      e += 4 + len;
    }
    out.push({
      name: dec.decode(zip.subarray(p + 46, p + 46 + nameLen)),
      method: u16(zip, p + 10),
      compressedSize,
      size,
      headerOffset,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * Decompress one zip entry in chunks, so a file far bigger than the
 * largest possible string (about 512 MB in Chrome) can still be read.
 */
export function streamZipEntry(
  zip: Uint8Array,
  entry: ZipEntry,
  onChunk: (bytes: Uint8Array, final: boolean) => void,
  chunkSize = 1 << 20,
): void {
  const h = entry.headerOffset;
  if (u32(zip, h) !== 0x04034b50) throw new Error(`Corrupt zip entry ${entry.name}`);
  const start = h + 30 + u16(zip, h + 26) + u16(zip, h + 28);
  const data = zip.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    for (let o = 0; o < data.length; o += chunkSize) {
      onChunk(data.subarray(o, o + chunkSize), o + chunkSize >= data.length);
    }
    if (data.length === 0) onChunk(data, true);
    return;
  }
  if (entry.method !== 8) throw new Error(`Unsupported zip compression in ${entry.name}`);
  const inf = new Inflate((chunk, final) => onChunk(chunk, final));
  for (let o = 0; o < data.length; o += chunkSize) {
    inf.push(data.subarray(o, o + chunkSize), o + chunkSize >= data.length);
  }
  if (data.length === 0) inf.push(data, true);
}

/**
 * Like streamZipEntry but uses the browser's native DecompressionStream
 * when there is one, which is several times faster than fflate.
 */
export async function streamZipEntryAsync(
  zip: Uint8Array,
  entry: ZipEntry,
  onChunk: (bytes: Uint8Array, final: boolean) => void,
): Promise<void> {
  if (entry.method !== 8 || typeof DecompressionStream === "undefined") {
    streamZipEntry(zip, entry, onChunk);
    return;
  }
  const h = entry.headerOffset;
  if (u32(zip, h) !== 0x04034b50) throw new Error(`Corrupt zip entry ${entry.name}`);
  const start = h + 30 + u16(zip, h + 26) + u16(zip, h + 28);
  const data = zip.subarray(start, start + entry.compressedSize);
  const chunk = 1 << 22;
  let o = 0;
  const src = new ReadableStream<BufferSource>({
    pull(ctrl) {
      if (o >= data.length) return ctrl.close();
      ctrl.enqueue(data.slice(o, o + chunk));
      o += chunk;
    },
  });
  const reader = src.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(value, false);
  }
  onChunk(new Uint8Array(0), true);
}
