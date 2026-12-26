import { describe, expect, it } from "vitest";

import {
  ownerAllowed,
  runtimeRefusal,
  shellQuoted,
  writablePackagesRefusal,
} from "./path-refusals.js";

const ownUid = BigInt(process.getuid?.() ?? 0);
const safe = { linkCount: 1n, mode: 0o755, userId: ownUid };

describe("the path refusals", () => {
  it("names one chmod for every writable package folder", () => {
    expect(writablePackagesRefusal(["/a", "/b", "/a"]).message).toContain(
      "chmod -R go-w '/a' '/b'.",
    );
  });

  it("allows the running user and root as owners", () => {
    expect(ownerAllowed(safe)).toBe(true);
    expect(ownerAllowed({ ...safe, userId: 0n })).toBe(true);
  });

  it("refuses a runtime another user owns", () => {
    const foreign = { ...safe, userId: ownUid + 1n };
    expect(ownerAllowed(foreign)).toBe(false);
    expect(runtimeRefusal("/opt/node/bin/node", foreign, false)).toMatchObject({
      code: "path_invalid",
      message: expect.stringContaining("belongs to another user"),
    });
  });

  it("quotes a path for a POSIX shell", () => {
    expect(shellQuoted("/opt/it's/node")).toBe("'/opt/it'\\''s/node'");
  });

  it("names the fix for a writable runtime and a runtime with two links", () => {
    expect(runtimeRefusal("/opt/node/bin/node", safe, true)?.message).toBe(
      "The Node.js runtime /opt/node/bin/node is writable by group or others. Remove that access, then start the Node again: chmod go-w '/opt/node/bin/node'. Or use a Node.js installation that only you or root can write.",
    );
    expect(
      runtimeRefusal("/opt/node/bin/node", { ...safe, linkCount: 2n }, false)
        ?.message,
    ).toContain("has more than one hard link");
  });

  it("answers nothing for a runtime it would not refuse", () => {
    expect(runtimeRefusal("/opt/node/bin/node", safe, false)).toBeUndefined();
  });
});
