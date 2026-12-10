import { readFileSync } from "node:fs";

import {
  MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENTS,
} from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  BUBBLEWRAP_PATH,
  BUBBLEWRAP_SANDBOX_FLAGS,
} from "./bubblewrap-launch.js";
import type { ProcessResourceLaunchRequest } from "./contract.js";
import {
  normalizeProcessLaunch,
  processResourcePolicy,
  validateProcessLaunch,
} from "./policy.js";
import { TERMINAL_PATH } from "./terminal-launch.js";

const request = (): ProcessResourceLaunchRequest => ({
  arguments_: ["status", "--porcelain=v2"],
  environment: { ["LANG"]: "C" },
  executable: "/usr/bin/git",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: { kind: "git-inspection", workspaceId: "workspace_01" },
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/private/tmp/repository",
});

const expectInvalid = (
  override: Partial<ProcessResourceLaunchRequest>,
): void => {
  expect(validateProcessLaunch({ ...request(), ...override })).toMatchObject({
    code: "transport_failed",
  });
};

const expectInvalidRequest = (
  candidate: ProcessResourceLaunchRequest,
): void => {
  expect(validateProcessLaunch(candidate)).toMatchObject({
    code: "transport_failed",
  });
};

const revoked = <TTarget extends object>(target: TTarget): TTarget => {
  const revocable = Proxy.revocable(target, {});
  revocable.revoke();
  return revocable.proxy;
};

const revokedLaunchCases = [
  ["top-level request", () => revoked(request())],
  [
    "arguments",
    () => ({ ...request(), arguments_: revoked([...request().arguments_]) }),
  ],
  [
    "environment",
    () => ({
      ...request(),
      environment: revoked({ ...request().environment }),
    }),
  ],
  [
    "limits",
    () => ({ ...request(), limits: revoked({ ...request().limits }) }),
  ],
  ["owner", () => ({ ...request(), owner: revoked({ ...request().owner }) })],
  [
    "stream limits",
    () => ({
      ...request(),
      streamLimits: revoked({ ...request().streamLimits }),
    }),
  ],
] as const;

