import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  type ProcessResourceLaunchRequest,
  type ProcessResourceManagerService,
  validateProcessLaunch,
} from "../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { SystemdCredsMarker } from "../credentials/index.js";
import { gatewayKeyRef } from "../credentials/index.js";

import { credsError } from "./creds.js";
import { systemdCredsStoreFor } from "./creds-runner.js";

const SECRET = "sk-runner-secret-0123456789";
const A = gatewayKeyRef("connection_a");

/**
 * A stand-in for `systemd-creds`: like the tool, it answers `--version` at
 * once without reading stdin, seals to base64 and opens it again.
 */
const FAKE_CREDS = `
const verb = process.argv.find((argument) =>
  ["--version", "encrypt", "decrypt"].includes(argument),
);
if (verb === "--version") process.stdout.write("systemd 259 (259.9-0ubuntu0.1)\\n");
else {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => {
    const input = Buffer.concat(chunks);
    if (verb === "encrypt")
      process.stdout.write(Buffer.concat([Buffer.from("SEALED:"), input]).toString("base64") + "\\n");
    else
      process.stdout.write(Buffer.from(input.toString().trim(), "base64").subarray(7));
  });
}
`;

/** Runs the stand-in in place of the admitted tool, recording each request. */
const fakeTool =
  (requests: ProcessResourceLaunchRequest[]) =>
  (request: ProcessResourceLaunchRequest) =>
    Effect.sync(() => {
      requests.push(request);
      return {
        ...request,
        arguments_: ["--eval", FAKE_CREDS, "--", ...request.arguments_],
        environment: {},
        executable: process.execPath,
      };
    });

/**
 * The native host when `--version` exits before the runner closes its stdin:
 * the helper reports the exit and leaves, so the close then fails to write.
 */
const versionClosesAfterExit = (
  manager: ProcessResourceManagerService,
): ProcessResourceManagerService => ({
  ...manager,
  spawn: (request) =>
    manager.spawn(request).pipe(
      Effect.map((process_) =>
        process_.control === "process" &&
        process_.standardInput !== undefined &&
        request.arguments_.includes("--version")
          ? {
              ...process_,
              standardInput: {
                ...process_.standardInput,
                close: process_.exit.pipe(
                  Effect.andThen(
                    Effect.fail(
                      makeNodeRuntimeError(
                        "transport_failed",
                        "The process-host write failed.",
                      ),
                    ),
                  ),
                ),
              },
            }
          : process_,
      ),
    ),
});

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-creds-runner-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const markerIn = (directory: string): SystemdCredsMarker => ({
  backend: "systemd-creds",
  directory: join(directory, "secret-store"),
  storeId: "store_0123456789abcdef",
  version: 1,
});

describe("the systemd-creds runner", () => {
  it("launches only commands the admission policy allows, and a restart launches none", async () => {
    const requests: ProcessResourceLaunchRequest[] = [];
    const { manager } = makeTestProcessResourceManager({
      admitRequest: fakeTool(requests),
    });
    const marker = markerIn(root);
    const open = systemdCredsStoreFor(manager);

    const value = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* open(marker, "activate");
        yield* store.put(A, Redacted.make(SECRET));
        const before = requests.length;
        const restarted = yield* open(marker, "open");
        return {
          launchedByRestart: requests.length - before,
          value: Redacted.value(yield* restarted.get(A)),
        };
      }).pipe(Effect.provide(platform)),
    );

    expect(value).toEqual({ launchedByRestart: 0, value: SECRET });
    expect(requests.map(({ arguments_ }) => arguments_)).toEqual([
      ["--version"],
      [
        "--user",
        "--name=maia.secret.v1",
        "--with-key=host",
        "encrypt",
        "-",
        "-",
      ],
      ["--user", "--name=maia.secret.v1", "decrypt", "-", "-"],
      [
        "--user",
        "--name=maia.secret.v1",
        "--with-key=host",
        "encrypt",
        "-",
        "-",
      ],
      ["--user", "--name=maia.secret.v1", "decrypt", "-", "-"],
    ]);
    expect(requests.map(validateProcessLaunch).filter(Boolean)).toEqual([]);
    expect(new Set(requests.map(({ executable }) => executable))).toEqual(
      new Set(["/usr/bin/systemd-creds"]),
    );
  });

  it("activates when --version exits before the runner closes its stdin", async () => {
    const { manager } = makeTestProcessResourceManager({
      admitRequest: fakeTool([]),
    });
    const open = systemdCredsStoreFor(versionClosesAfterExit(manager));

    const stored = await Effect.runPromise(
      open(markerIn(root), "activate").pipe(
        Effect.flatMap((store) => store.put(A, Redacted.make(SECRET))),
        Effect.provide(platform),
      ),
    );

    expect(stored).toBe("stored");
  });

  it("still fails closed when the close fails and the host cannot prove the cleanup", async () => {
    const { manager } = makeTestProcessResourceManager({
      admitRequest: fakeTool([]),
    });
    const unproven = versionClosesAfterExit({
      ...manager,
      spawn: (request) =>
        manager.spawn(request).pipe(
          Effect.map((process_) =>
            process_.control === "process"
              ? {
                  ...process_,
                  terminate: process_.terminate.pipe(
                    Effect.as({
                      reason: "cleanup_unknown",
                      state: "unknown",
                    } as const),
                  ),
                }
              : process_,
          ),
        ),
    });

    const failure = await Effect.runPromise(
      Effect.flip(
        systemdCredsStoreFor(unproven)(markerIn(root), "activate").pipe(
          Effect.provide(platform),
        ),
      ),
    );

    expect(failure.message).toBe(credsError("host_failed").message);
  });
});
