import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { describeSecretStoreContract } from "../../testing/secret-store-contract.js";
import { credentialFileName } from "../credentials/index.js";
import { secretAccount } from "../credentials/index.js";
import { gatewayKeyRef, type SecretRef } from "../credentials/index.js";
import {
  ToolFailure,
  type ToolInvocation,
  type ToolProblem,
  type ToolReply,
  type ToolRun,
} from "../credentials/index.js";

import {
  credsError,
  makeSystemdCredsSecretStore,
  parseSystemdMajor,
} from "./creds.js";

const STORE = "store_0123456789abcdef";
const A = gatewayKeyRef("connection_a");
const B = gatewayKeyRef("connection_b");
const SECRET = "sk-unit-secret-0123456789";
const OTHER = "sk-other-connection-000";
const NAME = "--name=maia.secret.v1";
const VERSION_ARGUMENTS = ["--version"];
const ENCRYPT_ARGUMENTS = [
  "--user",
  NAME,
  "--with-key=host",
  "encrypt",
  "-",
  "-",
];
const DECRYPT_ARGUMENTS = ["--user", NAME, "decrypt", "-", "-"];

type Verb = "decrypt" | "encrypt" | "version";

type FakeCreds = {
  readonly invocations: ToolInvocation[];
  /** The next answer for a verb, in place of the scripted tool's own. */
  readonly queue: (verb: Verb, answer: ToolFailure | ToolReply) => void;
  readonly run: ToolRun;
  version: string;
};

const verbOf = (arguments_: readonly string[]): Verb => {
  if (arguments_.includes("encrypt")) return "encrypt";
  return arguments_.includes("decrypt") ? "decrypt" : "version";
};

const SEAL = Buffer.from("SEALED:");

/** `encrypt` seals to base64 text and `decrypt` opens it, as the real tool's text form does. */
const answer = (fake: FakeCreds, verb: Verb, input: Buffer): ToolReply => {
  if (verb === "version")
    return { exitCode: 0, stdout: Buffer.from(fake.version) };
  if (verb === "encrypt")
    return {
      exitCode: 0,
      stdout: Buffer.from(
        `${Buffer.concat([SEAL, input]).toString("base64")}\n`,
      ),
    };
  const opened = Buffer.from(input.toString("latin1").trim(), "base64");
  return opened.subarray(0, SEAL.byteLength).equals(SEAL)
    ? { exitCode: 0, stdout: opened.subarray(SEAL.byteLength) }
    : { exitCode: 1, stdout: Buffer.alloc(0) };
};

const makeFake = (): FakeCreds => {
  const queued: Record<Verb, (ToolFailure | ToolReply)[]> = {
    decrypt: [],
    encrypt: [],
    version: [],
  };
  const fake: FakeCreds = {
    invocations: [],
    queue: (verb, next) => queued[verb].push(next),
    run: (invocation) =>
      Effect.suspend(() => {
        fake.invocations.push(invocation);
        const verb = verbOf(invocation.arguments_);
        const next =
          queued[verb].shift() ?? answer(fake, verb, invocation.input);
        return next instanceof ToolFailure
          ? Effect.fail(next)
          : Effect.succeed(next);
      }),
    version: "systemd 259 (259.9-0ubuntu0.1)\n+PAM +AUDIT\n",
  };
  return fake;
};

const verbs = (fake: FakeCreds): (readonly string[])[] =>
  fake.invocations.map(({ arguments_ }) => arguments_);

let root = "";
const directory = (): string => join(root, "secret-store");
const fileOf = (ref: SecretRef): string =>
  join(directory(), credentialFileName(secretAccount(STORE, ref)));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-creds-store-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

const make = (
  fake: FakeCreds,
  intent: "activate" | "open" = "activate",
  storeId = STORE,
) =>
  makeSystemdCredsSecretStore({
    directory: directory(),
    intent,
    run: fake.run,
    storeId,
  });

const done = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, Layer.Success<typeof platform>>,
): Promise<TValue> => Effect.runPromise(Effect.provide(effect, platform));

const failure = (
  effect: Effect.Effect<
    unknown,
    NodeRuntimeError,
    Layer.Success<typeof platform>
  >,
): Promise<NodeRuntimeError> => done(Effect.flip(effect));

/** An activated store over the fake, with its own invocation count reset. */
const activated = async (fake: FakeCreds) => {
  const store = await done(make(fake));
  fake.invocations.length = 0;
  return store;
};

const stored = async (ref: SecretRef, value: string, fake = makeFake()) => {
  const store = await activated(fake);
  await done(store.put(ref, Redacted.make(value)));
  return { fake, store };
};

