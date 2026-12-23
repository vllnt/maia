import { execFile, spawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";

import * as Schema from "effect/Schema";

/**
 * Each multiplexer is a JSON file of command templates that one driver runs:
 * reference-terminal-multiplexer.json and screen.json here, and a person's
 * adapter kept outside the repository. docs/contributing/benchmarks.mdx
 * describes the format. A file names its program once, in `executables`;
 * its templates start it through `{executable}`. The reference's file names
 * none: its `{reference}` comes from `MAIA_TERMINAL_REFERENCE`.
 */

/**
 * @typedef {Readonly<{
 *   columns: number;
 *   environment: Readonly<Record<string, string>>;
 *   id: string;
 *   rows: number;
 *   scrollback: number;
 *   shell: string;
 *   state: string;
 * }>} Setup
 */
/**
 * @typedef {Readonly<{
 *   addPanes: (count: number, visible: boolean) => Promise<ReadonlyArray<string>>;
 *   attach: ReadonlyArray<string>;
 *   environment: Readonly<Record<string, string>>;
 *   executables: ReadonlyArray<string>;
 *   firstPane: string;
 *   run: (pane: string, line: string) => Promise<void>;
 *   stop: () => Promise<void>;
 * }>} ToolSession
 */
/** @typedef {Readonly<{ external: boolean; name: string; open: (setup: Setup) => Promise<ToolSession> }>} Tool */
/** @typedef {Readonly<{ cwd: string; environment: Readonly<Record<string, string>> }>} Where */
/** @typedef {Readonly<{ capture?: Readonly<Record<string, string>>; command: ReadonlyArray<string>; pane?: string }>} Step */
/**
 * @typedef {Readonly<{
 *   attach: ReadonlyArray<string>;
 *   environment?: Readonly<Record<string, string>>;
 *   executables: ReadonlyArray<string>;
 *   files?: Readonly<Record<string, string>>;
 *   hiddenPane: Step;
 *   name: string;
 *   open: Step;
 *   ready?: ReadonlyArray<string>;
 *   run: ReadonlyArray<string>;
 *   server?: ReadonlyArray<string>;
 *   stop: ReadonlyArray<ReadonlyArray<string>>;
 *   visiblePane: Step;
 * }>} Adapter
 */
/** @typedef {(entry: Step, extra?: Readonly<Record<string, string>>) => Promise<string>} RunStep */

const execFileAsync = promisify(execFile);

const argv = Schema.NonEmptyArray(Schema.String);
const values = Schema.Record(Schema.String, Schema.String);
const step = Schema.Struct({
  capture: Schema.optionalKey(values),
  command: argv,
  pane: Schema.optionalKey(Schema.String),
});
const adapterSchema = Schema.Struct({
  attach: argv,
  environment: Schema.optionalKey(values),
  executables: argv,
  files: Schema.optionalKey(values),
  hiddenPane: step,
  name: Schema.String.check(Schema.isMinLength(1)),
  open: step,
  ready: Schema.optionalKey(argv),
  run: argv,
  server: Schema.optionalKey(argv),
  stop: Schema.Array(argv),
  visiblePane: step,
});

/** Runs one control command and returns its output. @param {ReadonlyArray<string>} argv @param {Where} where */
export const command = async ([file = "", ...arguments_], where) => {
  try {
    const { stdout } = await execFileAsync(file, arguments_, {
      cwd: where.cwd,
      encoding: "utf8",
      env: where.environment,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15_000,
    });
    return stdout;
  } catch (error) {
    const stderr =
      error instanceof Error ? String(Reflect.get(error, "stderr") ?? "") : "";
    throw new Error(
      `${basename(file)} ${arguments_.slice(0, 4).join(" ")} failed: ${stderr.trim().split("\n").at(-1) ?? "no output"}`,
      { cause: error },
    );
  }
};

/**
 * Runs `task` on each item, one after another.
 * @template I, T @param {ReadonlyArray<I>} items @param {(item: I, index: number) => Promise<T>} task
 * @returns {Promise<ReadonlyArray<T>>}
 */
export const inOrder = (items, task) =>
  items.reduce(
    /** @param {Promise<ReadonlyArray<T>>} previous @param {I} item */
    (previous, item) =>
      previous.then(async (results) => [
        ...results,
        await task(item, results.length),
      ]),
    Promise.resolve(/** @type {ReadonlyArray<T>} */ ([])),
  );

/** 0 to count - 1. @param {number} count */
export const indexes = (count) =>
  Array.from({ length: count }, (_, index) => index);

/** The real path of `name`: a path, or a name found on `path`. @param {string} name @param {string} path */
export const findExecutable = (name, path) => {
  const candidates = name.includes("/")
    ? [name]
    : path
        .split(delimiter)
        .filter((directory) => directory !== "")
        .map((directory) => join(directory, name));
  const found = candidates.find((candidate) => {
    try {
      accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (found === undefined) throw new Error(`${name} is not installed.`);
  return realpathSync(found);
};

/** The variable that names the reference multiplexer's program, which the repository never names. */
export const referenceVariable = "MAIA_TERMINAL_REFERENCE";

/**
 * An `executables` entry with `{reference}` filled from `referenceVariable`.
 * @param {string} name @param {Readonly<Record<string, string | undefined>>} environment
 */
export const programName = (name, environment) => {
  const program = fill(
    name,
    new Map([["reference", environment[referenceVariable] ?? ""]]),
  );
  if (program === "") {
    throw new Error(
      `${referenceVariable} names no program: set it to the reference terminal multiplexer's name or path.`,
    );
  }
  return program;
};

/** Checks a tool description. @param {unknown} input @returns {Adapter} */
export const decodeAdapter = (input) =>
  Schema.decodeUnknownSync(adapterSchema)(input, {
    errors: "all",
    onExcessProperty: "error",
  });

/** Fills a template's placeholders. @param {string} template @param {ReadonlyMap<string, string>} known */
export const fill = (template, known) =>
  template.replaceAll(/\{([a-z]+)\}/gu, (_, key) => {
    const value = known.get(String(key));
    if (value === undefined) throw new Error(`No value for {${String(key)}}.`);
    return value;
  });

/** The value at a dotted path of a step's JSON output, or the whole output for "". @param {string} output @param {string} path */
export const captureValue = (output, path) => {
  if (path === "") return output.trim();
  /** @type {unknown} */
  const value = path
    .split(".")
    .reduce(
      (current, key) =>
        typeof current === "object" && current !== null
          ? Reflect.get(current, key)
          : undefined,
      /** @type {unknown} */ (JSON.parse(output)),
    );
  if (typeof value !== "string" && typeof value !== "number")
    throw new Error(`The output has no value at ${path}.`);
  return String(value);
};

/** Retries `probe` until it succeeds or the deadline passes. @param {() => Promise<unknown>} probe @param {number} deadline */
const poll = async (probe, deadline) => {
  try {
    await probe();
  } catch (error) {
    if (performance.now() > deadline) throw error;
    await sleep(100);
    await poll(probe, deadline);
  }
};

/** The values every template can use, and the files the tool asks for. @param {Adapter} adapter @param {Setup} setup */
const prepareState = (adapter, setup) => {
  const known = new Map(
    Object.entries({
      columns: String(setup.columns),
      rows: String(setup.rows),
      scrollback: String(setup.scrollback),
      session: `maia-bench-${setup.id}`,
      shell: setup.shell,
      state: setup.state,
    }),
  );
  Object.entries(adapter.files ?? {}).forEach(([path, content]) => {
    const target = join(setup.state, path);
    if (relative(setup.state, target).startsWith(".."))
      throw new Error(`The tool's file ${path} leaves the state directory.`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, fill(content, known));
  });
  const variables = Object.entries(adapter.environment ?? {}).map(
    ([key, value]) => [key, fill(value, known)],
  );
  /** @type {Readonly<Record<string, string>>} */
  const environment = {
    ...setup.environment,
    ...Object.fromEntries(variables),
  };
  return { environment, known };
};

/**
 * Runs a step with the known values and `extra`, records what it captured,
 * and returns the current pane.
 * @param {Map<string, string>} known @param {Where} where @returns {RunStep}
 */
const stepRunner =
  (known, where) =>
  async (entry, extra = {}) => {
    const scope = new Map([...known, ...Object.entries(extra)]);
    const filled = entry.command.map((template) => fill(template, scope));
    const output = await command(filled, where);
    Object.entries(entry.capture ?? {}).forEach(([key, path]) => {
      known.set(key, captureValue(output, path));
    });
    if (entry.pane !== undefined) known.set("pane", fill(entry.pane, scope));
    return known.get("pane") ?? "";
  };

/**
 * Visible panes split breadth first, so they stay about the same size;
 * `{index}` counts the panes added so far.
 * @param {Adapter} adapter @param {string} firstPane @param {RunStep} runStep
 * @returns {ToolSession["addPanes"]}
 */
const adapterPanes = (adapter, firstPane, runStep) => {
  /** @type {Array<Readonly<{ depth: number; pane: string }>>} */
  const targets = [{ depth: 0, pane: firstPane }];
  let added = 0;
  /** @param {boolean} visible */
  const add = async (visible) => {
    added += 1;
    const index = String(added);
    if (!visible) return runStep(adapter.hiddenPane, { index });
    const target = targets.shift() ?? { depth: 0, pane: firstPane };
    const direction = target.depth % 2 === 0 ? "right" : "down";
    const pane = await runStep(adapter.visiblePane, {
      direction,
      index,
      target: target.pane,
    });
    const depth = target.depth + 1;
    targets.push({ depth, pane: target.pane }, { depth, pane });
    return pane;
  };
  return (count, visible) => inOrder(indexes(count), () => add(visible));
};

/**
 * Starts the tool's server, if it has one, and waits until it answers.
 * @param {Adapter} adapter @param {ReadonlyMap<string, string>} known @param {Where} where
 */
const startServer = async (adapter, known, where) => {
  const [file = "", ...arguments_] = (adapter.server ?? []).map((template) =>
    fill(template, known),
  );
  const server =
    file === ""
      ? undefined
      : spawn(file, arguments_, {
          cwd: where.cwd,
          env: where.environment,
          stdio: "ignore",
        });
  const ready = (adapter.ready ?? []).map((template) => fill(template, known));
  if (ready.length > 0)
    await poll(() => command(ready, where), performance.now() + 15_000);
  return server;
};

/** @param {Adapter} adapter @param {Setup} setup @returns {Promise<ToolSession>} */
const openAdapter = async (adapter, setup) => {
  const { environment, known } = prepareState(adapter, setup);
  const executables = adapter.executables.map((name) =>
    findExecutable(programName(name, process.env), environment.PATH ?? ""),
  );
  known.set("executable", executables[0] ?? "");
  const where = { cwd: setup.state, environment };
  const runStep = stepRunner(known, where);
  const server = await startServer(adapter, known, where);
  const firstPane = await runStep(adapter.open);
  return {
    addPanes: adapterPanes(adapter, firstPane, runStep),
    attach: adapter.attach.map((template) => fill(template, known)),
    environment,
    executables,
    firstPane,
    run: async (pane, line) => {
      await runStep({ command: adapter.run }, { line, pane });
    },
    stop: async () => {
      await inOrder(adapter.stop, (entry) => runStep({ command: entry }));
      server?.kill("SIGTERM");
    },
  };
};

/** The tool a JSON file describes. @param {string} path @param {boolean} external @returns {Tool} */
export const loadTool = (path, external) => {
  const adapter = decodeAdapter(JSON.parse(readFileSync(path, "utf8")));
  return {
    external,
    name: adapter.name,
    open: (setup) => openAdapter(adapter, setup),
  };
};

/** The reference terminal multiplexer and GNU screen, from the JSON files beside this module. */
export const builtInTools = () =>
  ["reference-terminal-multiplexer", "screen"].map((name) =>
    loadTool(fileURLToPath(new URL(`${name}.json`, import.meta.url)), false),
  );
