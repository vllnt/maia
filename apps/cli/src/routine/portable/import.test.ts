import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after, before } from "node:test";

import type { RemoteNodeRecord, Routine } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../../index.js";
import {
  CREDENTIALS,
  PROMPT_BODY,
  ROUTINE_NAME,
  ROUTINE_PROMPT,
  type RoutineSlots,
  routineText,
} from "../../testing/routine-file.js";

const at = "2026-10-01T00:00:00.000Z";
const nextFire = "2026-10-02T05:30:00.000Z";
const actorId = "actor_local_user";
const PROJECT = "project_01";
const DIGEST = `sha256:${"b".repeat(64)}`;
const PROOF = "p".repeat(43);
const FILE = `${ROUTINE_NAME}.json`;
const IGNORED = ["engine.model", "engine.effort", "engine.timeout_s"];
const SCHEDULE = { expression: "30 7,19 * * *", timezone: "Europe/Paris" };

type Input<
  TName extends
    "confirmRoutineCreate" | "listRoutines" | "previewRoutineCreate",
> = Parameters<NonNullable<CliDependencies[TName]>>[0];

/** One call a fake Node received. */
type Call = {
  readonly input: object;
  readonly node: string;
  readonly operation: "confirm" | "list" | "preview";
};

/** How a fake Node answers: what it holds, and the code of a preview or confirm it refuses. */
type Script = {
  readonly confirmError?: { readonly code: string; readonly name?: string };
  readonly held?: readonly Routine[];
  readonly previewError?: string;
};

const routineIdOf = (name: string): string =>
  `routine_${Buffer.from(name).toString("hex").padEnd(32, "0").slice(0, 32)}`;

const routineOf = (
  { name, schedule, template }: Input<"previewRoutineCreate">,
  state: Routine["state"] = "active",
): Routine => ({
  confirmedBy: actorId,
  createdAt: at,
  id: routineIdOf(name),
  name,
  revision: "1",
  schedule,
  schemaVersion: "maia.routine/v1",
  state,
  template,
  updatedAt: at,
});

const failure = (code: string) => ({
  error: { code, message: "The Node refused.", retryable: false },
  ok: false as const,
});

/** A Node that lists what it holds, previews and confirms a create, and records each call. */
const fakeNode = (
  node: string,
  calls: Call[],
  { confirmError, held = [], previewError }: Script = {},
): Partial<CliDependencies> => ({
  confirmRoutineCreate: (input: Input<"confirmRoutineCreate">) =>
    Effect.sync(() => {
      calls.push({ input, node, operation: "confirm" });
      if (
        confirmError !== undefined &&
        (confirmError.name === undefined || confirmError.name === input.name)
      )
        return failure(confirmError.code);
      return {
        ok: true as const,
        value: {
          actorId,
          commandId: input.commandId,
          delivery: "new" as const,
          inputDigest: input.inputDigest,
          method: "routine.create.confirm" as const,
          receipt: {
            actorId,
            aggregateRevision: "1",
            commandId: input.commandId,
            createdAt: at,
            eventCursor: "4",
            method: "routine.create.confirm",
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: routineIdOf(input.name), type: "routine" },
            updatedAt: at,
          },
          routine: routineOf(input),
        },
      };
    }),
  listRoutines: (input: Input<"listRoutines">) =>
    Effect.sync(() => {
      calls.push({ input, node, operation: "list" });
      return {
        ok: true as const,
        value: {
          items: held.filter(({ state }) => state === input.state),
          method: "routine.list" as const,
        },
      };
    }),
  previewRoutineCreate: (input: Input<"previewRoutineCreate">) =>
    Effect.sync(() => {
      calls.push({ input, node, operation: "preview" });
      if (previewError !== undefined) return failure(previewError);
      return {
        ok: true as const,
        value: {
          ...input,
          actorId,
          expiresAt: "2026-10-01T00:00:30.000Z",
          inputDigest: DIGEST,
          issuedAt: at,
          method: "routine.create.preview" as const,
          nextFires: [nextFire],
          proof: PROOF,
          routineId: routineIdOf(input.name),
        },
      };
    }),
});

