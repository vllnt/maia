import { gzipSync } from "node:zlib";

const BLOCK = 512;

export type TarEntry = {
  readonly data?: string;
  readonly linkname?: string;
  readonly mode?: number;
  readonly name: string;
  /** The tar type flag: "0" file (default), "5" directory, "1" hard link, "2" symbolic link, "3" device, "6" FIFO, "x" extended header. */
  readonly type?: string;
};

const put = (block: Buffer, text: string, from: number): void => {
  block.write(text, from, "utf8");
};

const octal = (value: number, width: number): string =>
  `${value.toString(8).padStart(width - 1, "0")}\0`;

const headerOf = (entry: TarEntry, size: number): Buffer => {
  const block = Buffer.alloc(BLOCK);
  put(block, entry.name, 0);
  put(block, octal(entry.mode ?? 0o644, 8), 100);
  put(block, octal(0, 8), 108);
  put(block, octal(0, 8), 116);
  put(block, octal(size, 12), 124);
  put(block, octal(0, 12), 136);
  put(block, "        ", 148);
  put(block, entry.type ?? "0", 156);
  put(block, entry.linkname ?? "", 157);
  put(block, "ustar\u000000", 257);
  const sum = block.reduce((total, byte) => total + byte, 0);
  put(block, `${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

const dataBlocks = (data: Buffer): Buffer =>
  Buffer.concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);

const blocksOf = (entry: TarEntry): Buffer => {
  const data = Buffer.from(entry.data ?? "");
  return Buffer.concat([headerOf(entry, data.length), dataBlocks(data)]);
};

/** A gzip tarball of the given entries, built by hand so a test can plant any entry type. */
export const tarOf = (entries: readonly TarEntry[]): Buffer =>
  gzipSync(Buffer.concat([...entries.map(blocksOf), Buffer.alloc(BLOCK * 2)]));

/** One pax extended-header record, `<length> <key>=<value>\n`. */
export const paxRecord = (key: string, value: string): string => {
  const body = ` ${key}=${value}\n`;
  const digits = String(body.length).length;
  const total = body.length + digits;
  const length = String(total).length === digits ? total : total + 1;
  return `${String(length)}${body}`;
};
