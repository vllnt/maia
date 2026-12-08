import { matchesGlob } from "node:path";

import { Effect, FileSystem, Option } from "effect";
import { PlatformError, SystemError } from "effect/PlatformError";
import { describe, expect, it } from "vitest";

import {
  inApprovedRange,
  PROC_ENVIRON_ALLOWS,
  procEnvironMitigation,
} from "./proc-environ.js";

const MANAGED = "/etc/claude-code/managed-settings.json";
const BANNER = "/proc/version";
const RELEASE = "/proc/sys/kernel/osrelease";
const FOLDER = "/etc/claude-code/managed-settings.d";
const GATEWAY = "https://gateway.example.test/v1";

const failure = (tag: "NotFound" | "PermissionDenied", path: string) =>
  new PlatformError(
    new SystemError({
      _tag: tag,
      method: "read",
      module: "FileSystem",
      pathOrDescriptor: path,
    }),
  );

type Host = {
  /** Paths whose listing or read fails with a permission error. */
  readonly denied?: readonly string[];
  /** Drop-in files by name with their text; no folder when absent. */
  readonly dropIns?: Readonly<Record<string, string>>;
  /** The kernel banner, `/proc/version`. */
  readonly kernel?: string;
  /** The text of the administrator file; absent when undefined. */
  readonly main?: string;
  /** The kernel release, `/proc/sys/kernel/osrelease`. */
  readonly release?: string;
  readonly seen?: string[];
};

/** A Linux host as files: a kernel banner and release, an optional managed file and an optional drop-in folder. */
const host = (input: Host) =>
  FileSystem.makeNoop({
    readDirectory: (path) => {
      input.seen?.push(path);
      if (input.denied?.includes(path))
        return Effect.fail(failure("PermissionDenied", path));
      return input.dropIns === undefined
        ? Effect.fail(failure("NotFound", path))
        : Effect.succeed(Object.keys(input.dropIns));
    },
    readFileString: (path) => {
      input.seen?.push(path);
      if (input.denied?.includes(path))
        return Effect.fail(failure("PermissionDenied", path));
      if (path === MANAGED)
        return input.main === undefined
          ? Effect.fail(failure("NotFound", path))
          : Effect.succeed(input.main);
      if (path.startsWith(`${FOLDER}/`)) {
        const text = input.dropIns?.[path.slice(FOLDER.length + 1)];
        return text === undefined
          ? Effect.fail(failure("NotFound", path))
          : Effect.succeed(text);
      }
      if (path === BANNER)
        return Effect.succeed(input.kernel ?? "Linux version 6.8.0 (builder)");
      if (path === RELEASE)
        return Effect.succeed(input.release ?? "6.8.0-generic\n");
      return Effect.fail(failure("NotFound", path));
    },
  });

/** The probe a test hands the decision: the approved version unless it says another, or none at all. */
const probe = (version: "absent" | Option.Option<string> | undefined) =>
  version === "absent"
    ? {}
    : {
        executableSha256: "a".repeat(64),
        executableVersion: () =>
          Effect.succeed(version ?? Option.some("2.1.302")),
      };

type Decision = Host & {
  readonly gatewayBaseUrl?: string;
  readonly noGateway?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly version?: "absent" | Option.Option<string>;
};

const decision = (input: Decision = {}) =>
  Effect.runPromise(
    procEnvironMitigation({
      executable: "/opt/claude",
      files: host(input),
      platform: input.platform ?? "linux",
      ...(input.noGateway === true
        ? {}
        : { gatewayBaseUrl: input.gatewayBaseUrl ?? GATEWAY }),
      ...probe(input.version),
    }),
  );

const decide = (input: Decision = {}) =>
  decision(input).then((result) => result.applies);

/** Why the launch withheld the allow, or undefined when it applied. */
const withheld = (input: Decision = {}) =>
  decision(input).then((result) =>
    result.applies ? undefined : result.withheld,
  );

/** The host's own drop-in: hooks and permission rules, a `/proc` read denial included. */
const HOOKS_AND_PERMISSIONS = String.raw`{
  "hooks": { "PreToolUse": [{ "hooks": [{ "command": "true", "type": "command" }] }] },
  "permissions": { "deny": ["Read(//proc/*/environ)", "Read(**/.env)"] }
}`;