const record = (name: string): RemoteNodeRecord => ({
  createdAt: at,
  executors: [],
  host: `ubuntu@${name}`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: at,
});

/** This machine's Node and the registered remote Nodes, each a fake. */
const fleet = (
  local: Partial<CliDependencies>,
  remotes: readonly (readonly [string, Partial<CliDependencies>])[],
): CliDependencyResolver =>
  ((_profile, remote) =>
    remote === undefined
      ? {
          ...local,
          listRemoteNodes: () =>
            Effect.succeed({
              ok: true as const,
              value: {
                method: "node.remote.list" as const,
                nodes: remotes.map(([name]) => record(name)),
              },
            }),
        }
      : (new Map(remotes).get(remote.name) ?? {})) as CliDependencyResolver;

type Files = readonly (readonly [string, string])[];

/** Every test folder lives under one root that the file removes when it ends. */
let root = "";

before(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-routine-import-"));
});

after(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A new folder holding the files, each at its path inside the folder. */
const folder = async (files: Files): Promise<string> => {
  const directory = await mkdtemp(join(root, "case-"));
  await Promise.all(
    files.map(async ([path, text]) => {
      await mkdir(dirname(join(directory, path)), { recursive: true });
      await writeFile(join(directory, path), text);
    }),
  );
  return directory;
};

/** The routine file in `routines/` with its prompt file in the sibling `prompts/`. */
const standard = (slots: RoutineSlots = {}): Files => [
  [`routines/${FILE}`, routineText({ host: '"any"', ...slots })],
  [`prompts/${ROUTINE_NAME}.md`, PROMPT_BODY],
];

type Run = {
  readonly asked: readonly string[];
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
};

/** One invocation with no ambient input; with an `answer`, a person at the terminal gives it. */
const invoke = async (
  dependencies: CliDependencies | CliDependencyResolver,
  argv: readonly string[],
  answer?: string,
): Promise<Run> => {
  const asked: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(answer === undefined
      ? {}
      : {
          interactive: true,
          prompt: (question: string) =>
            Effect.sync(() => {
              asked.push(question);
              return answer;
            }),
        }),
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  const code = await Effect.runPromise(
    makeCli(dependencies)(argv, "0.0.0", io),
  );
  return { asked, code, stderr: stderr.join(""), stdout: stdout.join("") };
};

const importArguments = (
  directory: string,
  flags: readonly string[],
): readonly string[] => [
  "--json",
  "routine",
  "import",
  join(directory, "routines"),
  "--project",
  PROJECT,
  ...flags,
];

const callsOf = (calls: readonly Call[], operation: Call["operation"]) =>
  calls.filter((call) => call.operation === operation);

const created = (extra: object = {}) => ({
  action: "create",
  collect: 3,
  file: FILE,
  ignored: IGNORED,
  name: ROUTINE_NAME,
  nextFires: [nextFire],
  node: "local",
  routineId: routineIdOf(ROUTINE_NAME),
  ...extra,
});

const printed = (run: Run): unknown => JSON.parse(run.stdout);

const commandIdOf = (call: Call | undefined): unknown =>
  Reflect.get(call?.input ?? {}, "commandId");

/** What the standard file maps to; a held routine of this definition leaves the file unchanged. */
const mappedInput = {
  commandId: "command_unused",
  name: ROUTINE_NAME,
  schedule: SCHEDULE,
  template: {
    executor: "claude-code",
    projectId: PROJECT,
    prompt: ROUTINE_PROMPT,
  },
} satisfies Input<"previewRoutineCreate">;

const outcome = (
  entries: readonly object[],
  counts: object,
  error?: object,
) => ({
  ...(error === undefined ? { ok: true } : { error, ok: false }),
  result: {
    command: "routine.import",
    result: { entries, ...counts },
  },
});

void test("routine import --dry-run maps the file and previews it, creating nothing", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(
    fakeNode("local", calls) as CliDependencies,
    importArguments(directory, ["--dry-run"]),
  );
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    outcome([created()], { created: 0, unchanged: 0 }),
  );
  assert.deepEqual(callsOf(calls, "confirm"), []);
  const [preview, ...others] = callsOf(calls, "preview");
  assert.deepEqual(others, []);
  assert.match(String(commandIdOf(preview)), /^command_[0-9a-f]{32}$/u);
  assert.deepEqual(preview?.input, {
    ...mappedInput,
    commandId: commandIdOf(preview),
  });
});

