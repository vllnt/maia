import { describe, expect, it } from "vitest";

import {
  installedRuntimeDirectory,
  sandboxSocketBytes,
  sessionTemporaryDirectory,
  sessionTemporaryRoot,
  UNIX_SOCKET_PATH_BYTES,
} from "./index.js";

const hash = "0123456789abcdef";
const sessionId = `session_${"a".repeat(32)}`;

/** A runtime directory whose Claude socket path has the given length in bytes. */
const runtimeDirectoryOfSocketBytes = (bytes: number, filler = "x"): string => {
  const base = `/${filler}/maia/${hash}`;
  const excess =
    bytes - sandboxSocketBytes({ runtimeDirectory: base, sessionId });
  return `/${filler.repeat(1 + excess)}/maia/${hash}`;
};

const bytes = (rootLength: number): number =>
  sandboxSocketBytes({
    runtimeDirectory: installedRuntimeDirectory("/".padEnd(rootLength, "r")),
    sessionId,
  });

describe("sessionTemporaryDirectory", () => {
  it("sits beside the runtime directory, never inside it", () => {
    const runtimeDirectory = `/run/user/1000/maia/${hash}`;
    const folder = sessionTemporaryDirectory({ runtimeDirectory, sessionId });
    expect(folder).toMatch(
      new RegExp(`^/run/user/1000/maia/ct/${hash}/[\\da-f]{12}$`, "u"),
    );
    expect(folder.startsWith(`${runtimeDirectory}/`)).toBe(false);
  });

  it("is stable for a Session and distinct per Session and per profile", () => {
    const input = { runtimeDirectory: `/r/maia/${hash}`, sessionId };
    expect(sessionTemporaryDirectory(input)).toBe(
      sessionTemporaryDirectory(input),
    );
    expect(
      sessionTemporaryDirectory({ ...input, sessionId: "session_other" }),
    ).not.toBe(sessionTemporaryDirectory(input));
    expect(
      sessionTemporaryDirectory({
        ...input,
        runtimeDirectory: "/r/maia/fedcba9876543210",
      }),
    ).not.toBe(sessionTemporaryDirectory(input));
  });
});

describe("sessionTemporaryRoot", () => {
  it("holds the folders of every Session and every profile of a runtime root", () => {
    const root = sessionTemporaryRoot(`/r/maia/${hash}`);
    expect(root).toBe("/r/maia/ct");
    [`/r/maia/${hash}`, "/r/maia/fedcba9876543210"].forEach(
      (runtimeDirectory) => {
        expect(
          sessionTemporaryDirectory({ runtimeDirectory, sessionId }).startsWith(
            `${root}/`,
          ),
        ).toBe(true);
      },
    );
  });
});

describe("sandboxSocketBytes", () => {
  it("measures the full socket path", () => {
    const runtimeDirectory = `/r/maia/${hash}`;
    const folder = sessionTemporaryDirectory({ runtimeDirectory, sessionId });
    expect(sandboxSocketBytes({ runtimeDirectory, sessionId })).toBe(
      Buffer.byteLength(folder) + "/claude-socks-0000000000000000.sock".length,
    );
  });

  it("accepts exactly 107 bytes and counts 108 as too long", () => {
    const fits = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES);
    const over = runtimeDirectoryOfSocketBytes(UNIX_SOCKET_PATH_BYTES + 1);
    expect(sandboxSocketBytes({ runtimeDirectory: fits, sessionId })).toBe(107);
    expect(sandboxSocketBytes({ runtimeDirectory: over, sessionId })).toBe(108);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const ascii = `/ab/maia/${hash}`;
    const wide = `/éé/maia/${hash}`;
    expect(
      sandboxSocketBytes({ runtimeDirectory: wide, sessionId }) -
        sandboxSocketBytes({ runtimeDirectory: ascii, sessionId }),
    ).toBe(2);
  });

  it("follows the runtime root alone, whatever the state folder is", () => {
    const short = sandboxSocketBytes({
      runtimeDirectory: `/run/user/1000/maia/${hash}`,
      sessionId,
    });
    expect(short).toBe(
      Buffer.byteLength(`/run/user/1000/maia/ct/${hash}/`) + 12 + 35,
    );
  });
});

describe("installedRuntimeDirectory", () => {
  it("gives the default remote root 92 bytes of socket path, with room to spare", () => {
    const runtimeDirectory = installedRuntimeDirectory("/home/example/.maia");
    expect(sandboxSocketBytes({ runtimeDirectory, sessionId })).toBe(
      "/home/example/.maia".length + 77,
    );
  });

  it("allows a root of 30 bytes and refuses one of 31", () => {
    expect(bytes(30)).toBeLessThanOrEqual(UNIX_SOCKET_PATH_BYTES);
    expect(bytes(31)).toBeGreaterThan(UNIX_SOCKET_PATH_BYTES);
  });
});