describe("process resource launch policy", () => {
  it("accepts a bounded attributed process launch", () => {
    expect(validateProcessLaunch(request())).toBeUndefined();
  });

  it("copies and freezes one immutable launch snapshot", () => {
    const mutable = request();
    const normalized = normalizeProcessLaunch(mutable);
    expect(normalized.state).toBe("valid");
    if (normalized.state === "invalid") return;
    (mutable.arguments_ as string[])[0] = "mutated";
    (mutable.environment as NodeJS.ProcessEnv).LANG = "mutated";
    (mutable.limits as { maximumProcessCount: number }).maximumProcessCount = 1;
    (mutable.owner as { workspaceId?: string }).workspaceId = "mutated";
    (
      mutable.streamLimits as { maximumPendingOutputBytes: number }
    ).maximumPendingOutputBytes = 1;
    expect(normalized.request.arguments_[0]).toBe("status");
    expect(normalized.request.environment.LANG).toBe("C");
    expect(normalized.request.limits.maximumProcessCount).toBe(8);
    expect(normalized.request.owner.workspaceId).toBe("workspace_01");
    expect(normalized.request.streamLimits.maximumPendingOutputBytes).toBe(
      256 * 1024,
    );
    expect(
      [
        normalized.request,
        normalized.request.arguments_,
        normalized.request.environment,
        normalized.request.limits,
        normalized.request.owner,
        normalized.request.streamLimits,
      ].every(Object.isFrozen),
    ).toBe(true);
  });

  it("does not expose a caller-selected ownership field", () => {
    const normalized = normalizeProcessLaunch({
      ...request(),
      ownership: { mode: "forged_weaker_tier" },
    });
    expect(normalized.state).toBe("valid");
    if (normalized.state === "invalid") return;
    expect("ownership" in normalized.request).toBe(false);
    expect("selectedTier" in normalized.request).toBe(false);
  });

  it("omits explicitly unset environment entries from the frozen launch", () => {
    const normalized = normalizeProcessLaunch({
      ...request(),
      environment: { ["LANG"]: "C", ["OPTIONAL"]: undefined },
    });
    expect(normalized.state).toBe("valid");
    if (normalized.state === "invalid") return;
    expect(normalized.request.environment).toEqual({ ["LANG"]: "C" });
    expect(Object.isFrozen(normalized.request.environment)).toBe(true);
  });

  it.each(revokedLaunchCases)(
    "returns one typed invalid result for a revoked %s Proxy",
    (_name, makeLaunch) => {
      expect(normalizeProcessLaunch(makeLaunch())).toMatchObject({
        error: {
          code: "transport_failed",
          message: "The managed process launch request is invalid.",
        },
        state: "invalid",
      });
    },
  );

  it("rejects oversized arguments and malformed owner identities", () => {
    expectInvalid({
      arguments_: ["x".repeat(processResourcePolicy.maximumArgumentBytes + 1)],
    });
    expectInvalid({ owner: { kind: "codex-session" } });
  });

  it("binds a Claude Code owner to its Session and Workspace", () => {
    const owner = {
      commandId: "command_claude",
      kind: "claude-code-session",
      sessionId: "session_claude",
      workspaceId: "workspace_claude",
    } as const;

    expect(validateProcessLaunch({ ...request(), owner })).toBeUndefined();
    expectInvalid({ owner: { ...owner, sessionId: undefined } });
    expectInvalid({ owner: { ...owner, workspaceId: undefined } });
  });

  describe("a secret-store launch", () => {
    const owner = {
      commandId: "secret_store_0f8b2c64-5d1e-4a37-9c02-6b7e8d9a1c35",
      kind: "secret-store",
    } as const;
    const secretStore = (
      override: Partial<ProcessResourceLaunchRequest> = {},
    ): ProcessResourceLaunchRequest => ({
      ...request(),
      arguments_: ["-i"],
      environment: {},
      executable: "/usr/bin/security",
      owner,
      standardInput: "pipe",
      workingDirectory: "/",
      ...override,
    });

    it("admits the fixed envelope", () => {
      expect(validateProcessLaunch(secretStore())).toBeUndefined();
    });

    it("binds the owner to its command alone", () => {
      expectInvalidRequest(
        secretStore({ owner: { ...owner, commandId: undefined } }),
      );
      expectInvalidRequest(
        secretStore({ owner: { ...owner, workspaceId: "workspace_forged" } }),
      );
      expectInvalidRequest(
        secretStore({ owner: { ...owner, sessionId: "session_forged" } }),
      );
      expectInvalidRequest(
        secretStore({ owner: { ...owner, terminalId: "terminal_forged" } }),
      );
    });

    it.each([
      [
        "another command identity",
        { owner: { ...owner, commandId: "command_secret_store" } },
      ],
      ["a flag before -i", { arguments_: ["-v", "-i"] }],
      ["a flag after -i", { arguments_: ["-i", "-q"] }],
      [
        "a command line instead of -i",
        { arguments_: ["find-generic-password"] },
      ],
      ["no arguments", { arguments_: [] }],
      ["an environment entry", { environment: { ["LANG"]: "C" } }],
      ["a closed input", { standardInput: "ignore" }],
      ["another working directory", { workingDirectory: "/private/tmp" }],
      ["another executable", { executable: "/usr/bin/git" }],
    ] as const)("refuses %s", (_name, override) => {
      expectInvalidRequest(secretStore(override));
    });
  });

  describe("a skills-listing launch", () => {
    const owner = { commandId: "skills_one", kind: "skills-listing" } as const;
    const listing = (
      override: Partial<ProcessResourceLaunchRequest> = {},
    ): ProcessResourceLaunchRequest => ({
      ...request(),
      arguments_: ["/install/skills/bin/cli.mjs", "list", "-g", "--json"],
      owner,
      standardInput: "ignore",
      ...override,
    });

    it("admits an owner that names its command alone", () => {
      expect(validateProcessLaunch(listing())).toBeUndefined();
    });

    it.each([
      ["no command", { owner: { kind: "skills-listing" as const } }],
      ["a workspace", { owner: { ...owner, workspaceId: "workspace_x" } }],
      ["a Session", { owner: { ...owner, sessionId: "session_x" } }],
      ["a Terminal", { owner: { ...owner, terminalId: "terminal_x" } }],
    ])("refuses an owner with %s", (_name, override) => {
      expectInvalidRequest(listing(override));
    });
  });

  describe("a systemd-creds secret-store launch", () => {
    const owner = {
      commandId: "secret_store_0f8b2c64-5d1e-4a37-9c02-6b7e8d9a1c35",
      kind: "secret-store",
    } as const;
    const NAME = "--name=maia.secret.v1";
    const VERSION = ["--version"];
    const ENCRYPT = ["--user", NAME, "--with-key=host", "encrypt", "-", "-"];
    const DECRYPT = ["--user", NAME, "decrypt", "-", "-"];
    const creds = (
      arguments_: readonly string[],
      override: Partial<ProcessResourceLaunchRequest> = {},
    ): ProcessResourceLaunchRequest => ({
      ...request(),
      arguments_,
      environment: {},
      executable: "/usr/bin/systemd-creds",
      owner,
      standardInput: "pipe",
      workingDirectory: "/",
      ...override,
    });

    it.each([
      ["the version probe", VERSION],
      ["an encrypt with the host key", ENCRYPT],
      ["a decrypt", DECRYPT],
    ] as const)("admits %s", (_name, arguments_) => {
      expect(validateProcessLaunch(creds(arguments_))).toBeUndefined();
    });

    it.each([
      ["no arguments", []],
      ["a version with a flag", ["--version", "--user"]],
      [
        "an encrypt for the system",
        ["--system", NAME, "--with-key=host", "encrypt", "-", "-"],
      ],
      [
        "an encrypt without --user",
        [NAME, "--with-key=host", "encrypt", "-", "-"],
      ],
      [
        "an encrypt under another name",
        ["--user", "--name=other", "--with-key=host", "encrypt", "-", "-"],
      ],
      [
        "an encrypt without a name",
        ["--user", "--with-key=host", "encrypt", "-", "-"],
      ],
      [
        "an encrypt with the TPM key",
        ["--user", NAME, "--with-key=tpm2", "encrypt", "-", "-"],
      ],
      [
        "an encrypt with host and TPM keys",
        ["--user", NAME, "--with-key=host+tpm2", "encrypt", "-", "-"],
      ],
      [
        "an encrypt without a key choice",
        ["--user", NAME, "encrypt", "-", "-"],
      ],
      [
        "an encrypt that writes a file",
        ["--user", NAME, "--with-key=host", "encrypt", "-", "/tmp/out"],
      ],
      [
        "an encrypt that reads a file",
        ["--user", NAME, "--with-key=host", "encrypt", "/etc/shadow", "-"],
      ],
      [
        "an encrypt with an extra flag",
        [
          "--user",
          NAME,
          "--with-key=host",
          "--timestamp=0",
          "encrypt",
          "-",
          "-",
        ],
      ],
      [
        "a decrypt that pins a key",
        ["--user", NAME, "--with-key=host", "decrypt", "-", "-"],
      ],
      ["a decrypt without --user", [NAME, "decrypt", "-", "-"]],
      [
        "a decrypt that writes a file",
        ["--user", NAME, "decrypt", "-", "/tmp/out"],
      ],
      ["a decrypt that skips the name check", ["--user", "decrypt", "-", "-"]],
      ["another verb", ["--user", NAME, "cat", "-"]],
      ["the Keychain's -i", ["-i"]],
      [
        "reordered flags",
        [NAME, "--user", "--with-key=host", "encrypt", "-", "-"],
      ],
    ] as const)("refuses %s", (_name, arguments_) => {
      expectInvalidRequest(creds(arguments_));
    });

    it.each([
      [
        "another command identity",
        { owner: { ...owner, commandId: "command_secret_store" } },
      ],
      ["a bound owner", { owner: { ...owner, sessionId: "session_forged" } }],
      ["an environment entry", { environment: { ["LANG"]: "C" } }],
      ["a closed input", { standardInput: "ignore" }],
      ["another working directory", { workingDirectory: "/tmp" }],
    ] as const)("refuses %s", (_name, override) => {
      expectInvalidRequest(creds(ENCRYPT, override));
    });

    it("keeps each tool to its own argument lists", () => {
      expectInvalidRequest(creds(ENCRYPT, { executable: "/usr/bin/security" }));
      expectInvalidRequest({
        ...creds(["-i"]),
        executable: "/usr/bin/systemd-creds",
      });
      expect(
        validateProcessLaunch({
          ...creds(["-i"]),
          executable: "/usr/bin/security",
        }),
      ).toBeUndefined();
    });
  });

  it("rejects unbounded environment authority", () => {
    const environment = Object.fromEntries(
      Array.from(
        { length: processResourcePolicy.maximumEnvironmentEntries + 1 },
        (_, index) => [`KEY_${String(index)}`, "value"],
      ),
    );
    expectInvalid({ environment });
    expectInvalid({ environment: { ["INVALID-NAME"]: "value" } });
    expectInvalid({ environment: { ["VALID_NAME"]: "value\0suffix" } });
  });

  it("rejects invalid paths and argument edge cases", () => {
    expectInvalid({ executable: "relative/node" });
    expectInvalid({ workingDirectory: "relative/repository" });
    expectInvalid({ arguments_: ["valid", "invalid\0argument"] });
    expectInvalid({
      arguments_: Array.from(
        { length: processResourcePolicy.maximumArguments + 1 },
        () => "argument",
      ),
    });
  });

  it("admits execution commands only with exact repository authority", () => {
    const repositoryAuthority = {
      gitCommonDevice: "1",
      gitCommonDirectory: "/private/tmp/repository/.git",
      gitCommonInode: "3",
      rootDevice: "1",
      rootInode: "2",
      rootPath: "/private/tmp/repository",
    };
    const execution = {
      ...request(),
      owner: {
        commandId: "command_execution",
        kind: "execution-command" as const,
        workspaceId: "workspace_01",
      },
      repositoryAuthority,
    };
    expect(validateProcessLaunch(execution)).toBeUndefined();
    expectInvalid({ owner: execution.owner });
    expectInvalid({
      owner: execution.owner,
      repositoryAuthority: { ...repositoryAuthority, rootPath: "/tmp/other" },
    });
    expectInvalid({
      owner: { ...execution.owner, sessionId: "session_forged" },
      repositoryAuthority,
    });
  });

  it("rejects invalid resource, stream, and owner bounds", () => {
    expectInvalid({
      limits: { ...request().limits, maximumProcessCount: 0 },
    });
    expectInvalid({
      limits: {
        ...request().limits,
        maximumMemoryBytes: processResourcePolicy.maximumMemoryBytes + 1,
      },
    });
    expectInvalid({
      streamLimits: {
        ...request().streamLimits,
        maximumPendingOutputBytes:
          processResourcePolicy.maximumPendingOutputBytes + 1,
      },
    });
    expectInvalid({
      owner: {
        kind: "git-inspection",
        workspaceId: "é".repeat(processResourcePolicy.maximumIdentifierBytes),
      },
    });
  });
});