void test("routine import --yes confirms each previewed routine with its own digest and proof", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(
    fakeNode("local", calls) as CliDependencies,
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    outcome([created({ action: "created" })], { created: 1, unchanged: 0 }),
  );
  const [preview] = callsOf(calls, "preview");
  const [confirm, ...others] = callsOf(calls, "confirm");
  assert.deepEqual(others, []);
  assert.deepEqual(confirm?.input, {
    ...preview?.input,
    inputDigest: DIGEST,
    proof: PROOF,
  });
});

void test("the same file imports with the same command ID every time", async () => {
  const directory = await folder(standard());
  const commandIds = await Promise.all(
    ["--dry-run", "--yes"].map(async (flag) => {
      const calls: Call[] = [];
      await invoke(
        fakeNode("local", calls) as CliDependencies,
        importArguments(directory, [flag]),
      );
      return commandIdOf(callsOf(calls, "preview")[0]);
    }),
  );
  assert.equal(typeof commandIds[0], "string");
  assert.equal(commandIds[0], commandIds[1]);
});

void test("routine import reads the active and paused routines of the Project and no others", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  await invoke(
    fakeNode("local", calls) as CliDependencies,
    importArguments(directory, ["--dry-run"]),
  );
  assert.deepEqual(
    callsOf(calls, "list").map(({ input }) => input),
    [
      { limit: 100, projectId: PROJECT, state: "active" },
      { limit: 100, projectId: PROJECT, state: "paused" },
    ],
  );
});

void test("importing again is unchanged: a routine in any live state means no preview and no confirm", async () => {
  const directory = await folder(standard());
  await Promise.all(
    (["active", "paused"] as const).map(async (state) => {
      const calls: Call[] = [];
      const run = await invoke(
        fakeNode("local", calls, {
          held: [routineOf(mappedInput, state)],
        }) as CliDependencies,
        importArguments(directory, ["--yes"]),
      );
      assert.equal(run.code, 0);
      assert.deepEqual(
        printed(run),
        outcome(
          [
            {
              action: "unchanged",
              collect: 3,
              file: FILE,
              ignored: IGNORED,
              name: ROUTINE_NAME,
              node: "local",
              routineId: routineIdOf(ROUTINE_NAME),
            },
          ],
          { created: 0, unchanged: 1 },
        ),
      );
      assert.deepEqual(callsOf(calls, "preview"), []);
      assert.deepEqual(callsOf(calls, "confirm"), []);
    }),
  );
});

const SECOND = "disk-report";

/** A second valid routine with no collect commands, so a test can tell a refused file from a created one. */
const second = (): Files => [
  [
    `routines/${SECOND}.json`,
    routineText({
      host: '"any"',
      id: `"${SECOND}"`,
      promptFile: `"${SECOND}.md"`,
      tools: "{}",
    }),
  ],
  [`prompts/${SECOND}.md`, "Check the disks.\n"],
];

const createdSecond = (extra: object = {}) => ({
  action: "create",
  file: `${SECOND}.json`,
  ignored: IGNORED,
  name: SECOND,
  nextFires: [nextFire],
  node: "local",
  routineId: routineIdOf(SECOND),
  ...extra,
});

