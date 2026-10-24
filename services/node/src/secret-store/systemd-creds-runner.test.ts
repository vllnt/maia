import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type ProcessResourceLaunchRequest,
  validateProcessLaunch,
} from "../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../runtime/process/resource/index.js";

import type { SystemdCredsMarker } from "./marker.js";
import { gatewayKeyRef } from "./service.js";
import { systemdCredsStoreFor } from "./systemd-creds-runner.js";

const SECRET = "sk-runner-secret-0123456789";
const A = gatewayKeyRef("connection_a");

/** A stand-in for `systemd-creds`: it answers `--version`, seals to base64 and opens it again. */
const FAKE_CREDS = `
const verb = process.argv.find((argument) =>
  ["--version", "encrypt", "decrypt"].includes(argument),
);
const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const input = Buffer.concat(chunks);
  if (verb === "--version") process.stdout.write("systemd 259 (259.9-0ubuntu0.1)\\n");
  else if (verb === "encrypt")
    process.stdout.write(Buffer.concat([Buffer.from("SEALED:"), input]).toString("base64") + "\\n");
  else
    process.stdout.write(Buffer.from(input.toString().trim(), "base64").subarray(7));
});
`;

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-creds-runner-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

describe("the systemd-creds runner", () => {
  it("launches only commands the admission policy allows, and a restart launches none", async () => {
    const requests: ProcessResourceLaunchRequest[] = [];
    const { manager } = makeTestProcessResourceManager({
      admitRequest: (request) =>
        Effect.sync(() => {
          requests.push(request);
          return {
            ...request,
            arguments_: ["--eval", FAKE_CREDS, "--", ...request.arguments_],
            environment: {},
            executable: process.execPath,
          };
        }),
    });
    const marker: SystemdCredsMarker = {
      backend: "systemd-creds",
      directory: join(root, "secret-store"),
      storeId: "store_0123456789abcdef",
      version: 1,
    };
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
});