const ROOT = "/private/tmp/repository";
const GIT = "/private/tmp/repository/.git";
const AUTHORITY = {
  gitCommonDevice: "1",
  gitCommonDirectory: GIT,
  gitCommonInode: "3",
  rootDevice: "1",
  rootInode: "2",
  rootPath: ROOT,
};

/** The argument vector a contained script runs under, with one part changed. */
const contained = (
  change: {
    readonly command?: readonly string[];
    readonly git?: readonly string[];
    readonly masks?: readonly string[];
    readonly root?: string;
    readonly worktree?: string;
  } = {},
): string[] => {
  const root = change.root ?? ROOT;
  return [
    ...BUBBLEWRAP_SANDBOX_FLAGS,
    ...(change.masks ?? ["--tmpfs", "/home/u", "--tmpfs", "/node/tmp"]),
    change.worktree ?? "--bind",
    root,
    root,
    ...(change.git ?? ["--ro-bind", GIT, GIT]),
    "--chdir",
    root,
    "--",
    ...(change.command ?? ["/bin/sh", "setup.sh"]),
  ];
};

/** A Project command that runs bubblewrap at its one path in bubblewrap's own sandbox. */
const sandboxed = (arguments_: readonly string[]) => ({
  ...request(),
  arguments_,
  executable: BUBBLEWRAP_PATH,
  filesystem: "vendor-sandbox" as const,
  owner: {
    commandId: "command_setup",
    kind: "execution-command" as const,
    workspaceId: "workspace_01",
  },
  repositoryAuthority: AUTHORITY,
});