void test("a name another definition holds conflicts and no file is created", async () => {
  const calls: Call[] = [];
  const directory = await folder([...standard(), ...second()]);
  const other = {
    ...mappedInput,
    template: { ...mappedInput.template, prompt: "Another prompt." },
  };
  const run = await invoke(
    fakeNode("local", calls, {
      held: [routineOf(other)],
    }) as CliDependencies,
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 1);
  assert.deepEqual(callsOf(calls, "confirm"), []);
  assert.deepEqual(
    callsOf(calls, "preview").map((call) =>
      String(Reflect.get(call.input, "name")),
    ),
    [SECOND],
  );
  assert.deepEqual(
    printed(run),
    outcome(
      [
        createdSecond(),
        {
          action: "conflict",
          collect: 3,
          error: {
            code: "routine_conflict",
            message:
              "A live routine has this name and another definition: disable it, then import again.",
          },
          file: FILE,
          ignored: IGNORED,
          name: ROUTINE_NAME,
          node: "local",
          routineId: routineIdOf(ROUTINE_NAME),
        },
      ],
      { created: 0, unchanged: 0 },
      {
        code: "invalid_argument",
        message: `${FILE}: A live routine has this name and another definition: disable it, then import again.`,
        retryable: false,
      },
    ),
  );
});

void test("a disabled routine of the same name does not block an import", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(
    fakeNode("local", calls, {
      held: [routineOf({ ...mappedInput, name: ROUTINE_NAME }, "disabled")],
    }) as CliDependencies,
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 0);
  assert.equal(callsOf(calls, "confirm").length, 1);
});

const REFUSALS: readonly (readonly [string, Files])[] = [
  ["file_invalid", [...standard({ id: '"other-routine"' }), ...second()]],
  [
    "tools_unsupported",
    [...standard({ tools: '{"agent":["a"]}' }), ...second()],
  ],
  [
    "schedule_unsupported",
    [...standard({ schedule: '{"times":["07:30","19:45"]}' }), ...second()],
  ],
  [
    "prompt_too_large",
    [
      ...standard().slice(0, 1),
      [`prompts/${ROUTINE_NAME}.md`, "x".repeat(20_000)],
      ...second(),
    ],
  ],
  ["prompt_missing", [...standard().slice(0, 1), ...second()]],
  ["host_unknown", [...standard({ host: '"node-a"' }), ...second()]],
];
REFUSALS.forEach(([code, files]) => {
  void test(`a file refused as ${code} stops the import before any create, even with --yes`, async () => {
    const calls: Call[] = [];
    const directory = await folder(files);
    const run = await invoke(fakeNode("local", calls) as CliDependencies, [
      "routine",
      "import",
      join(directory, "routines"),
      "--project",
      PROJECT,
      "--yes",
    ]);
    assert.equal(run.code, 1);
    assert.deepEqual(callsOf(calls, "confirm"), []);
    assert.match(
      run.stdout,
      new RegExp(`${FILE} +refused +local +- +- +${code}: `, "u"),
    );
    assert.match(run.stdout, /0 created, 0 unchanged/u);
  });
});

const SENTINEL = "sentinel-outside-the-import-roots";
const PROMPT_FILE = `${ROUTINE_NAME}.md`;

/** Puts a link at a path of the import folder that leads to the outside folder or its prompt file. */
type PlaceLink = (outside: string, at: string) => Promise<void>;
const linkedFile: PlaceLink = (outside, at) =>
  symlink(join(outside, PROMPT_FILE), at);
const linkedFolder: PlaceLink = (outside, at) => symlink(outside, at);
const hardLinkedFile: PlaceLink = (outside, at) =>
  link(join(outside, PROMPT_FILE), at);

/** What is a link, where it sits in the import folder, and how the case places it. */
const LINKS: readonly (readonly [string, string, PlaceLink])[] = [
  ["prompt file in the prompts folder", `prompts/${PROMPT_FILE}`, linkedFile],
  ["prompts folder", "prompts", linkedFolder],
  [
    "prompt file beside the routine file",
    `routines/${PROMPT_FILE}`,
    linkedFile,
  ],
  ["prompt file in --prompts", `named/${PROMPT_FILE}`, linkedFile],
  [
    "prompt file with a second hard link",
    `prompts/${PROMPT_FILE}`,
    hardLinkedFile,
  ],
];
LINKS.forEach(([what, path, place]) => {
  void test(`a ${what} that is a link to an outside file is refused before any preview`, async () => {
    const calls: Call[] = [];
    const directory = await folder(standard().slice(0, 1));
    const outside = await folder([[PROMPT_FILE, SENTINEL]]);
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await place(outside, join(directory, path));
    const run = await invoke(
      fakeNode("local", calls) as CliDependencies,
      importArguments(directory, [
        "--dry-run",
        "--prompts",
        join(directory, "named"),
      ]),
    );
    assert.equal(run.code, 1);
    assert.deepEqual(callsOf(calls, "preview"), []);
    assert.match(
      JSON.stringify(printed(run)),
      new RegExp(`"code":"prompt_link","message":"[^"]*${PROMPT_FILE}`, "u"),
    );
    assert.equal(JSON.stringify([run, calls]).includes(SENTINEL), false);
  });
});

