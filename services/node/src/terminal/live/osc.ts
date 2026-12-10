import { Buffer } from "node:buffer";

import * as P from "@maiaos/protocol";

const OSC7 = /^file:\/\/(?:[A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\])(\/[^?#]*)$/u;
const OSC133 = /^(?:([ABC])(?:;.*)?|D(?:;(0|[1-9][0-9]{0,2}))?)$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true });
export const MAX_OSC_SEQUENCE_BYTES = 4096;
const MAX_BEL = MAX_OSC_SEQUENCE_BYTES - 3;

type Block = NonNullable<P.TerminalEventsListResult["live"]>["events"][number];
export type OscEvent =
  | { readonly cwd: string; readonly kind: "osc7"; readonly offset: number }
  | {
      readonly exitCode?: number;
      readonly kind: "osc133";
      readonly marker: "A" | "B" | "C" | "D";
      readonly offset: number;
    };

const parseOsc133 = (raw: string, offset: number): OscEvent | undefined => {
  const m = OSC133.exec(raw);
  if (!m) return undefined;
  if (m[1]) return { kind: "osc133", marker: m[1] as "A" | "B" | "C", offset };
  const code = m[2] === undefined ? undefined : Number(m[2]);
  if (code !== undefined && code > 255) return undefined;
  const exit = code === undefined ? {} : { exitCode: code };
  return { ...exit, kind: "osc133", marker: "D", offset };
};
const parseBody = (b: Uint8Array, offset: number): OscEvent | undefined => {
  const is7 = b[0] === 55 && b[1] === 59;
  if (!is7 && !(b[0] === 49 && b[1] === 51 && b[2] === 51 && b[3] === 59))
    return undefined;
  try {
    const text = utf8.decode(b.subarray(is7 ? 2 : 4));
    if (!is7) return parseOsc133(text, offset);
    const raw = OSC7.exec(text)?.[1];
    const cwd = raw === undefined ? undefined : decodeURIComponent(raw);
    return cwd?.startsWith("/") === true &&
      Buffer.byteLength(cwd, "utf8") <= 512 &&
      !P.hasControlCharacter(cwd)
      ? { cwd, kind: "osc7", offset }
      : undefined;
  } catch {
    return undefined;
  }
};

type State = { readonly buf: Uint8Array; len: number; mode: number };
const isCancel = (b: number) => b === 24 || b === 26;
const escNext = (b: number) => (b === 93 ? 2 : Number(b === 27));
// Modes: 0 ground, 1 esc, 2 osc, 3 osc_esc, 4 discard, 5 discard_esc.
const stepActive = (s: State, b: number, emit: (max: number) => void) => {
  if (s.mode === 2) {
    if (b === 7) emit(MAX_BEL);
    else if (b === 27) s.mode = 3;
    else if (isCancel(b)) s.mode = s.len = 0;
    else if (s.len >= MAX_BEL) s.mode = 4 + (s.len = 0);
    else s.buf[s.len++] = b;
  } else if (b === 92) emit(MAX_BEL - 1);
  else s.mode = escNext(b) + (s.len = 0);
};
const stepScanner = (s: State, b: number, emit: (max: number) => void) => {
  if (s.mode < 2)
    s.mode = s.mode === 0 ? Number(b === 27) : escNext(b) + (s.len = 0);
  else if (s.mode < 4) stepActive(s, b, emit);
  else if (s.mode === 4) {
    if (b === 7 || isCancel(b)) s.mode = 0;
    else if (b === 27) s.mode = 5;
  } else if (b === 92 || isCancel(b)) s.mode = 0;
  else if (b === 93) s.mode = 2 + (s.len = 0);
  else if (b !== 27) s.mode = 4;
};
export const createOscScanner = () => {
  const s: State = { buf: new Uint8Array(MAX_BEL), len: 0, mode: 0 };
  const reset = () => {
    s.mode = s.len = 0;
  };
  return {
    bufferCapacity: s.buf.byteLength,
    feed: (bytes: Uint8Array, onEvent: (event: OscEvent) => void) => {
      bytes.forEach((b, offset) => {
        stepScanner(s, b, (max) => {
          const event =
            s.len <= max
              ? parseBody(s.buf.subarray(0, s.len), offset)
              : undefined;
          reset();
          if (event) onEvent(event);
        });
      });
    },
    reset,
  };
};

type Meta = {
  readonly cursor: bigint;
  readonly generation: number;
  readonly recordedAt: string;
};
type Tracker = { readonly blocks: Block[]; cwd?: string; phase: number };
const closeBlock = (t: Tracker, code: number | undefined, meta: Meta) => {
  const open = t.blocks.at(-1);
  if (!open) return;
  t.blocks[t.blocks.length - 1] = {
    ...open,
    ...(code === undefined ? {} : { exitCode: code }),
    endCursor: meta.cursor.toString(),
    endedAt: meta.recordedAt,
  };
};
const applyEvent = (t: Tracker, event: OscEvent, meta: Meta): void => {
  const cursor = meta.cursor.toString();
  if (event.kind === "osc7") t.cwd = event.cwd;
  else if (event.marker === "A") {
    if (t.phase === 3) t.blocks.pop();
    t.phase = 1;
  } else if (event.marker === "B") t.phase = t.phase === 3 ? 3 : 2;
  else if (event.marker === "C" && t.phase === 2) {
    const id = `blk_${String(meta.generation)}_${cursor}_${String(event.offset)}`;
    t.blocks.push({
      ...(t.cwd ? { cwd: t.cwd } : {}),
      id,
      startCursor: cursor,
      startedAt: meta.recordedAt,
      type: "block",
    });
    if (t.blocks.length > 256) t.blocks.shift();
    t.phase = 3;
  } else if (event.marker === "D" && t.phase === 3) {
    closeBlock(t, event.exitCode, meta);
    t.phase = 0;
  }
};
export const createTerminalLiveTracker = () => {
  const scanner = createOscScanner();
  const t: Tracker = { blocks: [], phase: 0 };
  return {
    feed: (bytes: Uint8Array, meta: Meta) => {
      scanner.feed(bytes, (e) => {
        applyEvent(t, e, meta);
      });
    },
    latestBlock: () => t.blocks.at(-1),
    pruneThrough: (cursor: bigint) => {
      const k = t.blocks.findIndex((b) => BigInt(b.startCursor) > cursor);
      t.blocks.splice(0, k === -1 ? t.blocks.length : k);
      if (t.blocks.length === 0 && t.phase === 3) t.phase = 0;
    },
    reset: (all: boolean) => {
      scanner.reset();
      delete t.cwd;
      if (all) t.blocks.length = 0;
      else if (t.phase === 3) t.blocks.pop();
      t.phase = 0;
    },
    snapshotEvents: (): readonly Block[] => [...t.blocks],
  };
};
export type TerminalLiveTracker = ReturnType<typeof createTerminalLiveTracker>;