const worker = (): ProcessResourceLaunchRequest => ({
  ...request(),
  owner: {
    commandId: "command_01",
    kind: "claude-code-session",
    sessionId: "session_01",
    workspaceId: "workspace_01",
  },
});

describe("helper lease policy", () => {
  it("keeps the bounds the helper enforces, with the default inside them", () => {
    const header = readFileSync(
      new URL("../../../../../native/process-host/protocol.h", import.meta.url),
      "utf8",
    );
    const defined = (name: string): number =>
      Number(new RegExp(`#define ${name} (\\d+)U`).exec(header)?.[1]);
    expect({
      maximum: processResourcePolicy.helperLeaseMaximumMilliseconds,
      minimum: processResourcePolicy.helperLeaseMinimumMilliseconds,
    }).toEqual({
      maximum: defined("MAIA_LEASE_MAX_MILLISECONDS"),
      minimum: defined("MAIA_LEASE_MIN_MILLISECONDS"),
    });
    expect(
      processResourcePolicy.helperLeaseDefaultMilliseconds,
    ).toBeGreaterThanOrEqual(
      processResourcePolicy.helperLeaseMinimumMilliseconds,
    );
    expect(
      processResourcePolicy.helperLeaseDefaultMilliseconds,
    ).toBeLessThanOrEqual(processResourcePolicy.helperLeaseMaximumMilliseconds);
  });
});