void test("an import folder the operator reaches through a link still imports its prompt", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const alias = join(await folder([]), "alias");
  await symlink(directory, alias);
  const run = await invoke(
    fakeNode("local", calls) as CliDependencies,
    importArguments(alias, ["--dry-run"]),
  );
  assert.equal(run.code, 0);
  assert.deepEqual(
    callsOf(calls, "preview").map(({ input }) =>
      JSON.stringify(input).includes(JSON.stringify(ROUTINE_PROMPT)),
    ),
    [true],
  );
});

void test("a linked routine file in a named folder is a usage error, and the same link named itself imports", async () => {
  const directory = await folder(standard());
  const linked = join(directory, "listed", FILE);
  await mkdir(dirname(linked));
  await symlink(join(directory, "routines", FILE), linked);
  const runs = await Promise.all(
    [dirname(linked), linked].map(async (path) => {
      const calls: Call[] = [];
      const run = await invoke(fakeNode("local", calls) as CliDependencies, [
        "routine",
        "import",
        path,
        "--project",
        PROJECT,
        "--dry-run",
      ]);
      return [run.code, callsOf(calls, "preview").length, run.stderr];
    }),
  );
  assert.deepEqual(
    runs.map(([code, previews]) => [code, previews]),
    [
      [64, 0],
      [0, 1],
    ],
  );
  assert.match(String(runs[0]?.[2]), /is a symbolic link/u);
});

void test("routine import never reads, sends or prints the credentials of a file", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const runs = await Promise.all(
    [["--json", "--dry-run"], ["--yes"]].map((flags) =>
      invoke(fakeNode("local", calls) as CliDependencies, [
        "routine",
        "import",
        join(directory, "routines"),
        "--project",
        PROJECT,
        ...flags,
      ]),
    ),
  );
  const everything = JSON.stringify([runs, calls]);
  CREDENTIALS.forEach((secret) => {
    assert.equal(everything.includes(secret), false);
  });
  assert.match(runs[1]?.stdout ?? "", /credentials: the Node's own\n$/u);
});

void test("routine import prints one line per file, the counts and whose credentials run it", async () => {
  const directory = await folder(standard());
  const run = await invoke(fakeNode("local", []) as CliDependencies, [
    "routine",
    "import",
    join(directory, "routines"),
    "--project",
    PROJECT,
    "--dry-run",
  ]);
  assert.equal(run.code, 0);
  assert.deepEqual(
    run.stdout.split("\n").map((line) => line.split(/ {2,}/u)),
    [
      ["FILE", "ACTION", "NODE", "ROUTINE", "NEXT FIRE", "NOTE"],
      [
        FILE,
        "create",
        "local",
        routineIdOf(ROUTINE_NAME),
        nextFire,
        "collect: 3 commands become agent steps; ignored: engine.model, engine.effort, engine.timeout_s",
      ],
      ["0 created, 0 unchanged"],
      ["credentials: the Node's own"],
      [""],
    ],
  );
});

/** Three folders hold a prompt file of the same name, each with a different body. */
const PROMPT_FOLDERS = [
  ["custom", "From the prompts option."],
  ["prompts", "From the sibling prompts folder."],
  ["routines", "From beside the routine file."],
] as const;

