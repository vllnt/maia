import { Buffer } from "node:buffer";

import { describe, expect, test } from "vitest";

import {
  createOscScanner,
  createTerminalLiveTracker,
  MAX_OSC_SEQUENCE_BYTES,
  type OscEvent,
} from "./osc.js";

const ESC = "\u001B";
const BEL = "\u0007";
const ST = `${ESC}\\`;

const scanAll = (chunks: readonly Uint8Array[]): readonly OscEvent[] => {
  const scanner = createOscScanner();
  const out: OscEvent[] = [];
  chunks.forEach((chunk) => {
    scanner.feed(chunk, (event) => {
      out.push(event);
    });
  });
  return out;
};

describe("OSC 7 / 133 streaming byte scanner", () => {
  test("splits OSC 7 and OSC 133 BEL/ST/UTF-8 messages at every single byte boundary", () => {
    const messages = [
      `${ESC}]7;file:///tmp/dir%20one/caf%C3%A9${BEL}`,
      `${ESC}]7;file://host.example.local/tmp/caf\u00E9${ST}`,
      `${ESC}]133;A${BEL}`,
      `${ESC}]133;B${ST}`,
      `${ESC}]133;C${BEL}`,
      `${ESC}]133;D;0${ST}`,
      `${ESC}]133;D;127${BEL}`,
      `${ESC}]133;D${ST}`,
    ];
    messages.forEach((raw) => {
      const bytes = Buffer.from(raw, "utf8");
      const whole = scanAll([bytes]);
      expect(whole.length).toBe(1);
      // Split at every possible single-byte cut point.
      Array.from({ length: bytes.length + 1 }, (_, cut) => cut).forEach(
        (cut) => {
          const split = scanAll([bytes.subarray(0, cut), bytes.subarray(cut)]);
          expect(split.map(({ offset: _, ...rest }) => rest)).toEqual(
            whole.map(({ offset: _, ...rest }) => rest),
          );
        },
      );
      // Feed 1 byte at a time.
      const byteByByte = scanAll(
        Array.from({ length: bytes.length }, (_, index) =>
          bytes.subarray(index, index + 1),
        ),
      );
      expect(byteByByte.map(({ offset: _, ...rest }) => rest)).toEqual(
        whole.map(({ offset: _, ...rest }) => rest),
      );
    });
  });

  test("combines multiple messages in one read with distinct terminator offsets", () => {
    const tracker = createTerminalLiveTracker();
    const payload = Buffer.from(
      `${ESC}]7;file:///tmp/a${BEL}${ESC}]133;A${BEL}${ESC}]133;B${BEL}${ESC}]133;C${BEL}${ESC}]133;D;0${BEL}` +
        `${ESC}]7;file:///tmp/b${ST}${ESC}]133;A${ST}${ESC}]133;B${ST}${ESC}]133;C${ST}${ESC}]133;D;2${ST}`,
      "utf8",
    );
    tracker.feed(payload, {
      cursor: 5n,
      generation: 1,
      recordedAt: "2026-10-02T12:00:00.000Z",
    });
    const events = tracker.snapshotEvents();
    expect(events).toHaveLength(2);
    expect(events[0]?.id).not.toBe(events[1]?.id);
    expect(events[0]?.cwd).toBe("/tmp/a");
    expect(events[0]?.exitCode).toBe(0);
    expect(events[1]?.cwd).toBe("/tmp/b");
    expect(events[1]?.exitCode).toBe(2);
    expect(events[0]?.startCursor).toBe("5");
    expect(events[0]?.endCursor).toBe("5");
  });

  test("discards 64 KiB hostile unterminated OSC in constant space and recovers cleanly", () => {
    const scanner = createOscScanner();
    expect(scanner.bufferCapacity).toBe(MAX_OSC_SEQUENCE_BYTES - 3);
    const events: OscEvent[] = [];
    const onEvent = (event: OscEvent) => {
      events.push(event);
    };

    // Exact 4,096 B sequence with BEL (4,093 B body) vs 4,097 B discarded.
    const prefix = "133;A;";
    const exactBel = Buffer.from(
      `${ESC}]${prefix}${"x".repeat(MAX_OSC_SEQUENCE_BYTES - 3 - prefix.length)}${BEL}`,
    );
    const overBel = Buffer.from(
      `${ESC}]${prefix}${"x".repeat(MAX_OSC_SEQUENCE_BYTES - 2 - prefix.length)}${BEL}`,
    );
    const exactSt = Buffer.from(
      `${ESC}]${prefix}${"x".repeat(MAX_OSC_SEQUENCE_BYTES - 4 - prefix.length)}${ST}`,
    );
    const overSt = Buffer.from(
      `${ESC}]${prefix}${"x".repeat(MAX_OSC_SEQUENCE_BYTES - 3 - prefix.length)}${ST}`,
    );
    scanner.feed(exactBel, onEvent);
    scanner.feed(overBel, onEvent);
    scanner.feed(exactSt, onEvent);
    scanner.feed(overSt, onEvent);
    expect(events).toHaveLength(2);

    // 64 KiB hostile unterminated OSC streamed in chunks, then BEL, then valid marker.
    events.splice(0);
    scanner.feed(Buffer.from(`${ESC}]7;file:///`, "utf8"), onEvent);
    const chunk = Buffer.alloc(4096, 0x61);
    Array.from({ length: 16 }).forEach(() => {
      scanner.feed(chunk, onEvent);
    });
    expect(scanner.bufferCapacity).toBe(MAX_OSC_SEQUENCE_BYTES - 3);
    expect(events).toHaveLength(0);
    scanner.feed(Buffer.from(`${BEL}${ESC}]133;A${BEL}`, "utf8"), onEvent);
    expect(events).toEqual([{ kind: "osc133", marker: "A", offset: 8 }]);

    // Also recover via split ST and CAN/SUB cancellation.
    events.splice(0);
    scanner.feed(Buffer.from(`${ESC}]7;file:///`, "utf8"), onEvent);
    scanner.feed(Buffer.alloc(8192, 0x62), onEvent);
    scanner.feed(Buffer.from(ESC, "utf8"), onEvent);
    scanner.feed(Buffer.from(`\\${ESC}]133;B${ST}`, "utf8"), onEvent);
    expect(events).toEqual([{ kind: "osc133", marker: "B", offset: 9 }]);

    // CAN (0x18) and SUB (0x1a) cancel in-flight OSC.
    events.splice(0);
    scanner.feed(
      Buffer.from(
        `${ESC}]133;A\u0018${BEL}${ESC}]133;B\u001A${ST}${ESC}]133;C${BEL}`,
      ),
      onEvent,
    );
    expect(events).toEqual([{ kind: "osc133", marker: "C", offset: 26 }]);
  });

  test("validates OSC 7 paths strictly: decode once, reject credentials/query/fragment/controls/bidi/malformed UTF-8/over-cap", () => {
    const valid = scanAll([
      Buffer.from(
        `${ESC}]7;file:///tmp/dir%20with%20spaces/caf%C3%A9${BEL}` +
          `${ESC}]7;file://localhost/tmp/a%2520b${BEL}` +
          `${ESC}]7;file://[::1]/${"a".repeat(511)}${ST}`,
      ),
    ]);
    expect(valid.map((e) => (e.kind === "osc7" ? e.cwd : ""))).toEqual([
      "/tmp/dir with spaces/caf\u00E9",
      "/tmp/a%20b",
      `/${"a".repeat(511)}`,
    ]);

    const invalid = [
      "file://user:pass@host/tmp",
      "file://user@host/tmp",
      "file://host/tmp?query=1",
      "file://host/tmp#frag",
      "file://host",
      "http://host/tmp",
      "file:///tmp/%2",
      "file:///tmp/%ZZ",
      "file:///tmp/%FF",
      "file:///tmp/%C3%28",
      "file:///tmp/a%00b",
      "file:///tmp/a%0Ab",
      "file:///tmp/a%1Bb",
      "file:///tmp/a%7Fb",
      "file:///tmp/a%C2%85b",
      "file:///tmp/a%E2%80%AEb",
      `file:///${"a".repeat(512)}`,
    ];
    invalid.forEach((uri) => {
      expect(scanAll([Buffer.from(`${ESC}]7;${uri}${BEL}`)])).toEqual([]);
    });
  });

  test("enforces OSC 133 ordering, requires B before C, drops abandoned open blocks on A, and rejects malformed exits", () => {
    const tracker = createTerminalLiveTracker();
    const feed = (raw: string, cursor: bigint) => {
      tracker.feed(Buffer.from(raw, "utf8"), {
        cursor,
        generation: 1,
        recordedAt: `2026-10-02T12:00:0${cursor.toString()}.000Z`,
      });
    };

    // Ignore out-of-order C without B and D without C.
    feed(`${ESC}]133;C${BEL}${ESC}]133;D;0${BEL}`, 1n);
    expect(tracker.snapshotEvents()).toEqual([]);

    // A clears prior B so A -> B -> A -> C does not open a block.
    feed(
      `${ESC}]133;A${BEL}${ESC}]133;B${BEL}${ESC}]133;A${BEL}${ESC}]133;C${BEL}`,
      2n,
    );
    expect(tracker.snapshotEvents()).toEqual([]);

    // Prompt A drops an abandoned open block.
    feed(
      `${ESC}]7;file:///tmp/one${BEL}${ESC}]133;A${BEL}${ESC}]133;B${BEL}${ESC}]133;C${BEL}`,
      3n,
    );
    expect(tracker.snapshotEvents()).toHaveLength(1);
    feed(`${ESC}]133;A${BEL}`, 4n);
    expect(tracker.snapshotEvents()).toEqual([]);

    // Ignore malformed exits; valid exit closes block; bare D leaves exit unknown.
    feed(`${ESC}]133;B${BEL}${ESC}]133;C${BEL}`, 5n);
    ["D;", "D;abc", "D;-1", "D;256", "D;01", "D;0;extra"].forEach((bad) => {
      feed(`${ESC}]133;${bad}${BEL}`, 5n);
    });
    expect(tracker.latestBlock()?.endedAt).toBeUndefined();
    feed(`${ESC}]133;D;255${BEL}`, 6n);
    expect(tracker.latestBlock()).toMatchObject({
      cwd: "/tmp/one",
      endCursor: "6",
      exitCode: 255,
      startCursor: "5",
    });

    // Bare D -> unknown exit (no exitCode).
    feed(
      `${ESC}]133;A${BEL}${ESC}]133;B${BEL}${ESC}]133;C${BEL}${ESC}]133;D${BEL}`,
      7n,
    );
    const bare = tracker.latestBlock();
    expect(bare?.endedAt).toBeDefined();
    expect(bare?.endCursor).toBe("7");
    expect(bare?.exitCode).toBeUndefined();
  });
});