/** A `#define NAME 16U` or `#define NAME (256U * 1024U)` from the host's protocol header. */
const hostDefinition = (name: string): number => {
  const header = readFileSync(
    new URL("../../../../../native/process-host/protocol.h", import.meta.url),
    "utf8",
  );
  const value = new RegExp(`^#define ${name} (.+)$`, "mu").exec(header)?.[1];
  if (value === undefined) throw new Error(`${name} is not defined`);
  return value
    .replaceAll(/[()]/gu, "")
    .split("*")
    .map((factor) => Number(/^\s*(\d+)U\s*$/u.exec(factor)?.[1]))
    .reduce((product, factor) => product * factor, 1);
};

describe("stream limit policy", () => {
  // The host refuses a launch above its own stream limits (P1-1), so the
  // Node's policy holds the same values and refuses such a launch first.
  it("holds the stream limits the process host enforces", () => {
    expect({
      dataChunk: processResourcePolicy.maximumDataChunkBytes,
      interactiveDataChunk:
        processResourcePolicy.maximumInteractiveDataChunkBytes,
      pendingInput: processResourcePolicy.maximumPendingInputBytes,
      pendingOutput: processResourcePolicy.maximumPendingOutputBytes,
      pendingOutputChunks: processResourcePolicy.maximumPendingOutputChunks,
    }).toEqual({
      dataChunk: hostDefinition("MAIA_MAX_LEGACY_DATA_BYTES"),
      interactiveDataChunk: hostDefinition("MAIA_MAX_DATA_BYTES"),
      pendingInput: hostDefinition("MAIA_MAX_PENDING_INPUT_BYTES"),
      pendingOutput: hostDefinition("MAIA_MAX_PENDING_OUTPUT_BYTES"),
      pendingOutputChunks: hostDefinition("MAIA_MAX_PENDING_OUTPUT_CHUNKS"),
    });
  });

  it("refuses pending output above the host's limit, naming the limit", () => {
    expect(
      validateProcessLaunch({
        ...request(),
        streamLimits: {
          ...request().streamLimits,
          maximumPendingOutputBytes: 1024 * 1024,
        },
      }),
    ).toMatchObject({
      code: "transport_failed",
      message:
        "The managed process pending output limit 1048576 exceeds the process host's 262144 bytes.",
    });
  });
});