PROMPT_FOLDERS.forEach(([folderName, body], index) => {
  void test(`the prompt file comes from ${folderName} when no earlier folder has it`, async () => {
    const present = PROMPT_FOLDERS.slice(index);
    const directory = await folder([
      standard()[0] ?? ["", ""],
      ...present.map(([name, text]): readonly [string, string] => [
        `${name}/${ROUTINE_NAME}.md`,
        text,
      ]),
    ]);
    const calls: Call[] = [];
    await invoke(fakeNode("local", calls) as CliDependencies, [
      "routine",
      "import",
      join(directory, "routines"),
      "--project",
      PROJECT,
      "--dry-run",
      ...(index === 0 ? ["--prompts", join(directory, "custom")] : []),
    ]);
    const prompt = Reflect.get(
      Reflect.get(callsOf(calls, "preview")[0]?.input ?? {}, "template"),
      "prompt",
    );
    assert.equal(String(prompt).split("\n\n")[1], body);
  });
});

void test("a folder imports its files in name order, and two files of one routine id refuse the second", async () => {
  const calls: Call[] = [];
  const directory = await folder([...standard(), ...second()]);
  const other = await folder(standard());
  const run = await invoke(fakeNode("local", calls) as CliDependencies, [
    "routine",
    "import",
    join(directory, "routines"),
    join(other, "routines", FILE),
    "--project",
    PROJECT,
    "--dry-run",
  ]);
  assert.equal(run.code, 1);
  assert.match(
    run.stdout,
    new RegExp(
      `^FILE.*\\n${SECOND}\\.json +create.*\\n${FILE} +create.*\\n${FILE} +refused +local +- +- +file_invalid: Another file of this import has the same routine id\\.`,
      "u",
    ),
  );
});

void test("a folder named twice imports each file once", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(fakeNode("local", calls) as CliDependencies, [
    "routine",
    "import",
    join(directory, "routines"),
    join(directory, "routines", FILE),
    "--project",
    PROJECT,
    "--dry-run",
  ]);
  assert.equal(run.code, 0);
  assert.equal(callsOf(calls, "preview").length, 1);
});

const USAGE: readonly (readonly [string, (directory: string) => string[]])[] = [
  ["no path", () => ["--project", PROJECT, "--dry-run"]],
  ["no --project", (directory) => [join(directory, "routines"), "--dry-run"]],
  [
    "no mode",
    (directory) => [join(directory, "routines"), "--project", PROJECT],
  ],
  [
    "--confirm-stdin",
    (directory) => [
      join(directory, "routines"),
      "--project",
      PROJECT,
      "--confirm-stdin",
    ],
  ],
  [
    "--dry-run with --yes",
    (directory) => [
      join(directory, "routines"),
      "--project",
      PROJECT,
      "--dry-run",
      "--yes",
    ],
  ],
  [
    "a path that is no routine file",
    (directory) => [
      join(directory, "prompts", `${ROUTINE_NAME}.md`),
      "--project",
      PROJECT,
      "--dry-run",
    ],
  ],
  [
    "a folder with no routine file",
    (directory) => [
      join(directory, "prompts"),
      "--project",
      PROJECT,
      "--dry-run",
    ],
  ],
  [
    "a path that does not exist",
    (directory) => [
      join(directory, "absent.json"),
      "--project",
      PROJECT,
      "--dry-run",
    ],
  ],
];
USAGE.forEach(([label, argv]) => {
  void test(`routine import with ${label} is a usage error that creates nothing`, async () => {
    const calls: Call[] = [];
    const directory = await folder(standard());
    const run = await invoke(fakeNode("local", calls) as CliDependencies, [
      "routine",
      "import",
      ...argv(directory),
    ]);
    assert.equal(run.code, 64);
    assert.deepEqual(callsOf(calls, "preview"), []);
    assert.deepEqual(callsOf(calls, "confirm"), []);
    assert.equal(run.stdout, "");
  });
});

void test("a person reads the plan and confirms or declines", async () => {
  const directory = await folder(standard());
  const argv = [
    "routine",
    "import",
    join(directory, "routines"),
    "--project",
    PROJECT,
  ];
  const yes: Call[] = [];
  const accepted = await invoke(
    fakeNode("local", yes) as CliDependencies,
    argv,
    "y",
  );
  assert.equal(accepted.code, 0);
  assert.deepEqual(accepted.asked, ["Import these routines? [y/N] "]);
  assert.match(accepted.stderr, /host-health-digest\.json +create +local/u);
  assert.equal(callsOf(yes, "confirm").length, 1);
  const no: Call[] = [];
  const declined = await invoke(
    fakeNode("local", no) as CliDependencies,
    argv,
    "n",
  );
  assert.equal(declined.code, 1);
  assert.match(declined.stderr, /Cancelled; nothing changed\./u);
  assert.deepEqual(callsOf(no, "confirm"), []);
});