describeSecretStoreContract(
  "systemd-creds (scripted tool)",
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-creds-contract-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  ).pipe(
    Effect.flatMap((path) =>
      makeSystemdCredsSecretStore({
        directory: join(path, "secret-store"),
        intent: "activate",
        run: makeFake().run,
        storeId: STORE,
      }),
    ),
    Effect.orDie,
    Effect.provide(platform),
  ),
);

describe("the credentials version", () => {
  it.each([
    ["systemd 259 (259.9-0ubuntu0.1)", 259],
    ["systemd 259 (259.9-0ubuntu0.1)\n+PAM +AUDIT +SELINUX", 259],
    ["systemd 256 (256.1)", 256],
    ["systemd 255 (255.4-1ubuntu8)", 255],
    ["systemd 257", 257],
    ["systemd", undefined],
    ["", undefined],
    ["\nsystemd 259 (259.9)", undefined],
    [" systemd 259 (259.9)", undefined],
    ["Systemd 259 (259.9)", undefined],
    ["systemd 25x (25x)", undefined],
    ["systemd 259x (259)", undefined],
    ["systemd -259 (259)", undefined],
    ["systemd 1234567 (1234567)", undefined],
    ["tool 259", undefined],
  ])("reads %j as %s", (text, major) => {
    expect(parseSystemdMajor(text)).toBe(major);
  });
});

describe("activation", () => {
  it("probes the version, then seals and opens one sample, and keeps no credential", async () => {
    const fake = makeFake();

    await done(make(fake));

    expect(verbs(fake)).toEqual([
      VERSION_ARGUMENTS,
      ENCRYPT_ARGUMENTS,
      DECRYPT_ARGUMENTS,
    ]);
    expect(fake.invocations[0]?.input.byteLength).toBe(0);
    expect(await readdir(directory())).toEqual([]);
  });

  it.each([
    "systemd 255 (255.4-1ubuntu8)",
    "systemd 1234567 (x)",
    "systemd",
    "",
    "something else entirely",
  ])("refuses a tool that reports %j and seals nothing", async (version) => {
    const fake = makeFake();
    fake.version = version;

    const error = await failure(make(fake));

    expect(error.code).toBe("storage_failed");
    expect(error.message).toBe(credsError("unsupported").message);
    expect(error.message).toContain("256");
    expect(error.retryable).toBe(false);
    expect(verbs(fake)).toEqual([VERSION_ARGUMENTS]);
  });

  it.each([
    ["tool_unavailable", false],
    ["host_failed", false],
    ["output_limit", false],
    ["timeout", true],
  ] as const satisfies readonly (readonly [ToolProblem, boolean])[])(
    "reports a tool that fails with %s and stops",
    async (problem, retryable) => {
      const fake = makeFake();
      fake.queue("version", new ToolFailure({ problem }));

      const error = await failure(make(fake));

      expect(error.code).toBe("storage_failed");
      expect(error.retryable).toBe(retryable);
      expect(error.message).toBe(credsError(problem).message);
      expect(verbs(fake)).toEqual([VERSION_ARGUMENTS]);
    },
  );

  it.each([
    [
      "a seal that exits non-zero",
      "encrypt",
      { exitCode: 1, stdout: Buffer.from("LEAKED stdout") },
    ],
    [
      "a seal that prints no credential",
      "encrypt",
      { exitCode: 0, stdout: Buffer.from("Failed to open the host key.\n") },
    ],
    [
      "a seal that prints nothing",
      "encrypt",
      { exitCode: 0, stdout: Buffer.alloc(0) },
    ],
    [
      "a seal that prints an oversized credential",
      "encrypt",
      { exitCode: 0, stdout: Buffer.alloc(4097, "A") },
    ],
    [
      "an open that exits non-zero",
      "decrypt",
      { exitCode: 1, stdout: Buffer.from("LEAKED stdout") },
    ],
    [
      "an open that returns another value",
      "decrypt",
      { exitCode: 0, stdout: Buffer.from("another value") },
    ],
  ] as const)(
    "fails the probe on %s with a fixed message",
    async (_name, verb, reply) => {
      const fake = makeFake();
      fake.queue(verb, reply);

      const error = await failure(make(fake));

      expect(error.message).toBe(credsError("failed").message);
      expect(JSON.stringify(error)).not.toContain("LEAKED");
    },
  );

  it("starts again on the same directory once the tool is repaired", async () => {
    const fake = makeFake();
    fake.queue("encrypt", { exitCode: 1, stdout: Buffer.alloc(0) });
    await failure(make(fake));

    const store = await done(make(fake));
    await done(store.put(A, Redacted.make(SECRET)));

    expect(Redacted.value(await done(store.get(A)))).toBe(SECRET);
  });

  it("refuses an identity or a directory it cannot use before it runs any tool", async () => {
    const fake = makeFake();

    const identity = await failure(make(fake, "activate", "bad identity!"));
    const relative = await failure(
      makeSystemdCredsSecretStore({
        directory: "secret-store",
        intent: "activate",
        run: fake.run,
        storeId: STORE,
      }),
    );

    expect(identity.code).toBe("configuration_invalid");
    expect(relative.code).toBe("configuration_invalid");
    expect(fake.invocations).toEqual([]);
  });

  it.each([
    ["513 ASCII bytes", `/${"d".repeat(512)}`],
    ["257 characters and 513 bytes", `/${"é".repeat(256)}`],
    ["a quote", '/var/lib/"maia"'],
    ["a backslash", "/var/lib/ma\\ia"],
    ["a control character", "/var/lib/ma\nia"],
  ])(
    "refuses a directory of %s before it activates or runs any tool",
    async (_name, path) => {
      const fake = makeFake();

      const error = await failure(
        makeSystemdCredsSecretStore({
          directory: path,
          intent: "activate",
          run: fake.run,
          storeId: STORE,
        }),
      );

      expect(error.code).toBe("configuration_invalid");
      expect(fake.invocations).toEqual([]);
    },
  );
});