describe("worker read denials", () => {
  it("keeps a Claude Code tree's exact absolute read denials in a frozen copy", () => {
    const readDenials = ["/run/user/1000/maia/abc", "/home/u/.maia/auth.json"];
    const normalized = normalizeProcessLaunch({ ...worker(), readDenials });
    expect(normalized).toMatchObject({
      request: { readDenials },
      state: "valid",
    });
    readDenials.push("/etc");
    expect(
      normalized.state === "valid" ? normalized.request.readDenials : [],
    ).toHaveLength(2);
    expect(
      validateProcessLaunch({
        ...worker(),
        readDenials: ["/tmp/maia/runtime"],
      }),
    ).toBeUndefined();
  });

  it("refuses read denials for other owners, Codex included, relative or unbounded paths and empty or long lists", () => {
    [
      { ...request(), readDenials: ["/run/user/1000/maia"] },
      {
        ...worker(),
        owner: {
          commandId: "command_01",
          kind: "codex-session" as const,
          sessionId: "session_01",
          workspaceId: "workspace_01",
        },
        readDenials: ["/run/user/1000/maia"],
      },
      { ...worker(), readDenials: ["relative/runtime"] },
      { ...worker(), readDenials: ["/"] },
      { ...worker(), readDenials: ["/run/user/1000/maia/"] },
      { ...worker(), readDenials: ["/run/user/../maia"] },
      { ...worker(), readDenials: ["/run/./maia"] },
      { ...worker(), readDenials: ["/run//maia"] },
      { ...worker(), readDenials: ["/tmp/a\nb"] },
      { ...worker(), readDenials: [] },
      {
        ...worker(),
        readDenials: Array.from(
          { length: 9 },
          (_, index) => `/d${String(index)}`,
        ),
      },
      {
        ...worker(),
        readDenials: [`/${"a".repeat(processResourcePolicy.maximumPathBytes)}`],
      },
    ].forEach((candidate) => {
      expect(validateProcessLaunch(candidate)).toMatchObject({
        code: "transport_failed",
      });
    });
  });
});

const acp = (
  darwinSeatbelt: ProcessResourceLaunchRequest["darwinSeatbelt"],
  kind: ProcessResourceLaunchRequest["owner"]["kind"] = "antigravity-session",
): ProcessResourceLaunchRequest => ({
  ...worker(),
  darwinSeatbelt,
  owner: { ...worker().owner, kind },
});

describe("an ACP tree's Seatbelt profile", () => {
  const valid = {
    parameters: {
      ["ANCESTOR_0"]: "/work",
      ["DENY_0"]: "/home/u/.ssh",
      ["ROOT_0"]: "/work/tree",
    },
    profile:
      '(version 1)\n(allow default)\n(deny file-write* (subpath (param "ROOT_0")))',
  };

  it("keeps an ACP tree's profile and path parameters in a frozen copy", () => {
    const normalized = normalizeProcessLaunch(acp(valid));
    expect(normalized).toMatchObject({
      request: { darwinSeatbelt: valid },
      state: "valid",
    });
    expect(
      normalized.state === "valid" &&
        Object.isFrozen(normalized.request.darwinSeatbelt),
    ).toBe(true);
  });

  it("refuses it for other owners, without a worktree root, with unknown keys, or with a path a parameter cannot hold", () => {
    const withParameters = (parameters: Record<string, string>) =>
      acp({ ...valid, parameters: { ...valid.parameters, ...parameters } });
    [
      acp(valid, "claude-code-session"),
      acp({ ...valid, parameters: { ["DENY_0"]: "/home/u/.ssh" } }),
      acp({ ...valid, profile: "" }),
      acp({ ...valid, profile: "x".repeat(16 * 1024 + 1) }),
      withParameters({ ["HOME"]: "/home/u" }),
      withParameters({ ["ROOT_1"]: "relative/tree" }),
      withParameters({ ["ROOT_1"]: "/" }),
      withParameters({ ["ROOT_1"]: "/work/tree/" }),
      withParameters({ ["ROOT_1"]: "/work/../tree" }),
      withParameters({ ["ROOT_1"]: "/work/a\nb" }),
    ].forEach((candidate) => {
      expect(validateProcessLaunch(candidate)).toMatchObject({
        code: "transport_failed",
      });
    });
  });
});

