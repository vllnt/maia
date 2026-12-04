import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

/**
 * Fake `claude` and `codex` executables in a temporary HOME. Each prints what
 * the real CLI prints for its state, records its environment and arguments
 * under `<root>/records`, and writes its process id there before it hangs.
 * Each calls its tools by absolute path, so a PATH may hold the fakes alone.
 */
export type FakeState = "hang" | "signed-in" | "signed-out";

/**
 * How a fake `codex debug prompt-input` treats Maia's worker keys: drops the
 * Skills list and multi-agent text, ignores the keys, rejects them, exits
 * 137 as a launcher reports a killed render, or renders nothing either way.
 */
export type FakePrompt = "blank" | "honors" | "ignores" | "killed" | "rejects";

export type VendorFakes = {
  readonly bin: string;
  readonly home: string;
  readonly records: string;
  readonly root: string;
  /** The system directory detection searches, in place of the host's; empty until a fake lands there. */
  readonly system: string;
};

const claudeStatus = (state: FakeState): string =>
  state === "signed-in"
    ? `printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"person@example.com","orgId":"org_secret"}'; exit 0`
    : `printf '%s\\n' '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}'; exit 1`;

const codexStatus = (state: FakeState): string =>
  state === "signed-in"
    ? "printf 'Logged in using ChatGPT\\n' >&2; exit 0"
    : "printf 'Not logged in\\n' >&2; exit 1";

/** The control render lists the Skills in `$CODEX_HOME/skills`, as Codex does. */
const FULL_RENDER = [
  `  printf '%s\\n' '<skills_instructions>' '<multi_agent_role>'`,
  `  /bin/ls "$CODEX_HOME/skills"; exit 0`,
];

/** Lines run for the worker render alone, the one carrying Maia's keys. */
const worker = (lines: readonly string[]) => [
  `  case "$*" in *skills.include_instructions=false*)`,
  ...lines.map((line) => `  ${line}`),
  "  esac",
];

const promptRender = (prompt: FakePrompt, record: string): string[] => {
  const body: Record<FakePrompt, readonly string[]> = {
    blank: ["  printf '[]\\n'; exit 0"],
    honors: [...worker(["printf '[]\\n'; exit 0;;"]), ...FULL_RENDER],
    ignores: FULL_RENDER,
    killed: [...worker(["exit 137;;"]), ...FULL_RENDER],
    rejects: [
      ...worker(["printf 'unknown key\\n' >&2; exit 1;;"]),
      ...FULL_RENDER,
    ],
  };
  return [
    `if [ "$1 $2" = "debug prompt-input" ]; then`,
    `  /usr/bin/env > '${record}.prompt.'"$(/usr/bin/basename "$HOME")"'.env'`,
    `  printf '%s\\n' "$PWD" > '${record}.prompt.'"$(/usr/bin/basename "$HOME")"'.cwd'`,
    ...body[prompt],
    "fi",
  ];
};

const script = (input: {
  readonly name: "claude" | "codex";
  readonly prompt: FakePrompt;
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
    `/usr/bin/env > '${record}.'"$1"'.env'`,
    `printf '%s\\n' "$*" >> '${record}.arguments'`,
    `if [ "$1" = "--version" ]; then printf '%s\\n' '${input.version}'; exit 0; fi`,
    ...(input.name === "codex" ? promptRender(input.prompt, record) : []),
    `if [ "$*" = ${statusArguments} ]; then`,
    input.state === "hang"
      ? `  printf '%s\\n' "$$" > '${record}.pid'; /bin/sleep 30; exit 0`
      : `  ${status}`,
    "fi",
    "exit 64",
    "",
  ].join("\n");
};

export type FakeOptions = {
  readonly directory?: string;
  /** For Codex; `honors` when absent. */
  readonly prompt?: FakePrompt;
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
        prompt: options.prompt ?? "honors",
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
      system: join(root, "system"),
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
