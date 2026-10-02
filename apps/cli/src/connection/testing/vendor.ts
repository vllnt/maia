import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

/** What a fake vendor CLI saw: its arguments and the two account variables. */
export type VendorRun = {
  readonly arguments_: string;
  readonly claudeConfigDirectory: string;
  readonly codexHome: string;
  readonly command: string;
};

/** What a fake vendor CLI records for an account variable it did not inherit. */
export const UNSET_VARIABLE = "<unset>";

/**
 * A POSIX shell vendor CLI that records what it saw, then exits with
 * MAIA_FAKE_VENDOR_EXIT, or ends by SIGTERM when that is `signal`.
 */
const script = (command: string) =>
  [
    "#!/bin/sh",
    `printf '%s\\n' '${command}' "$*" "\${CODEX_HOME-${UNSET_VARIABLE}}" "\${CLAUDE_CONFIG_DIR-${UNSET_VARIABLE}}" > "$MAIA_FAKE_VENDOR_OUT"`,
    'if [ "$MAIA_FAKE_VENDOR_EXIT" = signal ]; then kill -TERM $$; fi',
    'exit "${MAIA_FAKE_VENDOR_EXIT:-0}"',
    "",
  ].join("\n");

type FakeVendors = {
  /** What the last vendor CLI saw. */
  readonly lastRun: () => Promise<VendorRun>;
  /** Sets the exit of the next vendor CLI run: a code or `signal`. */
  readonly setExit: (exit: string) => void;
};

const parseRun = (text: string): VendorRun => {
  const [
    command = "",
    arguments_ = "",
    codexHome = "",
    claudeConfigDirectory = "",
  ] = text.split("\n");
  return { arguments_, claudeConfigDirectory, codexHome, command };
};

const VARIABLES = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "MAIA_FAKE_VENDOR_EXIT",
  "MAIA_FAKE_VENDOR_OUT",
  "PATH",
] as const;

/** The account variables this process passes on to a vendor CLI. */
type InheritedAccounts = {
  readonly claudeConfigDirectory: string;
  readonly codexHome: string;
};

/** A directory holding the fake `codex` and `claude` CLIs. */
const writeVendors = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "maia-vendor-"));
  await Promise.all(
    ["codex", "claude"].map(async (command) => {
      const path = join(directory, command);
      await writeFile(path, script(command));
      await chmod(path, 0o755);
    }),
  );
  return directory;
};

/**
 * Runs `use` with fake `codex` and `claude` CLIs first on PATH and the
 * account variables set as `inherited`, as the vendor sign-in inherits this
 * process's environment; restores the environment afterwards.
 */
export const withFakeVendors = async (
  inherited: InheritedAccounts,
  use: (vendors: FakeVendors) => Promise<void>,
): Promise<void> => {
  const directory = await writeVendors();
  const output = join(directory, "run.txt");
  const environment = process.env;
  const previous = new Map(VARIABLES.map((name) => [name, environment[name]]));
  environment.PATH = `${directory}:/bin:/usr/bin`;
  environment.MAIA_FAKE_VENDOR_OUT = output;
  environment.CODEX_HOME = inherited.codexHome;
  environment.CLAUDE_CONFIG_DIR = inherited.claudeConfigDirectory;
  try {
    await use({
      lastRun: async () => parseRun(await readFile(output, "utf8")),
      setExit: (exit) => {
        environment.MAIA_FAKE_VENDOR_EXIT = exit;
      },
    });
  } finally {
    previous.forEach((value, name) => {
      if (value === undefined) Reflect.deleteProperty(environment, name);
      else environment[name] = value;
    });
    await rm(directory, { force: true, recursive: true });
  }
};