const terminalRequest = (
  override: Partial<ProcessResourceLaunchRequest> = {},
): ProcessResourceLaunchRequest => ({
  arguments_: ["-l"],
  environment: {
    ["COLORTERM"]: "truecolor",
    ["HOME"]: "/home/test",
    ["LANG"]: "C",
    ["LOGNAME"]: "test",
    ["PATH"]: TERMINAL_PATH,
    ["SHELL"]: "/usr/bin/bash",
    ["TERM"]: "xterm-256color",
    ["USER"]: "test",
  },
  executable: "/usr/bin/bash",
  interactiveTerminal: {
    columns: 80,
    generation: 1,
    nativeOperationSequence: 1,
    rows: 24,
    terminalId: "terminal_01",
  },
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 60_000,
  },
  owner: {
    commandId: "command_01",
    kind: "interactive-terminal",
    terminalId: "terminal_01",
    workspaceId: "workspace_01",
  },
  repositoryAuthority: {
    gitCommonDevice: "1",
    gitCommonDirectory: "/tmp/repository/.git",
    gitCommonInode: "2",
    rootDevice: "1",
    rootInode: "3",
    rootPath: "/tmp/repository",
  },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 32 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "/tmp/repository",
  ...override,
});

const programArguments = (name: string, ...argv: string[]) => [
  "-l",
  "-i",
  "-c",
  'exec "$0" "$@"',
  name,
  ...argv,
];

describe("interactive Terminal launch policy", () => {
  it("admits a listed login shell alone or running a listed program", () => {
    expect(validateProcessLaunch(terminalRequest())).toBeUndefined();
    expect(
      validateProcessLaunch(
        terminalRequest({
          arguments_: programArguments("claude", "--resume", "a b"),
        }),
      ),
    ).toBeUndefined();
    expect(
      validateProcessLaunch(
        terminalRequest({
          environment: {
            ...terminalRequest().environment,
            ["SHELL"]: "/bin/zsh",
          },
          executable: "/bin/zsh",
        }),
      ),
    ).toBeUndefined();
  });

  it("admits the largest program argv the protocol accepts", () => {
    const argv = Array.from({ length: MAX_TERMINAL_PROGRAM_ARGUMENTS }, () =>
      "é".repeat(MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES / 2),
    );
    expect(
      validateProcessLaunch(
        terminalRequest({ arguments_: programArguments("codex", ...argv) }),
      ),
    ).toBeUndefined();
  });

  it("admits the pane flag with its one value", () => {
    expect(
      validateProcessLaunch(
        terminalRequest({
          environment: {
            ...terminalRequest().environment,
            ["MAIA_TERMINAL_PANE"]: "1",
          },
        }),
      ),
    ).toBeUndefined();
  });

  it.each([
    ["an unlisted shell", { executable: "/bin/sh" }],
    [
      "a pane flag with another value",
      {
        environment: {
          ...terminalRequest().environment,
          ["MAIA_TERMINAL_PANE"]: "0",
        },
      },
    ],
    [
      "SHELL naming another shell",
      {
        environment: {
          ...terminalRequest().environment,
          ["SHELL"]: "/bin/zsh",
        },
      },
    ],
    ["an unlisted program", { arguments_: programArguments("vim") }],
    ["a program by path", { arguments_: programArguments("/usr/bin/codex") }],
    [
      "shell text instead of exec",
      {
        arguments_: ["-l", "-i", "-c", "codex; id", "codex"],
      },
    ],
    ["a non-login shell", { arguments_: ["-i"] }],
    [
      "no program after the script",
      {
        arguments_: ["-l", "-i", "-c", 'exec "$0" "$@"'],
      },
    ],
    ["a NUL in an argument", { arguments_: programArguments("codex", "a\0b") }],
    [
      "too many arguments",
      {
        arguments_: programArguments(
          "codex",
          ...Array.from({ length: 33 }, () => "x"),
        ),
      },
    ],
  ] as const)("refuses %s", (_name, override) => {
    expectInvalidRequest(terminalRequest(override));
  });
});

