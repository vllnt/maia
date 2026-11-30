import { matchesGlob } from "node:path";

import { Effect, FileSystem, Option } from "effect";
import { PlatformError, SystemError } from "effect/PlatformError";
import { describe, expect, it } from "vitest";

import {
  inApprovedRange,
  PROC_ENVIRON_ALLOW,
  procEnvironMitigation,
} from "./proc-environ.js";

const MANAGED = "/etc/claude-code/managed-settings.json";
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
  /** Paths whose existence check, listing or read fails with a permission error. */
  readonly denied?: readonly string[];
  /** Entries of the drop-in folder; none when the folder is absent. */
  readonly dropIns?: readonly string[];
  readonly kernel?: string;
  readonly main?: boolean;
  readonly seen?: string[];
};

/** A Linux host as files: a kernel banner, an optional managed file and an optional drop-in folder. */
const host = (input: Host) =>
  FileSystem.makeNoop({
    exists: (path) => {
      input.seen?.push(path);
      return input.denied?.includes(path)
        ? Effect.fail(failure("PermissionDenied", path))
        : Effect.succeed(path === MANAGED && input.main === true);
    },
    readDirectory: (path) => {
      input.seen?.push(path);
      if (input.denied?.includes(path))
        return Effect.fail(failure("PermissionDenied", path));
      return input.dropIns === undefined
        ? Effect.fail(failure("NotFound", path))
        : Effect.succeed([...input.dropIns]);
    },
    readFileString: (path) => {
      input.seen?.push(path);
      return input.denied?.includes(path)
        ? Effect.fail(failure("PermissionDenied", path))
        : Effect.succeed(input.kernel ?? "Linux version 6.8.0 (builder)");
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

const decide = (
  input: Host & {
    readonly gatewayBaseUrl?: string;
    readonly noGateway?: boolean;
    readonly platform?: NodeJS.Platform;
    readonly version?: "absent" | Option.Option<string>;
  } = {},
) =>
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

describe("proc environment mitigation", () => {
  it("names the per-process files and skips self and thread-self", () => {
    expect(
      [
        "/proc/1/environ",
        "/proc/4242/environ",
        "/proc/self/environ",
        "/proc/thread-self/environ",
        "/proc/4242/task/4243/environ",
        "/proc/4242/cmdline",
      ].map((path) => matchesGlob(path, PROC_ENVIRON_ALLOW)),
    ).toEqual([true, true, false, false, false, false]);
  });

  it("applies on Linux to a gateway Connection, an approved version and no administrator policy", async () => {
    await expect(decide()).resolves.toBe(true);
    await expect(decide({ dropIns: [] })).resolves.toBe(true);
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
      ),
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

  it("withholds on WSL or when the kernel banner cannot be read", async () => {
    await expect(
      decide({ kernel: "Linux version 5.15 (Microsoft@Microsoft.com)" }),
    ).resolves.toBe(false);
    await expect(
      decide({ kernel: "Linux version 6.12.10-WSL2-custom (builder@host)" }),
    ).resolves.toBe(false);
    await expect(decide({ denied: ["/proc/version"] })).resolves.toBe(false);
  });

  it("withholds when any administrator file or drop-in exists, whatever it says", async () => {
    await expect(decide({ main: true })).resolves.toBe(false);
    await expect(decide({ dropIns: [".hidden.json"] })).resolves.toBe(false);
    await expect(decide({ dropIns: ["50-anything"] })).resolves.toBe(false);
  });

  it("withholds when it cannot tell whether administrator files exist", async () => {
    await expect(decide({ denied: [MANAGED] })).resolves.toBe(false);
    await expect(decide({ denied: [FOLDER] })).resolves.toBe(false);
  });
});
