/**
 * A small tar writer and a strict tar reader, for the backup file. The reader takes a file from outside, so it accepts
 * only plain files with one of the names it is given, never uses a path from the file, and stops at anything else.
 */
import { createReadStream, createWriteStream } from "node:fs";
import type { Readable, Writable } from "node:stream";

const BLOCK = 512;

export class TarError extends Error {}

function octal(n: number, width: number): Buffer {
  return Buffer.from(`${n.toString(8).padStart(width - 1, "0")}\0`, "latin1");
}

function header(name: string, size: number): Buffer {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, "utf8");
  octal(0o600, 8).copy(h, 100);
  octal(0, 8).copy(h, 108);
  octal(0, 8).copy(h, 116);
  octal(size, 12).copy(h, 124);
  octal(Math.floor(Date.now() / 1000), 12).copy(h, 136);
  h.fill(0x20, 148, 156); // the checksum counts these eight bytes as spaces
  h.write("0", 156, "latin1");
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return h;
}

async function put(out: Writable, chunk: Buffer): Promise<void> {
  if (!out.write(chunk)) await new Promise<void>((ok) => out.once("drain", ok));
}

export type TarFile = { name: string; data: Buffer } | { name: string; path: string; size: number };

/** Writes the files (and the end of the tar). Does not close `out`. */
export async function writeTar(out: Writable, files: TarFile[]): Promise<void> {
  for (const f of files) {
    const size = "data" in f ? f.data.length : f.size;
    await put(out, header(f.name, size));
    if ("data" in f) await put(out, f.data);
    else for await (const chunk of createReadStream(f.path)) await put(out, chunk as Buffer);
    if (size % BLOCK) await put(out, Buffer.alloc(BLOCK - (size % BLOCK)));
  }
  await put(out, Buffer.alloc(BLOCK * 2));
}

/** Reads bytes from a stream, as many as asked for. */
class Bytes {
  private it: AsyncIterator<Buffer>;
  private rest = Buffer.alloc(0);
  constructor(input: Readable) {
    this.it = input[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }
  /** Up to `max` bytes; empty at the end of the input. */
  async some(max: number): Promise<Buffer> {
    if (!this.rest.length) {
      const n = await this.it.next();
      if (n.done) return Buffer.alloc(0);
      this.rest = Buffer.from(n.value);
    }
    const out = this.rest.subarray(0, max);
    this.rest = this.rest.subarray(out.length);
    return out;
  }
  async exact(n: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let got = 0;
    while (got < n) {
      const b = await this.some(n - got);
      if (!b.length) throw new TarError("the backup file ends too early (is it cut off?)");
      parts.push(b);
      got += b.length;
    }
    return Buffer.concat(parts);
  }
  async drain(): Promise<void> {
    while ((await this.some(1 << 20)).length);
  }
}

const cString = (b: Buffer) => {
  const z = b.indexOf(0);
  return b.subarray(0, z < 0 ? b.length : z).toString("utf8");
};

/**
 * Reads the tar from `input` into `destination(name)`, a path chosen by the caller. Only the names in `allowed` are
 * taken, each once, and only as plain files; any other entry stops the restore. Returns the names it read, in order.
 * `maxSize` limits a file by name (default: no limit).
 */
export async function readTar(input: Readable, allowed: readonly string[], destination: (name: string) => string, maxSize: (name: string) => number = () => Infinity): Promise<string[]> {
  const bytes = new Bytes(input);
  const seen: string[] = [];
  for (;;) {
    const h = await bytes.exact(BLOCK);
    if (h.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (sum !== parseInt(cString(h.subarray(148, 156)).trim() || "x", 8)) throw new TarError("this is not a backup file made by torca-webos (bad tar header)");
    const name = cString(h.subarray(0, 100));
    const type = h[156] === 0 ? "0" : String.fromCharCode(h[156]);
    if (type !== "0") throw new TarError(`the backup file has an entry that is not a plain file (${JSON.stringify(name)}); refused`);
    if (!allowed.includes(name) || cString(h.subarray(345, 500))) throw new TarError(`the backup file has an entry that does not belong in it (${JSON.stringify(name)}); refused`);
    if (seen.includes(name)) throw new TarError(`the backup file has ${name} twice; refused`);
    if (!/^[0-7]+$/.test(cString(h.subarray(124, 136)).trim())) throw new TarError("the backup file has an entry with an unreadable size; refused");
    const size = parseInt(cString(h.subarray(124, 136)).trim(), 8);
    if (size > maxSize(name)) throw new TarError(`${name} in the backup file is too big; refused`);
    const out = createWriteStream(destination(name), { flags: "wx", mode: 0o600 });
    const done = new Promise<void>((ok, bad) => out.once("finish", ok).once("error", bad));
    done.catch(() => {});
    try {
      for (let left = size; left > 0; ) {
        const b = await bytes.some(Math.min(left, 1 << 20));
        if (!b.length) throw new TarError("the backup file ends too early (is it cut off?)");
        left -= b.length;
        await put(out, Buffer.from(b));
      }
    } finally {
      out.end();
      await done.catch(() => {});
    }
    if (size % BLOCK) await bytes.exact(BLOCK - (size % BLOCK));
    seen.push(name);
  }
  await bytes.drain();
  return seen;
}
