import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  type NativeProcessHostArtifactExpectation,
  openNativeProcessHostArtifact,
} from "./artifact/index.js";
import {
  encodeProcessHostMessage,
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  PROCESS_HOST_PROTOCOL_VERSION,
  ProcessHostFrameParser,
  processHostMessageType,
} from "./protocol/index.js";

const roots: string[] = [];

const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 90);

const maximumFrameBytes =
  PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES;

const temporaryRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-native-host-"));
  roots.push(root);
  return root;
};

const artifactFixture = async (): Promise<{
  readonly expectation: NativeProcessHostArtifactExpectation;
  readonly path: string;
  readonly root: string;
}> => {
  const root = await temporaryRoot();
  const path = join(root, "maia-process-host-darwin-arm64");
  const content = Buffer.from("qualified native host fixture\n", "utf8");
  await writeFile(path, content, { mode: 0o700 });
  await chmod(path, 0o700);
  return {
    expectation: {
      basename: "maia-process-host-darwin-arm64",
      nodeExecutablePath: join(root, "maia-node"),
      protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
      sha256: createHash("sha256").update(content).digest("hex"),
      targetTriple: "darwin-arm64",
    },
    path,
    root,
  };
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("native process-host hostile stream parser", () => {
  it("reassembles split frames and drains many coalesced frames without recursion", () => {
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    const frame = encodeProcessHostMessage(nonce, {
      type: processHostMessageType.start,
    });
    expect(parser.push(frame.subarray(0, 7))).toEqual([]);
    expect(parser.push(frame.subarray(7))).toEqual([frame]);
    const coalesced = Buffer.concat(Array.from({ length: 4000 }, () => frame));
    expect(parser.push(coalesced)).toHaveLength(4000);
    expect(() => {
      parser.finish();
    }).not.toThrow();
  });

  it("copies public fragments but transfers an explicitly transport-owned frame", () => {
    const frame = encodeProcessHostMessage(nonce, {
      type: processHostMessageType.start,
    });
    const fragmented = new ProcessHostFrameParser(maximumFrameBytes);
    const first = Buffer.from(frame.subarray(0, 7));
    fragmented.push(first);
    first.fill(0);
    expect(fragmented.push(frame.subarray(7))).toEqual([frame]);

    const owned = new ProcessHostFrameParser(maximumFrameBytes);
    expect(owned.pushOwned(frame)[0]).toBe(frame);

    const serialized = new ProcessHostFrameParser(maximumFrameBytes);
    const accepted: Buffer[] = [];
    serialized.pushOwnedSerialized(frame, (acceptedFrame) => {
      accepted.push(acceptedFrame);
    });
    expect(accepted).toEqual([frame]);
    expect(accepted[0]).toBe(frame);
  });

  it("rejects oversized declarations and truncated EOF", () => {
    const oversized = Buffer.alloc(PROCESS_HOST_FRAME_HEADER_BYTES);
    oversized.writeUInt32BE(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1, 12);
    const parser = new ProcessHostFrameParser(maximumFrameBytes);
    expect(() => parser.push(oversized)).toThrow(
      expect.objectContaining({ reason: "frame_limit" }),
    );
    const truncated = new ProcessHostFrameParser(maximumFrameBytes);
    truncated.push(Buffer.alloc(12));
    expect(() => {
      truncated.finish();
    }).toThrow(expect.objectContaining({ reason: "frame_invalid" }));
  });
});

describe("native process-host artifact qualification", () => {
  it("holds a digest-checked no-follow descriptor for the exact sibling", async () => {
    const fixture = await artifactFixture();
    const lease = await Effect.runPromise(
      Effect.scoped(openNativeProcessHostArtifact(fixture.expectation)),
    );
    expect(lease).toMatchObject({
      path: fixture.path,
      targetTriple: "darwin-arm64",
    });
    expect(lease.descriptor).toBeGreaterThan(0);
  });

  it("fails closed for digest drift and symlink substitution", async () => {
    const fixture = await artifactFixture();
    const wrongDigest = {
      ...fixture.expectation,
      sha256: "00".repeat(32),
    };
    await expect(
      Effect.runPromise(
        Effect.scoped(openNativeProcessHostArtifact(wrongDigest)),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
    const link = join(fixture.root, "linked-host");
    await symlink(fixture.path, link);
    await expect(
      Effect.runPromise(
        Effect.scoped(
          openNativeProcessHostArtifact({
            ...fixture.expectation,
            basename: "linked-host",
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: "path_invalid" });
  });
});