describe("proc environment mitigation", () => {
  it("names every per-process file and only the launching process's own threads", () => {
    expect(
      [
        "/proc/1/environ",
        "/proc/4242/environ",
        "/proc/4242/task/4242/environ",
        "/proc/4242/task/4243/environ",
        "/proc/self/environ",
        "/proc/thread-self/environ",
        "/proc/self/task/4243/environ",
        "/proc/4242/cmdline",
        "/proc/4242/task/4243/cmdline",
      ].map((path) =>
        PROC_ENVIRON_ALLOWS.some((allow) => matchesGlob(path, allow)),
      ),
    ).toEqual([true, true, false, false, false, false, true, false, false]);
  });

  it("applies on Linux to a gateway Connection, an approved version and no administrator policy", async () => {
    await expect(decide()).resolves.toBe(true);
    await expect(decide({ dropIns: {} })).resolves.toBe(true);
  });

  it("takes the approved range from 2.1.302 up to, not including, 2.2.0", async () => {
    expect(
      ["2.1.302", "2.1.303", "2.1.999"].map((version) =>
        inApprovedRange(version),
      ),
    ).toEqual([true, true, true]);
    expect(
      ["2.1.301", "2.0.999", "2.2.0", "2.10.0", "3.0.0"].map((version) =>
        inApprovedRange(version),
      ),
    ).toEqual([false, false, false, false, false]);
    await expect(decide({ version: Option.some("2.1.303") })).resolves.toBe(
      true,
    );
    await expect(decide({ version: Option.some("2.2.0") })).resolves.toBe(
      false,
    );
  });

  it("withholds, without failing, for an unreadable or absent version, or no digest", async () => {
    await expect(decide({ version: Option.none() })).resolves.toBe(false);
    await expect(decide({ version: "absent" })).resolves.toBe(false);
    await expect(
      Effect.runPromise(
        procEnvironMitigation({
          executable: "/opt/claude",
          executableVersion: () => Effect.succeed(Option.some("2.1.302")),
          files: host({}),
          gatewayBaseUrl: GATEWAY,
          platform: "linux",
        }),
      ).then((result) => result.applies),
    ).resolves.toBe(false);
  });

  it("does not apply, and reads nothing, off Linux", async () => {
    const seen: string[] = [];
    await expect(decide({ platform: "darwin", seen })).resolves.toBe(false);
    expect(seen).toEqual([]);
  });

  it("withholds for a Session without a gateway Connection or with Claude's first-party host", async () => {
    await expect(decide({ noGateway: true })).resolves.toBe(false);
    await expect(
      decide({ gatewayBaseUrl: "https://api.anthropic.com" }),
    ).resolves.toBe(false);
    await expect(decide({ gatewayBaseUrl: "not a url" })).resolves.toBe(false);
  });

  it("takes Claude's host with a trailing dot or a port as Claude's host, and needs an HTTP base URL with a host name", async () => {
    const answers = await Promise.all(
      [
        "https://api.anthropic.com./v1",
        "https://API.Anthropic.com..",
        "https://api.anthropic.com:8443",
        "http://api.anthropic.com.:80/v1",
        "file:///srv/gateway",
        "ftp://gateway.example.test/v1",
        "data:text/plain,gateway",
      ].map((gatewayBaseUrl) => decide({ gatewayBaseUrl })),
    );
    expect(answers).toEqual([false, false, false, false, false, false, false]);
    await expect(
      decide({ gatewayBaseUrl: "http://gateway.example.test:8080/v1" }),
    ).resolves.toBe(true);
  });

  it("needs a trimmed http:// or https:// base URL with no user info and no empty host label", async () => {
    const answers = await Promise.all(
      [
        " https://gateway.example.test/v1",
        "https://gateway.example.test/v1\n",
        "https:gateway.example.test/v1",
        "https:/gateway.example.test/v1",
        "https:\\\\gateway.example.test/v1",
        "https://user@gateway.example.test/v1",
        "https://user:secret@gateway.example.test/v1",
        "https://:secret@gateway.example.test/v1",
        "https://.gateway.example.test/v1",
        "https://gateway..example.test/v1",
        "https://.api.anthropic.com/v1",
        "https://gate\tway.example.test/v1",
        "https://gateway.example.test/v1\u0001",
        "https://gateway.example.test\u0000",
        "https://gateway.example.test/v1\u007F",
        "https://us\ter@gateway.example.test/v1",
        "https://user\n:secret@gateway.example.test/v1",
        "https://gateway.example.test../v1",
      ].map((gatewayBaseUrl) => decide({ gatewayBaseUrl })),
    );
    expect(answers).toEqual(answers.map(() => false));
    await expect(
      decide({ gatewayBaseUrl: "HTTPS://Gateway.Example.Test/v1" }),
    ).resolves.toBe(true);
    await expect(
      decide({ gatewayBaseUrl: "https://gateway.example.test./v1" }),
    ).resolves.toBe(true);
  });

  it("withholds for a version that is not a whole major.minor.patch", async () => {
    expect(
      [
        "2.1",
        "2.1.302.1",
        "2.1.302-rc.1",
        " 2.1.302",
        "2.1.302 ",
        "",
        "02.1.302",
        "2.01.302",
        "2.1.0302",
      ].map((version) => inApprovedRange(version)),
    ).toEqual([false, false, false, false, false, false, false, false, false]);
    await expect(decide({ version: Option.some("2.1") })).resolves.toBe(false);
    await expect(decide({ version: Option.some("2.1.302.1") })).resolves.toBe(
      false,
    );
  });

  it("withholds when the kernel banner or release reads empty", async () => {
    await expect(decide({ kernel: "" })).resolves.toBe(false);
    await expect(decide({ kernel: " \n" })).resolves.toBe(false);
    await expect(decide({ release: "" })).resolves.toBe(false);
    await expect(decide({ release: " \n" })).resolves.toBe(false);
  });

  it("withholds for a WSL or unreadable kernel release beside a plain banner", async () => {
    await expect(
      decide({ release: "5.15.153.1-microsoft-standard-WSL2\n" }),
    ).resolves.toBe(false);
    await expect(decide({ release: "6.12.10-WSL2-custom\n" })).resolves.toBe(
      false,
    );
    await expect(decide({ denied: [RELEASE] })).resolves.toBe(false);
  });

  it("withholds on WSL or when the kernel banner cannot be read", async () => {
    await expect(
      decide({ kernel: "Linux version 5.15 (Microsoft@Microsoft.com)" }),
    ).resolves.toBe(false);
    await expect(
      decide({ kernel: "Linux version 6.12.10-WSL2-custom (builder@host)" }),
    ).resolves.toBe(false);
    await expect(decide({ denied: [BANNER] })).resolves.toBe(false);
  });

  it("applies beside administrator files that set only hooks, permissions or a sandbox that keeps the weaker mode off", async () => {
    await expect(
      decide({ dropIns: { "50-host-hooks.json": HOOKS_AND_PERMISSIONS } }),
    ).resolves.toBe(true);
    await expect(decide({ main: HOOKS_AND_PERMISSIONS })).resolves.toBe(true);
    await expect(
      decide({
        main: JSON.stringify({
          $schema: "https://example.com/settings.json",
          sandbox: { enabled: true, enableWeakerNestedSandbox: false },
        }),
      }),
    ).resolves.toBe(true);
  });

  it("withholds, naming the file and the setting, when an administrator file could turn the weaker mode on", async () => {
    await expect(
      withheld({
        dropIns: {
          "10-ok.json": HOOKS_AND_PERMISSIONS,
          "90-weaker.json": JSON.stringify({
            sandbox: { enableWeakerNestedSandbox: true },
          }),
        },
      }),
    ).resolves.toBe(
      `${FOLDER}/90-weaker.json sets 'sandbox.enableWeakerNestedSandbox'`,
    );
    await expect(withheld({ main: '{ "env": { "A": "1" } }' })).resolves.toBe(
      `${MANAGED} sets 'env', which Maia does not check`,
    );
    await expect(
      withheld({ main: JSON.stringify({ sandbox: "on" }) }),
    ).resolves.toBe(
      `${MANAGED} sets 'sandbox' to a value that is not an object`,
    );
    await expect(
      withheld({
        main: JSON.stringify({ sandbox: { enableWeakerNestedSandbox: "yes" } }),
      }),
    ).resolves.toBe(`${MANAGED} sets 'sandbox.enableWeakerNestedSandbox'`);
  });

  it("withholds for any sandbox key or value outside the checked pair, naming it", async () => {
    const reasons = await Promise.all(
      [
        { failIfUnavailable: false },
        { enabled: false },
        { enabled: "true" },
        { enableWeakerNestedSandbox: false, network: { allowAll: true } },
        { excludedCommands: ["docker"] },
      ].map((sandbox) => withheld({ main: JSON.stringify({ sandbox }) })),
    );
    expect(reasons).toEqual([
      `${MANAGED} sets 'sandbox.failIfUnavailable'`,
      `${MANAGED} sets 'sandbox.enabled'`,
      `${MANAGED} sets 'sandbox.enabled'`,
      `${MANAGED} sets 'sandbox.network'`,
      `${MANAGED} sets 'sandbox.excludedCommands'`,
    ]);
    await expect(
      decide({ dropIns: { "50-x.json": JSON.stringify({ sandbox: {} }) } }),
    ).resolves.toBe(true);
  });

  it("withholds for an administrator file that is not a JSON object", async () => {
    await expect(withheld({ dropIns: { "50-x": "{ not json" } })).resolves.toBe(
      `${FOLDER}/50-x is not a JSON object Maia can check`,
    );
    await expect(withheld({ main: "[]" })).resolves.toBe(
      `${MANAGED} is not a JSON object Maia can check`,
    );
  });

  it("withholds when it cannot read an administrator file or list the folder", async () => {
    await expect(withheld({ denied: [MANAGED] })).resolves.toBe(
      `${MANAGED} could not be read`,
    );
    await expect(withheld({ denied: [FOLDER] })).resolves.toBe(
      `${FOLDER} could not be read`,
    );
    await expect(
      withheld({
        denied: [`${FOLDER}/50-x.json`],
        dropIns: { "50-x.json": HOOKS_AND_PERMISSIONS },
      }),
    ).resolves.toBe(`${FOLDER}/50-x.json could not be read`);
  });

  it("says why it withholds for a Connection or a version", async () => {
    await expect(withheld({ noGateway: true })).resolves.toMatch(
      /not a gateway with its own base URL/u,
    );
    await expect(withheld({ version: Option.some("2.1.285") })).resolves.toBe(
      "the approved agent CLI's version (2.1.285) is outside 2.1.302 up to, not including, 2.2.0",
    );
    await expect(withheld({ platform: "darwin" })).resolves.toBeUndefined();
  });
});
