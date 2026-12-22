import { Deferred, Effect, Fiber, Redacted } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { describeSecretStoreContract } from "../../testing/secret-store-contract.js";
import { secretAccount } from "../credentials/index.js";
import { gatewayKeyRef, type SecretRef } from "../credentials/index.js";

import {
  keychainError,
  KeychainFailure,
  type KeychainProblem,
  type KeychainReply,
  type KeychainRun,
  makeKeychainSecretStore,
} from "./keychain.js";

const PATH = "/tmp/maia keychains/test.keychain-db";
const STORE = "store_0123456789abcdef";
const A = gatewayKeyRef("connection_a");
const B = gatewayKeyRef("connection_b");
const SECRET = "sk-unit-secret-0123456789";
const OTHER = "sk-other-connection-000";

type Fault = {
  readonly afterApply?: KeychainProblem;
  readonly beforeApply?: KeychainProblem;
};

type FakeKeychain = {
  readonly commands: string[];
  /** Items the tool stored in another keychain because the named one no longer exists. */
  readonly elsewhere: Map<string, string>;
  readonly items: Map<string, string>;
  locked: boolean;
  missing: boolean;
  readonly queue: (fault?: Fault) => void;
  readonly run: KeychainRun;
};

const tokens = (command: string): readonly string[] =>
  [...command.trim().matchAll(/"([^"]*)"|(\S+)/gu)].map(
    (match) => match[1] ?? match[2] ?? "",
  );

const optionValue = (words: readonly string[], flag: string): string =>
  words[words.indexOf(flag) + 1] ?? "";

const apply = (fake: FakeKeychain, command: string): KeychainReply => {
  const words = tokens(command);
  const key = `${optionValue(words, "-s")}\0${optionValue(words, "-a")}`;
  if (fake.locked) return { exitCode: 36, stdout: "" };
  if (words[0] === "show-keychain-info")
    return { exitCode: fake.missing ? 50 : 0, stdout: "" };
  if (words[0] === "add-generic-password") {
    const target = fake.missing ? fake.elsewhere : fake.items;
    if (target.has(key)) return { exitCode: 45, stdout: "" };
    target.set(key, optionValue(words, "-w"));
    return { exitCode: 0, stdout: "" };
  }
  const found = fake.missing ? undefined : fake.items.get(key);
  if (found === undefined) return { exitCode: 44, stdout: "" };
  return { exitCode: 0, stdout: words.includes("-w") ? `${found}\n` : "attrs" };
};

/** A `security -i` that keeps items in a Map and fails on cue, before or after it applied a command. */
const makeFake = (): FakeKeychain => {
  const faults: Fault[] = [];
  const fake: FakeKeychain = {
    commands: [],
    elsewhere: new Map(),
    items: new Map(),
    locked: false,
    missing: false,
    queue: (fault = {}) => faults.push(fault),
    run: (command) => {
      fake.commands.push(command);
      const fault = faults.shift() ?? {};
      if (fault.beforeApply !== undefined)
        return Effect.fail(new KeychainFailure({ problem: fault.beforeApply }));
      const reply = apply(fake, command);
      return fault.afterApply === undefined
        ? Effect.succeed(reply)
        : Effect.fail(new KeychainFailure({ problem: fault.afterApply }));
    },
  };
  return fake;
};

const verbs = (fake: FakeKeychain): string[] =>
  fake.commands.map((command) => command.split(" ")[0] ?? "");

const open = (fake: FakeKeychain, storeId = STORE) =>
  makeKeychainSecretStore({ keychainPath: PATH, run: fake.run, storeId });

const done = <TValue>(
  effect: Effect.Effect<TValue, NodeRuntimeError>,
): Promise<TValue> => Effect.runPromise(effect);

const failure = (
  effect: Effect.Effect<unknown, NodeRuntimeError>,
): Promise<NodeRuntimeError> => Effect.runPromise(Effect.flip(effect));

/** A store over the fake, with calls that reopen it so each one starts clean. */
const client = (fake: FakeKeychain, storeId = STORE) => {
  const get = (ref: SecretRef) =>
    open(fake, storeId).pipe(Effect.flatMap((store) => store.get(ref)));
  return {
    get,
    put: (ref: SecretRef, value: string) =>
      open(fake, storeId).pipe(
        Effect.flatMap((store) => store.put(ref, Redacted.make(value))),
      ),
    value: async (ref: SecretRef): Promise<string> =>
      Redacted.value(await done(get(ref))),
  };
};

describeSecretStoreContract(
  "keychain (scripted security)",
  Effect.suspend(() => Effect.orDie(open(makeFake()))),
);

