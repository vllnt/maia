import { randomBytes } from "node:crypto";
import {
  chmod,
  mkdtemp,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readLocalCredential } from "../runtime/index.js";

import { makeOwnerAuthority, type OwnerAuthority } from "./authority.js";

const EPOCH = "instance_authority_test";
const PROFILE = "default";
const posixOnly = process.platform === "win32" ? it.skip : it;

type Fixture = {
  readonly authority: OwnerAuthority;
  readonly credentialPath: string;
  readonly descriptorPath: string;
  readonly root: string;
  readonly token: string;
};

const roots: string[] = [];
let fixture: Fixture;

const descriptorFor = (credentialPath: string, overrides = {}) => ({
  credentialPath,
  descriptorVersion: NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  endpoint: {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin: "http://127.0.0.1:43123",
    transport: "http-websocket",
  },
  instanceId: EPOCH,
  kind: "maia.node-api.connection",
  lifecycle: "ready",
  lifecycleOwner: "desktop",
  pid: process.pid,
  profile: PROFILE,
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  startedAt: "2026-10-23T09:00:00.000Z",
  ...overrides,
});

const writeDescriptor = (path: string, descriptor: unknown) =>
  writeFile(path, `${JSON.stringify(descriptor)}\n`, { mode: 0o600 });

const makeFixture = async (): Promise<Fixture> => {
  const root = await mkdtemp(join(tmpdir(), "maia-authority-"));
  roots.push(root);
  await chmod(root, 0o700);
  const token = randomBytes(32).toString("base64url");
  const credentialPath = join(root, "auth.token");
  const descriptorPath = join(root, "connection.json");
  await writeFile(credentialPath, `${token}\n`, { mode: 0o600 });
  await writeDescriptor(descriptorPath, descriptorFor(credentialPath));
  const authority = makeOwnerAuthority({
    credentialPath,
    descriptorPath,
    epoch: EPOCH,
    profile: PROFILE,
    readCredential: readLocalCredential(credentialPath),
    runtimeDirectory: root,
    token,
  });
  return { authority, credentialPath, descriptorPath, root, token };
};

const unavailableCode = (effect: Effect.Effect<unknown, { code: string }>) =>
  Effect.runPromise(
    Effect.match(effect, {
      onFailure: (error) => error.code,
      onSuccess: () => "succeeded",
    }),
  );

beforeEach(async () => {
  fixture = await makeFixture();
});

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("owner authority", () => {
  it("captures stable evidence for the owning profile and verifies it", async () => {
    const first = await Effect.runPromise(fixture.authority.capture);
    const second = await Effect.runPromise(fixture.authority.capture);

    expect(second).toBe(first);
    await expect(
      Effect.runPromise(fixture.authority.verify(first)),
    ).resolves.toBeUndefined();
  });

  it("refuses evidence that no longer matches", async () => {
    const evidence = await Effect.runPromise(fixture.authority.capture);
    await writeDescriptor(
      fixture.descriptorPath,
      descriptorFor(fixture.credentialPath),
    );
    await utimes(
      fixture.descriptorPath,
      new Date(),
      new Date(Date.now() + 5000),
    );

    expect(await unavailableCode(fixture.authority.verify(evidence))).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  it("refuses evidence from another capture", async () => {
    expect(
      await unavailableCode(fixture.authority.verify("forged-evidence")),
    ).toBe("bootstrap_authority_unavailable");
  });

  it.each([
    ["another Node instance", { instanceId: "instance_other" }],
    ["another process", { pid: process.pid + 1 }],
    ["another profile", { profile: "other" }],
    ["another credential path", { credentialPath: "/tmp/other.token" }],
  ])("refuses a descriptor naming %s", async (_label, overrides) => {
    await writeDescriptor(
      fixture.descriptorPath,
      descriptorFor(fixture.credentialPath, overrides),
    );

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  it("refuses a descriptor that is not valid", async () => {
    await writeFile(fixture.descriptorPath, "{not json", { mode: 0o600 });

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  it("refuses an oversized descriptor", async () => {
    await writeFile(fixture.descriptorPath, "x".repeat(64 * 1024), {
      mode: 0o600,
    });

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  it("refuses a credential that holds another secret", async () => {
    await writeFile(
      fixture.credentialPath,
      `${randomBytes(32).toString("base64url")}\n`,
      { mode: 0o600 },
    );

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  it("refuses a missing credential or descriptor", async () => {
    await unlink(fixture.credentialPath);
    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );

    const other = await makeFixture();
    await unlink(other.descriptorPath);
    expect(await unavailableCode(other.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  posixOnly("refuses a group-readable credential", async () => {
    await chmod(fixture.credentialPath, 0o640);

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  posixOnly("refuses a group-readable descriptor", async () => {
    await chmod(fixture.descriptorPath, 0o644);

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });

  posixOnly("refuses a shared runtime directory", async () => {
    await chmod(fixture.root, 0o755);

    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
    const { mode } = await stat(fixture.root);
    expect(mode & 0o077).not.toBe(0);
  });

  posixOnly("refuses a symlinked credential or descriptor", async () => {
    const real = join(fixture.root, "real.token");
    await writeFile(real, `${fixture.token}\n`, { mode: 0o600 });
    await unlink(fixture.credentialPath);
    await symlink(real, fixture.credentialPath);
    expect(await unavailableCode(fixture.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );

    const other = await makeFixture();
    const realDescriptor = join(other.root, "real.json");
    await writeDescriptor(realDescriptor, descriptorFor(other.credentialPath));
    await unlink(other.descriptorPath);
    await symlink(realDescriptor, other.descriptorPath);
    expect(await unavailableCode(other.authority.capture)).toBe(
      "bootstrap_authority_unavailable",
    );
  });
});