describe("vendor sandbox mode", () => {
  it("keeps a coding Claude Code tree's vendor-sandbox mode", () => {
    expect(
      normalizeProcessLaunch({ ...worker(), filesystem: "vendor-sandbox" }),
    ).toMatchObject({
      request: { filesystem: "vendor-sandbox" },
      state: "valid",
    });
  });

  it("keeps the mode for a Project command that is bubblewrap at its one path, and for no other Project command", () => {
    const sandboxed = {
      ...request(),
      arguments_: contained(),
      executable: BUBBLEWRAP_PATH,
      filesystem: "vendor-sandbox" as const,
      owner: {
        commandId: "command_setup",
        kind: "execution-command" as const,
        workspaceId: "workspace_01",
      },
      repositoryAuthority: {
        gitCommonDevice: "1",
        gitCommonDirectory: "/private/tmp/repository/.git",
        gitCommonInode: "3",
        rootDevice: "1",
        rootInode: "2",
        rootPath: "/private/tmp/repository",
      },
    };
    expect(normalizeProcessLaunch(sandboxed)).toMatchObject({
      request: { executable: BUBBLEWRAP_PATH, filesystem: "vendor-sandbox" },
      state: "valid",
    });
    [
      { ...sandboxed, executable: "/bin/sh" },
      { ...sandboxed, executable: "/usr/local/bin/bwrap" },
      { ...sandboxed, readDenials: ["/run/user/1000/maia"] },
      {
        ...request(),
        executable: BUBBLEWRAP_PATH,
        filesystem: "vendor-sandbox",
      },
    ].forEach((candidate) => {
      expect(
        normalizeProcessLaunch(candidate as ProcessResourceLaunchRequest),
      ).toMatchObject({ state: "invalid" });
    });
  });

  it("keeps the mode only for the argument vector a contained script runs under", () => {
    [
      contained(),
      contained({ git: ["--tmpfs", GIT, "--remount-ro", GIT] }),
      contained({ masks: [], worktree: "--ro-bind" }),
    ].forEach((arguments_) => {
      expect(normalizeProcessLaunch(sandboxed(arguments_)).state).toBe("valid");
    });
    [
      // The whole file system writable: the escape the pinned flags rule out.
      ["--bind", "/", "/", "sh", "-c", "touch /etc/escape"],
      [...BUBBLEWRAP_SANDBOX_FLAGS, "--bind", "/", "/", "--", "/bin/sh"],
      contained({ masks: ["--tmpfs", "/home/u", "--bind", "/", "/"] }),
      contained({ masks: ["--tmpfs", "/"] }),
      contained({ worktree: "--bind-try" }),
      contained({ root: "/private/tmp/other" }),
      contained({ git: ["--bind", GIT, GIT] }),
      contained({ git: [] }),
      contained({ command: [] }),
      contained().filter((argument) => argument !== "--unshare-cgroup"),
      contained().slice(1),
    ].forEach((arguments_) => {
      expect(
        normalizeProcessLaunch(sandboxed(arguments_)),
        arguments_.join(" "),
      ).toMatchObject({ state: "invalid" });
    });
    // Without the mode the same vector is an ordinary Project command; the vouch policy decides.
    expect(
      normalizeProcessLaunch({
        ...sandboxed(["--bind", "/", "/", "sh"]),
        filesystem: undefined,
      }).state,
    ).toBe("valid");
  });

  it("refuses the mode for other owners, with read denials or by another name", () => {
    [
      { ...request(), filesystem: "vendor-sandbox" },
      {
        ...worker(),
        filesystem: "vendor-sandbox",
        readDenials: ["/run/user/1000/maia"],
      },
      { ...worker(), filesystem: "landlock" },
    ].forEach((candidate) => {
      expect(
        normalizeProcessLaunch(candidate as ProcessResourceLaunchRequest),
      ).toMatchObject({ state: "invalid" });
    });
  });
});
