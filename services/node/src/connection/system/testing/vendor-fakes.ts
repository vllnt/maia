import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

/**
 * Fake `claude` and `codex` executables in a temporary HOME. Each prints what
 * the real CLI prints for its state, records its environment and arguments
 * under `<root>/records`, and writes its process id there before it hangs.
 */
export type FakeState = "hang" | "signed-in" | "signed-out";

export type VendorFakes = {
  readonly bin: string;
  readonly home: string;
  readonly records: string;
  readonly root: string;
};

const claudeStatus = (state: FakeState): string =>
  state === "signed-in"
    ? `printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"person@example.com","orgId":"org_secret"}'; exit 0`
    : `printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1`;

const codexStatus = (state: FakeState): string =>
  state === "signed-in"
    ? "printf 'Logged in using ChatGPT\\n' >&2; exit 0"
    : "printf 'Not logged in\\n' >&2; exit 1";

const script = (input: {
  readonly name: "claude" | "codex";
  readonly records: string;
  readonly state: FakeState;
  readonly version: string;
}): string => {
  const record = join(input.records, input.name);
  const status =
    input.name === "claude"
      ? claudeStatus(input.state)
      : codexStatus(input.state);
  const statusArguments =
    input.name === "claude" ? '"auth status --json"' : '"login status"';
  return [
    "#!/bin/sh",
    `env > '${record}.'"$1"'.env'`,
    `printf '%s\\n' "$*" >> '${record}.arguments'`,
    `if [ "$1" = "--version" ]; then printf '%s\\n' '${input.version}'; exit 0; fi`,
    `if [ "$*" = ${statusArguments} ]; then`,
    input.state === "hang"
      ? `  printf '%s\\n' "$$" > '${record}.pid'; sleep 30; exit 0`
      : `  ${status}`,
    "fi",
    "exit 64",
    "",
  ].join("\n");
};

export type FakeOptions = {
  readonly directory?: string;
  readonly state: FakeState;
  readonly version?: string;
};

export const writeFake = (
  fakes: VendorFakes,
  name: "claude" | "codex",
  options: FakeOptions,
) =>
  Effect.promise(async () => {
    const directory = options.directory ?? fakes.bin;
    await mkdir(directory, { recursive: true });
    const path = join(directory, name);
    await writeFile(
      path,
      script({
        name,
        records: fakes.records,
        state: options.state,
        version:
          options.version ??
          (name === "claude" ? "2.1.287 (Claude Code)" : "codex-cli 0.160.0"),
      }),
    );
    await chmod(path, 0o755);
    return path;
  });

export const writeHomeFile = (
  fakes: VendorFakes,
  path: readonly string[],
  text: string,
) =>
  Effect.promise(async () => {
    const file = join(fakes.home, ...path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, text);
  });

/** A scoped temporary root with an empty `bin`, `home` and `records`. */
export const vendorFakes = Effect.acquireRelease(
  Effect.promise(async (): Promise<VendorFakes> => {
    const root = await mkdtemp(join(tmpdir(), "maia-vendor-cli-"));
    const fakes = {
      bin: join(root, "bin"),
      home: join(root, "home"),
      records: join(root, "records"),
      root,
    };
    await Promise.all(
      [fakes.bin, fakes.home, fakes.records].map((directory) =>
        mkdir(directory, { recursive: true }),
      ),
    );
    return fakes;
  }),
  (fakes) =>
    Effect.promise(() => rm(fakes.root, { force: true, recursive: true })),
);