void test("a routine the Node refuses to preview stays on its file and nothing is created", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(
    fakeNode("local", calls, {
      previewError: "routine_interval_too_short",
    }) as CliDependencies,
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 1);
  assert.deepEqual(callsOf(calls, "confirm"), []);
  assert.deepEqual(
    printed(run),
    outcome(
      [
        {
          action: "refused",
          collect: 3,
          error: {
            code: "routine_interval_too_short",
            message: "The Node refused.",
          },
          file: FILE,
          ignored: IGNORED,
          name: ROUTINE_NAME,
          node: "local",
        },
      ],
      { created: 0, unchanged: 0 },
      {
        code: "invalid_argument",
        message: `${FILE}: The Node refused.`,
        retryable: false,
      },
    ),
  );
});

void test("a confirmation the Node refuses leaves only its file undone and exits non-zero", async () => {
  const calls: Call[] = [];
  const directory = await folder([...standard(), ...second()]);
  const run = await invoke(
    fakeNode("local", calls, {
      confirmError: { code: "outcome_unknown", name: SECOND },
    }) as CliDependencies,
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 1);
  assert.equal(callsOf(calls, "confirm").length, 2);
  assert.deepEqual(
    printed(run),
    outcome(
      [
        {
          ...createdSecond(),
          error: { code: "outcome_unknown", message: "The Node refused." },
        },
        created({ action: "created" }),
      ],
      { created: 1, unchanged: 0 },
      {
        code: "outcome_unknown",
        message: `${SECOND}.json: The Node refused.`,
        retryable: false,
      },
    ),
  );
});

void test("a file whose host names a registered Node previews and confirms there", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard({ host: '"node-a"' }));
  const run = await invoke(
    fleet(fakeNode("local", calls), [["node-a", fakeNode("node-a", calls)]]),
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 0);
  assert.deepEqual(
    calls.map(({ node, operation }) => `${node} ${operation}`),
    [
      "local list",
      "local list",
      "node-a list",
      "node-a list",
      "node-a preview",
      "node-a confirm",
    ],
  );
  assert.deepEqual(
    printed(run),
    outcome([created({ action: "created", node: "node-a" })], {
      created: 1,
      unchanged: 0,
    }),
  );
});

void test("a file of host any runs on the Node the command addresses", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard());
  const run = await invoke(
    fleet(fakeNode("local", calls), [["node-a", fakeNode("node-a", calls)]]),
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 0);
  assert.deepEqual(new Set(calls.map(({ node }) => node)), new Set(["local"]));
});

void test("a host that names another Node than --node is refused as host_mismatch", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard({ host: '"node-a"' }));
  const run = await invoke(
    fleet(fakeNode("local", calls), [
      ["node-a", fakeNode("node-a", calls)],
      ["node-b", fakeNode("node-b", calls)],
    ]),
    [
      "routine",
      "import",
      join(directory, "routines"),
      "--project",
      PROJECT,
      "--node",
      "node-b",
      "--yes",
    ],
  );
  assert.equal(run.code, 1);
  assert.match(run.stdout, /refused +node-b +- +- +host_mismatch: /u);
  assert.deepEqual(callsOf(calls, "confirm"), []);
});

void test("a host that no known Node has is refused as host_unknown", async () => {
  const calls: Call[] = [];
  const directory = await folder(standard({ host: '"node-z"' }));
  const run = await invoke(
    fleet(fakeNode("local", calls), [["node-a", fakeNode("node-a", calls)]]),
    importArguments(directory, ["--yes"]),
  );
  assert.equal(run.code, 1);
  assert.deepEqual(callsOf(calls, "confirm"), []);
  assert.match(JSON.stringify(printed(run)), /"code":"host_unknown"/u);
});