describe("keychain commands", () => {
  it("checks the keychain, then sends one bounded add per secret, never replaces, and pins the keychain", async () => {
    const fake = makeFake();
    await done(client(fake).put(A, SECRET));

    const [check = "", add = "", read = ""] = fake.commands;
    expect(fake.commands).toHaveLength(3);
    expect(check).toBe(`show-keychain-info "${PATH}"\n`);
    expect(add).toMatch(/^add-generic-password -s \S+ -a \S+ -w \S+ "/u);
    expect(tokens(add).filter((word) => /^-\w$/u.test(word))).toEqual([
      "-s",
      "-a",
      "-w",
    ]);
    expect(add).not.toContain(SECRET);
    expect(add.endsWith(`"${PATH}"\n`)).toBe(true);
    expect(add.indexOf("\n")).toBe(add.length - 1);
    expect(read).toMatch(/^find-generic-password -s \S+ -a \S+ -w "/u);
    expect(read.endsWith(`"${PATH}"\n`)).toBe(true);
  });

  it("names an item from the store, scope, id and name", () => {
    const accounts = new Set([
      secretAccount(STORE, A),
      secretAccount(STORE, B),
      secretAccount("store_other", A),
      secretAccount(STORE, { ...A, scope: "store" }),
      secretAccount(STORE, { ...A, name: "other" }),
      secretAccount(STORE, { id: "a", name: "b", scope: "connection" }),
      secretAccount(STORE, { id: "a.b", name: "c", scope: "connection" }),
    ]);
    expect(accounts.size).toBe(7);
    expect([...accounts].every((name) => /^[\w-]+$/u.test(name))).toBe(true);
  });

  it("keeps the first secret when a name is written twice", async () => {
    const fake = makeFake();
    const store = client(fake);
    await done(store.put(A, SECRET));

    expect(await done(store.put(A, "sk-replacement-9999999999"))).toBe("kept");
    expect(await store.value(A)).toBe(SECRET);
  });

  it("keeps the first writer's secret when a second writer races it for the same name", async () => {
    const fake = makeFake();
    const applied = await done(Deferred.make<true>());
    const release = await done(Deferred.make<true>());
    const slow: KeychainRun = (command) =>
      fake
        .run(command)
        .pipe(
          Effect.tap(() =>
            command.startsWith("add-")
              ? Deferred.succeed(applied, true).pipe(
                  Effect.andThen(Deferred.await(release)),
                )
              : Effect.void,
          ),
        );

    const outcome = await done(
      Effect.gen(function* () {
        const first = yield* makeKeychainSecretStore({
          keychainPath: PATH,
          run: slow,
          storeId: STORE,
        });
        const writer = yield* Effect.forkChild(
          first.put(A, Redacted.make(SECRET)),
        );
        yield* Deferred.await(applied);
        const second = yield* client(fake).put(A, OTHER);
        yield* Deferred.succeed(release, true);
        return { first: yield* Fiber.join(writer), second };
      }),
    );

    expect(outcome).toEqual({ first: "stored", second: "kept" });
    expect(await client(fake).value(A)).toBe(SECRET);
    expect(verbs(fake).filter((verb) => verb.startsWith("add-"))).toHaveLength(
      2,
    );
  });

  it("keeps separate stores and separate names apart in one keychain", async () => {
    const fake = makeFake();
    const first = client(fake, "store_first");
    const second = client(fake, "store_second");
    await done(first.put(A, SECRET));
    await done(second.put(A, OTHER));

    expect(await first.value(A)).toBe(SECRET);
    expect(await second.value(A)).toBe(OTHER);
    const missing = await failure(first.get(B));
    expect(missing.code).toBe("storage_failed");
  });

  it("refuses an item whose payload belongs to another name", async () => {
    const fake = makeFake();
    const store = client(fake);
    await done(store.put(A, SECRET));
    await done(store.put(B, OTHER));
    const [keyA = "", keyB = ""] = [...fake.items.keys()];
    fake.items.set(keyA, fake.items.get(keyB) ?? "");

    const error = await failure(store.get(A));
    expect(error.message).toContain("integrity");
    expect(error.retryable).toBe(false);
    expect(await store.value(B)).toBe(OTHER);
  });

  it("refuses an item that is not a payload of this store", async () => {
    const fake = makeFake();
    const store = client(fake);
    await done(store.put(A, SECRET));
    const [key = ""] = [...fake.items.keys()];
    fake.items.set(key, "bm90LWEtcGF5bG9hZA==");

    const error = await failure(store.get(A));
    expect(error.message).toContain("integrity");
  });
});

describe("keychain failures", () => {
  it("reconciles a lost add reply against the same item and never writes twice", async () => {
    const fake = makeFake();
    const store = client(fake);
    fake.queue();
    fake.queue({ afterApply: "timeout" });

    expect(await done(store.put(A, SECRET))).toBe("stored");
    expect(verbs(fake)).toEqual([
      "show-keychain-info",
      "add-generic-password",
      "find-generic-password",
    ]);
    expect(await store.value(A)).toBe(SECRET);
  });

  it("keeps another value found while reconciling instead of replacing it", async () => {
    const fake = makeFake();
    const store = client(fake);
    await done(store.put(A, OTHER));
    fake.queue();
    fake.queue({ afterApply: "host_failed" });

    expect(await done(store.put(A, SECRET))).toBe("kept");
    expect(await store.value(A)).toBe(OTHER);
  });

  describe("when the add finds the item already there", () => {
    it("reads the existing item before it reports it kept, and never adds again", async () => {
      const fake = makeFake();
      const store = client(fake);
      await done(store.put(A, OTHER));
      fake.commands.length = 0;

      expect(await done(store.put(A, SECRET))).toBe("kept");
      expect(verbs(fake)).toEqual([
        "show-keychain-info",
        "add-generic-password",
        "find-generic-password",
      ]);
      expect(await store.value(A)).toBe(OTHER);
    });

    it("fails closed on an item that is not this name's payload and leaves it alone", async () => {
      const fake = makeFake();
      const store = client(fake);
      await done(store.put(A, SECRET));
      await done(store.put(B, OTHER));
      const [keyA = "", keyB = ""] = [...fake.items.keys()];
      const swapped = fake.items.get(keyB) ?? "";
      fake.items.set(keyA, swapped);
      fake.commands.length = 0;

      const error = await failure(store.put(A, SECRET));

      expect(error.message).toContain("integrity");
      expect(error.retryable).toBe(false);
      expect(verbs(fake)).toEqual([
        "show-keychain-info",
        "add-generic-password",
        "find-generic-password",
      ]);
      expect(fake.items.get(keyA)).toBe(swapped);
    });

    it("reports a retryable uncertain outcome when the item cannot be read back", async () => {
      const fake = makeFake();
      const store = client(fake);
      await done(store.put(A, SECRET));
      fake.queue();
      fake.queue();
      fake.queue({ beforeApply: "timeout" });

      const error = await failure(store.put(A, OTHER));

      expect(error).toMatchObject({ code: "storage_failed", retryable: true });
      expect(await store.value(A)).toBe(SECRET);
    });
  });

  it("reports a retryable uncertain outcome when reconciling fails too", async () => {
    const fake = makeFake();
    fake.queue();
    fake.queue({ afterApply: "timeout" });
    fake.queue({ beforeApply: "timeout" });

    const error = await failure(client(fake).put(A, SECRET));
    expect(error).toMatchObject({ code: "storage_failed", retryable: true });
    expect(verbs(fake)).toEqual([
      "show-keychain-info",
      "add-generic-password",
      "find-generic-password",
    ]);
  });

  it("reports a retryable failure when a lost add never landed", async () => {
    const fake = makeFake();
    const store = client(fake);
    fake.queue();
    fake.queue({ beforeApply: "timeout" });

    const error = await failure(store.put(A, SECRET));
    expect(error).toMatchObject({ code: "storage_failed", retryable: true });
    expect(fake.items.size).toBe(0);
    expect(await done(store.put(A, SECRET))).toBe("stored");
  });

  it("does not reconcile when the tool never started", async () => {
    const fake = makeFake();
    fake.queue();
    fake.queue({ beforeApply: "tool_unavailable" });

    const error = await failure(client(fake).put(A, SECRET));
    expect(error.retryable).toBe(false);
    expect(verbs(fake)).toEqual(["show-keychain-info", "add-generic-password"]);
  });

  it("sends no add when the keychain check gets no answer", async () => {
    const fake = makeFake();
    fake.queue({ beforeApply: "timeout" });

    const error = await failure(client(fake).put(A, SECRET));
    expect(error).toMatchObject({ code: "storage_failed", retryable: true });
    expect(verbs(fake)).toEqual(["show-keychain-info"]);
  });

  it("stops at a missing keychain before any add, so no secret lands in another keychain", async () => {
    const fake = makeFake();
    fake.missing = true;

    const error = await failure(client(fake).put(A, SECRET));

    expect(error).toMatchObject({ code: "storage_failed", retryable: false });
    expect(error.message).toContain("missing");
    expect(error.message).toContain("reset");
    expect(verbs(fake)).toEqual(["show-keychain-info"]);
    expect(fake.elsewhere.size).toBe(0);
  });

  it("fails a read-back that differs and leaves the item alone", async () => {
    const fake = makeFake();
    const rival = makeFake();
    await done(client(rival).put(A, OTHER));
    const replacing: KeychainRun = (command) =>
      fake.run(command).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (command.startsWith("add-"))
              rival.items.forEach((payload, key) =>
                fake.items.set(key, payload),
              );
          }),
        ),
      );
    const store = await done(
      makeKeychainSecretStore({
        keychainPath: PATH,
        run: replacing,
        storeId: STORE,
      }),
    );

    const error = await failure(store.put(A, Redacted.make(SECRET)));
    expect(error.message).toContain("different value");
    expect(fake.commands).toHaveLength(3);
    expect(await client(fake).value(A)).toBe(OTHER);
  });

  it("reports a locked keychain without a retry flag", async () => {
    const fake = makeFake();
    const store = client(fake);
    fake.locked = true;

    const errors = await Promise.all([
      failure(store.put(A, SECRET)),
      failure(store.get(A)),
    ]);
    expect(errors).toMatchObject([
      { code: "storage_failed", retryable: false },
      { code: "storage_failed", retryable: false },
    ]);
    expect(errors.every(({ message }) => message.includes("locked"))).toBe(
      true,
    );
    expect([...verbs(fake)].sort()).toEqual([
      "find-generic-password",
      "show-keychain-info",
    ]);
  });

  it("points a reset keychain at recovery and does not retry", async () => {
    const fake = makeFake();
    const store = client(fake);
    await done(store.put(A, SECRET));
    fake.items.clear();

    const error = await failure(store.get(A));
    expect(error).toMatchObject({ code: "storage_failed", retryable: false });
    expect(error.message).toContain("reset");
  });

  it("maps every problem to a bounded, value-free error", () => {
    const problems: readonly KeychainProblem[] = [
      "corrupt",
      "host_failed",
      "locked",
      "mismatch",
      "missing",
      "not_found",
      "output_limit",
      "rejected",
      "timeout",
      "tool_unavailable",
      "uncertain",
    ];
    const errors = problems.map((problem) => keychainError(problem));
    expect(errors.map(({ code }) => code)).toEqual(
      problems.map(() => "storage_failed"),
    );
    expect(
      errors.every(({ message }) => Buffer.byteLength(message) <= 256),
    ).toBe(true);
    expect(
      problems.filter((_problem, index) => errors[index]?.retryable === true),
    ).toEqual(["timeout", "uncertain"]);
  });
});