describe("repair messages", () => {
  it("state the tool policy the host is held to and never send a managed profile to local mode", () => {
    const tool = credsError("tool_unavailable").message;

    expect(tool).toContain("owned by root or by the user running the Node");
    expect(tool).toContain("no other user or shared group can write");
    expect(tool).toContain("with one link when that user owns it");
    expect(tool).not.toContain("an executable with one link");
    expect(tool).not.toContain("local mode");
    expect(credsError("unsupported").message).not.toContain("local mode");
  });
});

describe("opening a profile that is already active", () => {
  it("runs no tool, so a stopped credentials service cannot stop the start", async () => {
    await stored(A, SECRET);
    const broken = makeFake();
    (["version", "encrypt", "decrypt"] as const).forEach((verb) => {
      broken.queue(verb, new ToolFailure({ problem: "tool_unavailable" }));
    });

    const store = await done(make(broken, "open"));

    expect(broken.invocations).toEqual([]);
    const error = await failure(store.get(A));
    expect(error.message).toBe(credsError("tool_unavailable").message);
    expect(await failure(store.put(B, Redacted.make(OTHER)))).toMatchObject({
      message: credsError("tool_unavailable").message,
      retryable: false,
    });
  });

  it("reads what the active profile stored", async () => {
    await stored(A, SECRET);

    const store = await done(make(makeFake(), "open"));

    expect(Redacted.value(await done(store.get(A)))).toBe(SECRET);
  });

  it("fails closed on a directory that vanished and does not make an empty one", async () => {
    const error = await failure(make(makeFake(), "open"));

    expect(error.message).toBe(credsError("missing").message);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("secrets", () => {
  it("seals with one fixed command per put and opens with one per get", async () => {
    const { fake, store } = await stored(A, SECRET);
    expect(verbs(fake)).toEqual([ENCRYPT_ARGUMENTS]);

    await done(store.get(A));

    expect(verbs(fake)).toEqual([ENCRYPT_ARGUMENTS, DECRYPT_ARGUMENTS]);
  });

  it("stores the sealed text alone, owner-private, and no plaintext", async () => {
    await stored(A, SECRET);

    const bytes = await readFile(fileOf(A));
    expect(bytes.toString("latin1")).toMatch(/^[\n+/=A-Za-z\d]+$/u);
    expect(bytes.toString("utf8")).not.toContain(SECRET);
    const { mode } = await stat(fileOf(A));
    expect(mode & 0o777).toBe(0o600);
  });

  it("names the file by a digest, so the id and name never reach the disk", async () => {
    await stored(A, SECRET);

    const [entry] = await readdir(directory());
    expect(entry).toMatch(/^[\da-f]{64}\.cred$/u);
  });

  it("keeps the first secret when a name is written twice and checks the file it keeps", async () => {
    const { fake, store } = await stored(A, SECRET);
    const before = await readFile(fileOf(A));
    fake.invocations.length = 0;

    const custody = await done(
      store.put(A, Redacted.make("sk-replacement-9999999999")),
    );

    expect(custody).toBe("kept");
    expect(await readFile(fileOf(A))).toEqual(before);
    expect(verbs(fake)).toEqual([ENCRYPT_ARGUMENTS, DECRYPT_ARGUMENTS]);
    expect(Redacted.value(await done(store.get(A)))).toBe(SECRET);
  });

  it("keeps exactly one of two writers racing for a name", async () => {
    const fake = makeFake();
    const store = await activated(fake);

    const outcomes = await done(
      Effect.all(
        [
          store.put(A, Redacted.make(SECRET)),
          store.put(A, Redacted.make(OTHER)),
        ],
        { concurrency: "unbounded" },
      ),
    );

    expect([...outcomes].toSorted()).toEqual(["kept", "stored"]);
    expect(await readdir(directory())).toHaveLength(1);
    expect([SECRET, OTHER]).toContain(Redacted.value(await done(store.get(A))));
  });

  it("refuses a file that holds another secret's credential, on read and on a repeated write, and keeps it", async () => {
    const { store } = await stored(B, OTHER);
    const foreign = await readFile(fileOf(B));
    await writeFile(fileOf(A), foreign, { mode: 0o600 });

    const read = await failure(store.get(A));
    const write = await failure(store.put(A, Redacted.make(SECRET)));

    expect(read.message).toBe(credsError("corrupt").message);
    expect(write.message).toBe(credsError("corrupt").message);
    expect(read.retryable).toBe(false);
    expect(await readFile(fileOf(A))).toEqual(foreign);
    expect(JSON.stringify([read, write])).not.toContain(OTHER);
  });

  it.each([
    ["binary garbage", Buffer.from([0, 1, 2, 255, 254])],
    ["text that does not open", Buffer.from("bm90IGEgY3JlZGVudGlhbA==\n")],
    ["an empty file", Buffer.alloc(0)],
  ])(
    "fails closed on %s in a secret's place and keeps it",
    async (_name, content) => {
      const { store } = await stored(B, OTHER);
      await writeFile(fileOf(A), content, { mode: 0o600 });

      const read = await failure(store.get(A));
      const write = await failure(store.put(A, Redacted.make(SECRET)));

      expect(read.code).toBe("storage_failed");
      expect(write.code).toBe("storage_failed");
      expect(await readFile(fileOf(A))).toEqual(content);
    },
  );

  it("fails closed on a secret that was never stored, with the recovery message", async () => {
    const { store } = await stored(B, OTHER);

    const error = await failure(store.get(A));

    expect(error.message).toBe(credsError("missing").message);
    expect(error.retryable).toBe(false);
  });

  it("fails closed on a credential file other users can read", async () => {
    const { store } = await stored(A, SECRET);
    await chmod(fileOf(A), 0o644);

    const error = await failure(store.get(A));

    expect(error.message).toBe(credsError("unsafe").message);
  });

  it.each([
    [
      "a seal that exits non-zero",
      { exitCode: 1, stdout: Buffer.from("LEAKED") },
    ],
    [
      "a seal that prints text that is no credential",
      { exitCode: 0, stdout: Buffer.from("LEAKED text\n") },
    ],
    ["a lost reply", new ToolFailure({ problem: "timeout" })],
    ["a host failure", new ToolFailure({ problem: "host_failed" })],
  ] as const)(
    "stores nothing when it meets %s, and a retry stores",
    async (_name, reply) => {
      const fake = makeFake();
      const store = await activated(fake);
      fake.queue("encrypt", reply);

      const error = await failure(store.put(A, Redacted.make(SECRET)));
      const retry = await done(store.put(A, Redacted.make(SECRET)));

      expect(error.code).toBe("storage_failed");
      expect(JSON.stringify(error)).not.toContain("LEAKED");
      expect(JSON.stringify(error)).not.toContain(SECRET);
      expect(retry).toBe("stored");
      expect(await readdir(directory())).toHaveLength(1);
    },
  );

  it("marks only a timeout as worth a retry", async () => {
    const fake = makeFake();
    const store = await activated(fake);
    fake.queue("encrypt", new ToolFailure({ problem: "timeout" }));
    fake.queue("encrypt", new ToolFailure({ problem: "host_failed" }));

    const slow = await failure(store.put(A, Redacted.make(SECRET)));
    const broken = await failure(store.put(A, Redacted.make(SECRET)));

    expect([slow.retryable, broken.retryable]).toEqual([true, false]);
  });

  it("never lets tool output reach the error of a failed open", async () => {
    const { fake, store } = await stored(A, SECRET);
    fake.queue("decrypt", { exitCode: 1, stdout: Buffer.from(SECRET) });

    const error = await failure(store.get(A));

    expect(error.message).toBe(credsError("failed").message);
    expect(JSON.stringify(error)).not.toContain(SECRET);
  });

  it("refuses a name past the limit before it runs any tool", async () => {
    const fake = makeFake();
    const store = await activated(fake);
    const long: SecretRef = {
      id: "x".repeat(129),
      name: "key",
      scope: "connection",
    };

    const read = await failure(store.get(long));
    const write = await failure(store.put(long, Redacted.make(SECRET)));

    expect(read.code).toBe("configuration_invalid");
    expect(write.code).toBe("configuration_invalid");
    expect(fake.invocations).toEqual([]);
  });

  it("accepts values up to 2048 bytes, the bound its credentials are sized for", async () => {
    const store = await activated(makeFake());

    expect(store.maximumBytes).toBe(2048);
  });
});