describe("keychain limits", () => {
  it("refuses a value over the managed limit before any command", async () => {
    const fake = makeFake();
    const store = await done(open(fake));
    const error = await failure(
      store.put(A, Redacted.make("k".repeat(store.maximumBytes + 1))),
    );

    expect(store.maximumBytes).toBe(2048);
    expect(error.code).toBe("configuration_invalid");
    expect(fake.commands).toHaveLength(0);
  });

  it("fits the largest value, longest names and longest path in one line", async () => {
    const commands: string[] = [];
    const store = await done(
      makeKeychainSecretStore({
        keychainPath: `/${"k".repeat(511)}`,
        run: (command) => {
          commands.push(command);
          return Effect.succeed({
            exitCode: command.startsWith("add-") ? 45 : 0,
            stdout: "",
          });
        },
        storeId: "s".repeat(64),
      }),
    );
    const ref: SecretRef = {
      id: "i".repeat(128),
      name: "n".repeat(128),
      scope: "connection",
    };
    await done(
      Effect.ignore(
        store.put(ref, Redacted.make("v".repeat(store.maximumBytes))),
      ),
    );

    expect(commands[1]).toMatch(/^add-generic-password /u);
    expect(Buffer.byteLength(commands[0] ?? "")).toBeLessThanOrEqual(4000);
    expect(Buffer.byteLength(commands[1] ?? "")).toBeLessThanOrEqual(4000);
  });

  it.each([
    ["a relative path", "keychains/test.keychain-db"],
    ["a path with a quote", '/tmp/a"b.keychain-db'],
    ["a path with a newline", "/tmp/a\nb.keychain-db"],
    ["a path with a backslash", "/tmp/a\\b.keychain-db"],
    ["a path over 512 bytes", `/${"k".repeat(512)}`],
  ])("refuses %s", async (_name, keychainPath) => {
    const error = await failure(
      makeKeychainSecretStore({
        keychainPath,
        run: makeFake().run,
        storeId: STORE,
      }),
    );
    expect(error.code).toBe("configuration_invalid");
  });

  it("refuses a name too long to fit a command line", async () => {
    const store = await done(open(makeFake()));
    const error = await failure(
      store.put(
        { id: "i".repeat(129), name: "gateway-key", scope: "connection" },
        Redacted.make(SECRET),
      ),
    );
    expect(error.code).toBe("configuration_invalid");
  });
});
