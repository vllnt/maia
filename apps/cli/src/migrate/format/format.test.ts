import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import * as Effect from "effect/Effect";

import { MIGRATION } from "../../testing/migration-file.js";

import {
  MAX_MIGRATION_ITEMS,
  migrationJsonSchema,
  parseMigrationFile,
} from "./format.js";

const [ORCHARD, LANTERN] = MIGRATION.projects;
const [REVIEWER] = MIGRATION.agents;
const [DIGEST] = MIGRATION.routines;
const [BUILD] = MIGRATION.hosts;
const [RELEASE_NOTES] = MIGRATION.skills;

/** Made-up values with the shape of a key or a password; no test output may hold one. */
const KEY = "k9".repeat(20);
const PASSWORD = "hunter".repeat(3);

const parse = (document: unknown) =>
  Effect.runPromise(parseMigrationFile(JSON.stringify(document)));

/** Why the format refuses a document. */
const refusalOf = (document: unknown): Promise<string> =>
  Effect.runPromise(
    Effect.map(
      Effect.flip(parseMigrationFile(JSON.stringify(document))),
      ({ message }) => message,
    ),
  );

const NOT_A_DOCUMENT = "The file is not a maia.migration/v1 document: ";

/** JSON's empty value, as a file may hold it at its root. */
const NOTHING: unknown = JSON.parse("null");

/** The format refuses each document, naming its problem alone. */
const refuses = async (
  cases: readonly (readonly [problem: string, document: unknown])[],
): Promise<void> => {
  const messages = await Promise.all(
    cases.map(([, document]) => refusalOf(document)),
  );
  assert.deepEqual(
    messages,
    cases.map(([problem]) => `${NOT_A_DOCUMENT}${problem}.`),
  );
};

/** The smallest document: the tag and the origin, with no item. */
const EMPTY = { origin: MIGRATION.origin, schema: MIGRATION.schema };

void test("reads the synthetic set-up as it is written", async () => {
  assert.deepEqual(await parse(MIGRATION), MIGRATION);
  assert.deepEqual(await parse(EMPTY), EMPTY);
});

void test("the documentation page shows the synthetic set-up", async () => {
  const page = await readFile(
    new URL("../../../../../docs/getting-started/migrate.mdx", import.meta.url),
    "utf8",
  );
  const [, example = ""] = /```json\n([\s\S]*?)\n```/u.exec(page) ?? [];
  assert.deepEqual(await parse(JSON.parse(example)), MIGRATION);
});

void test("refuses text that is not JSON without printing it", async () => {
  const message = await Effect.runPromise(
    Effect.map(
      Effect.flip(parseMigrationFile(`{"token": "${KEY}"`)),
      (error) => error.message,
    ),
  );
  assert.equal(message, "The migration file is not valid JSON.");
});

void test("says which version this CLI reads when the file is of another one", async () => {
  const messages = await Promise.all(
    ["maia.migration/v2", "maia.migration/v10", KEY, 2].map((schema) =>
      refusalOf({ ...MIGRATION, schema }),
    ),
  );
  assert.deepEqual(
    messages,
    messages.map(
      () =>
        "The file is of another version of the format: this CLI reads maia.migration/v1.",
    ),
  );
});

void test("refuses a document that is no object, and one without its tag", async () => {
  await refuses([
    ["InvalidType", []],
    ["InvalidType", "maia.migration/v1"],
    ["InvalidType", 1],
    ["InvalidType", NOTHING],
    ["schema MissingKey", { origin: MIGRATION.origin }],
    ["schema MissingKey", { ...MIGRATION, schema: undefined }],
  ]);
});

void test("names the item and the field of an invalid file", async () => {
  await refuses([
    ["origin MissingKey", { schema: MIGRATION.schema }],
    ["origin invalid value", { ...MIGRATION, origin: "two words" }],
    [
      "projects 1 name invalid value",
      { ...MIGRATION, projects: [ORCHARD, { ...LANTERN, name: "" }] },
    ],
    [
      "routines 0 prompt invalid value",
      { ...MIGRATION, routines: [{ ...DIGEST, prompt: "" }] },
    ],
    [
      "sessions 0 startedAt invalid value",
      {
        ...MIGRATION,
        sessions: [{ ...MIGRATION.sessions[0], startedAt: "yesterday" }],
      },
    ],
    [
      "skills 0 contentHash invalid value",
      { ...MIGRATION, skills: [{ ...RELEASE_NOTES, contentHash: "abc" }] },
    ],
    [
      "agents 0 sourceId MissingKey",
      {
        ...MIGRATION,
        agents: [{ instructions: "Review.", name: "Reviewer" }],
        routines: [],
      },
    ],
  ]);
});

void test("refuses an unknown class and an unknown field", async () => {
  await refuses([
    ["workflows UnexpectedKey", { ...MIGRATION, workflows: [] }],
    [
      "projects 0 owner UnexpectedKey",
      { ...MIGRATION, projects: [{ ...ORCHARD, owner: "studio" }, LANTERN] },
    ],
    [
      "hosts 0 reach port UnexpectedKey",
      {
        ...MIGRATION,
        hosts: [{ ...BUILD, reach: { ...BUILD.reach, port: 22 } }],
      },
    ],
  ]);
});

void test("keeps a refusal short, whatever a field of the file is called", async () => {
  const message = await refusalOf({ ...MIGRATION, ["x".repeat(1600)]: [] });
  assert.equal(message.startsWith(NOT_A_DOCUMENT), true);
  assert.equal(message.length, NOT_A_DOCUMENT.length + 301);
});

const withRemote = (remote: string) => ({
  ...EMPTY,
  projects: [{ ...ORCHARD, remote }],
});
const withAddress = (address: string) => ({
  ...EMPTY,
  hosts: [{ ...BUILD, reach: { ...BUILD.reach, address } }],
});

void test("takes each form of a repository address and of a host address", async () => {
  const remotes = [
    "https://git.example.com/studio/orchard.git",
    "http://git.example.com:8080/studio/orchard.git",
    "git://git.example.com/studio/orchard.git",
    "ssh://git@git.example.com:2222/studio/orchard.git",
    "ssh://git.example.com/studio/orchard.git",
    "git@git.example.com:studio/orchard.git",
  ];
  const addresses = ["build-1.example.com", "ops@192.0.2.10:2222"];
  const withRemotes = await Promise.all(
    remotes.map((remote) => parse(withRemote(remote))),
  );
  const withAddresses = await Promise.all(
    addresses.map((address) => parse(withAddress(address))),
  );
  assert.deepEqual(
    withRemotes.map(({ projects }) => projects?.[0]?.remote),
    remotes,
  );
  assert.deepEqual(
    withAddresses.map(({ hosts }) => hosts?.[0]?.reach.address),
    addresses,
  );
});

void test("refuses an address with room for a secret, in any spelling, and never prints it", async () => {
  const remotes = [
    `HTTPS://deploy:${PASSWORD}@git.example.com/studio/orchard.git`,
    `https://${KEY}@git.example.com/studio/orchard.git`,
    `deploy:${PASSWORD}@git.example.com:studio/orchard.git`,
    `${KEY}@git.example.com:studio/orchard.git`,
    `ssh://git:${PASSWORD}@git.example.com/studio/orchard.git`,
    `https://git.example.com/studio/orchard.git#token=${KEY}`,
    `https://git.example.com/studio/orchard.git;token=${KEY}`,
    `https://git.example.com/studio/orchard.git?token=${KEY}`,
    `https://git.example.com/studio/%6b${KEY}`,
    KEY,
  ];
  const addresses = [
    `ops:${PASSWORD}@build-1.example.com`,
    `${KEY}@build-1.example.com`,
    `build-1.example.com/${KEY}`,
  ];
  const cases = [
    ...remotes.map(
      (remote) =>
        ["projects 0 remote invalid value", withRemote(remote)] as const,
    ),
    ...addresses.map(
      (address) =>
        ["hosts 0 reach address invalid value", withAddress(address)] as const,
    ),
  ];
  await refuses(cases);
});

void test("refuses an address longer than a host name or the cap", async () => {
  await refuses([
    [
      "projects 0 remote invalid value",
      withRemote(`https://${"a.".repeat(500)}a/studio/orchard.git`),
    ],
    [
      "projects 0 remote invalid value",
      withRemote(`https://git.example.com/${"a".repeat(4096)}`),
    ],
  ]);
});

void test("refuses a value where a credential's name belongs and never prints it", async () => {
  const cases = [
    [
      "projects 0 credential secret invalid value",
      {
        ...MIGRATION,
        projects: [{ ...ORCHARD, credential: { secret: KEY } }, LANTERN],
      },
    ],
    [
      "projects 0 credential value UnexpectedKey",
      {
        ...MIGRATION,
        projects: [
          { ...ORCHARD, credential: { secret: "orchard-repo", value: KEY } },
          LANTERN,
        ],
      },
    ],
    [
      "projects 0 token UnexpectedKey",
      { ...MIGRATION, projects: [{ ...ORCHARD, token: KEY }, LANTERN] },
    ],
    [
      "projects 0 remote invalid value",
      {
        ...MIGRATION,
        projects: [
          {
            ...ORCHARD,
            remote: `https://deploy:${PASSWORD}@git.example.com/studio/orchard.git`,
          },
          LANTERN,
        ],
      },
    ],
    [
      "skills 0 source repository UnexpectedKey; skills 0 source repository invalid value",
      {
        ...MIGRATION,
        skills: [
          {
            ...RELEASE_NOTES,
            source: {
              repository: `https://git.example.com/studio/skills.git?token=${KEY}`,
            },
          },
        ],
      },
    ],
    [
      "hosts 0 reach address invalid value",
      {
        ...MIGRATION,
        hosts: [
          {
            ...BUILD,
            reach: {
              ...BUILD.reach,
              address: `ops:${PASSWORD}@build-1.example.com`,
            },
          },
        ],
      },
    ],
  ] as const;
  await refuses(cases);
  const messages = await Promise.all(
    cases.map(([, document]) => refusalOf(document)),
  );
  assert.equal(
    messages.some(
      (message) => message.includes(KEY) || message.includes(PASSWORD),
    ),
    false,
  );
});

const withSecret = (secret: string) => ({
  ...EMPTY,
  projects: [{ ...ORCHARD, credential: { secret } }],
});

void test("takes a secret's name as the protocol reads one, and refuses a long run or many digits", async () => {
  const names = ["orchard-repo", "RELEASE_SIGNER", "build.login2", "a"];
  const read = await Promise.all(names.map((name) => parse(withSecret(name))));
  assert.deepEqual(
    read.map(({ projects }) => projects?.[0]?.credential?.secret),
    names,
  );
  await refuses(
    [
      "a".repeat(17),
      "name-123456789",
      "9lives",
      "two words",
      "",
      "ab-".repeat(22),
    ].map((value) => [
      "projects 0 credential secret invalid value",
      withSecret(value),
    ]),
  );
});

const withSchedule = (schedule: object) => ({
  ...MIGRATION,
  routines: [{ ...DIGEST, schedule }],
});

void test("takes each schedule a Maia routine takes, and refuses one the protocol does not read", async () => {
  const schedules = [
    { expression: "30 7 * * 1-5", timezone: "Europe/Paris" },
    { everyMinutes: 30, startsAt: "2026-10-01T09:00:00.000Z" },
    { at: "2026-10-01T09:00:00.000Z" },
    { event: "session.completed" },
  ];
  const read = await Promise.all(
    schedules.map((schedule) => parse(withSchedule(schedule))),
  );
  assert.deepEqual(
    read.map(({ routines }) => routines?.[0]?.schedule),
    schedules,
  );
  await refuses(
    [
      { expression: "not a cron", timezone: "Europe/Paris" },
      { at: "2026-10-01T09:00:00Z" },
      { everyMinutes: 0, startsAt: "2026-10-01T09:00:00.000Z" },
    ].map((schedule) => [
      "routines 0 schedule invalid value",
      withSchedule(schedule),
    ]),
  );
  const misshapen = await Promise.all(
    [
      { cron: "30 7 * * 1-5", timezone: "Europe/Paris" },
      { everyMinutes: 1.5, startsAt: "2026-10-01T09:00:00.000Z" },
      { at: "2026-10-01T09:00:00.000Z", event: "session.completed" },
    ].map((schedule) => refusalOf(withSchedule(schedule))),
  );
  assert.deepEqual(
    misshapen.map((message) => message.includes("routines 0 schedule ")),
    [true, true, true],
  );
});

const startedAt = (instant: string): object => ({
  ...EMPTY,
  sessions: [
    { ...MIGRATION.sessions[0], project: undefined, startedAt: instant },
  ],
});

void test("takes an instant with a zone, and refuses one that is no date or time", async () => {
  await Promise.all(
    ["2026-10-02T10:00:00Z", "2026-10-02T10:00:00.123456789+02:00"].map(
      (instant) => parse(startedAt(instant)),
    ),
  );
  await refuses(
    ["2026-13-02T10:00:00Z", "2026-10-02T25:00:00Z", "2026-10-02 10:00"].map(
      (instant) => ["sessions 0 startedAt invalid value", startedAt(instant)],
    ),
  );
});

const projectAt = (path: string): object => ({
  ...EMPTY,
  projects: [{ ...ORCHARD, path }],
});

const transcriptAt = (location: string): object => ({
  ...EMPTY,
  sessions: [{ sourceId: "session-1", transcript: { location } }],
});

void test("takes an absolute project folder and relative skill and transcript paths, and refuses a climb", async () => {
  const skillAt = (source: object) => ({
    ...EMPTY,
    skills: [{ ...RELEASE_NOTES, source }],
  });
  await Promise.all(
    [
      projectAt("/srv/..orchard"),
      skillAt({ folder: "skills/release-notes" }),
      skillAt({ ...RELEASE_NOTES.source, path: "notes/release..notes" }),
      transcriptAt("exports/session-1.jsonl"),
    ].map(parse),
  );
  const refusals = await Promise.all(
    [
      projectAt("srv/orchard"),
      projectAt("/srv/../etc"),
      projectAt("/srv/orchard/.."),
      skillAt({ folder: "/skills/release-notes" }),
      skillAt({ folder: "../release-notes" }),
      skillAt({ ...RELEASE_NOTES.source, path: "notes/../../etc" }),
      transcriptAt("/var/session-1.jsonl"),
      transcriptAt(".."),
    ].map(refusalOf),
  );
  assert.deepEqual(
    refusals.map((message) =>
      / (path|folder|location) invalid value/u.test(message),
    ),
    refusals.map(() => true),
  );
});

void test("reads an agent's model id, and refuses one the protocol does not take", async () => {
  const modelled = { ...MIGRATION, agents: [{ ...REVIEWER, model: "large" }] };
  assert.deepEqual(await parse(modelled), modelled);
  await refuses([
    [
      "agents 0 model invalid value",
      { ...MIGRATION, agents: [{ ...REVIEWER, model: "large model" }] },
    ],
  ]);
});

/** The agent of the synthetic file at home in its session, with a goal and an effort. */
const MANAGER = {
  ...REVIEWER,
  effort: "high",
  goal: "Keep every pull request reviewed within a day.",
  session: { sourceId: "session-41" },
} as const;

void test("takes an agent's effort, goal and home Session, by a session of the file or a Session id", async () => {
  const read = await parse({ ...MIGRATION, agents: [MANAGER] });
  assert.deepEqual(read.agents, [MANAGER]);
  const byId = { ...MANAGER, session: { id: "session_01" } };
  const named = await parse({ ...MIGRATION, agents: [byId] });
  assert.deepEqual(named.agents, [byId]);
});

void test("refuses an agent's goal with no home Session, naming the fix, and a home Session it cannot hold", async () => {
  const { session: _session, ...homeless } = MANAGER;
  await refuses([
    [
      "agents 0 goal needs session: name the agent's home Session, a session sourceId of this file or an existing Session id, that holds the goal",
      { ...MIGRATION, agents: [homeless] },
    ],
    [
      "agents 0 session names no item of this file",
      {
        ...MIGRATION,
        agents: [{ ...MANAGER, session: { sourceId: "session-gone" } }],
      },
    ],
    [
      "agents 0 session works in another project",
      {
        ...MIGRATION,
        agents: [{ ...MANAGER, session: { sourceId: "session-42" } }],
      },
    ],
    [
      'agents 0 effort Expected "low" | "medium" | "high" | "xhigh" | "max" | "ultra"',
      { ...MIGRATION, agents: [{ ...MANAGER, effort: "turbo" }] },
    ],
    [
      "agents 0 goal invalid value",
      { ...MIGRATION, agents: [{ ...MANAGER, goal: " " }] },
    ],
  ]);
  const both = await refusalOf({
    ...MIGRATION,
    agents: [{ ...MANAGER, session: { id: "session_01", sourceId: "x" } }],
  });
  assert.match(
    both,
    /^The file is not a maia\.migration\/v1 document: agents 0 session /u,
  );
});

/** The routine of the synthetic file, sent into its project's session with no agent. */
const { agent: _agent, ...UNRUN } = DIGEST;
const TARGETED = { ...UNRUN, session: { sourceId: "session-41" } } as const;

void test("takes a routine's target Session, by a session of the file or a Session id, with or without its agent", async () => {
  const byId = { ...TARGETED, session: { id: "session_01" } };
  const withAgent = { ...DIGEST, session: { sourceId: "session-41" } };
  const read = await parse({
    ...MIGRATION,
    routines: [
      TARGETED,
      { ...byId, sourceId: "routine-by-id" },
      { ...withAgent, sourceId: "routine-agent" },
    ],
  });
  assert.deepEqual(read.routines, [
    TARGETED,
    { ...byId, sourceId: "routine-by-id" },
    { ...withAgent, sourceId: "routine-agent" },
  ]);
});

void test("refuses a routine's target Session that points nowhere, works in another project or comes with an executor", async () => {
  await refuses([
    [
      "routines 0 session names no item of this file",
      {
        ...MIGRATION,
        routines: [{ ...TARGETED, session: { sourceId: "session-gone" } }],
      },
    ],
    [
      "routines 0 session works in another project",
      {
        ...MIGRATION,
        routines: [{ ...TARGETED, session: { sourceId: "session-42" } }],
      },
    ],
    [
      "routines 0 gives session and executor: give one",
      { ...MIGRATION, routines: [{ ...TARGETED, executor: "codex-cli" }] },
    ],
  ]);
});

void test("refuses items that repeat a source id, point nowhere or say too little", async () => {
  await refuses([
    [
      "projects 1 sourceId repeats an earlier item",
      {
        ...MIGRATION,
        projects: [ORCHARD, { ...LANTERN, sourceId: ORCHARD.sourceId }],
      },
    ],
    [
      "agents 0 memory 1 sourceId repeats an earlier item",
      {
        ...MIGRATION,
        agents: [
          { ...REVIEWER, memory: [...REVIEWER.memory, ...REVIEWER.memory] },
        ],
      },
    ],
    [
      "agents 0 project names no item of this file",
      { ...MIGRATION, agents: [{ ...REVIEWER, project: "project-gone" }] },
    ],
    [
      "routines 0 agent names no item of this file",
      { ...MIGRATION, routines: [{ ...DIGEST, agent: "agent-gone" }] },
    ],
    [
      "sessions 0 project names no item of this file",
      { ...EMPTY, projects: [LANTERN], sessions: MIGRATION.sessions },
    ],
    [
      "projects 1 needs path or remote",
      {
        ...MIGRATION,
        projects: [ORCHARD, { name: "Lantern", sourceId: LANTERN.sourceId }],
      },
    ],
    [
      "routines 0 gives agent and executor: give one",
      { ...MIGRATION, routines: [{ ...DIGEST, executor: "codex-cli" }] },
    ],
    [
      "routines 0 agent works in another project",
      { ...MIGRATION, routines: [{ ...DIGEST, project: LANTERN.sourceId }] },
    ],
  ]);
});

void test("refuses a list longer than its cap, naming the limit and the fix, and takes one at the cap", async () => {
  const hosts = Array.from({ length: MAX_MIGRATION_ITEMS + 1 }, (_, index) => ({
    ...BUILD,
    sourceId: `host-${String(index)}`,
  }));
  await refuses([
    [
      "hosts has 65 items; a list holds at most 64; split the file into several files with the same origin",
      { ...EMPTY, hosts },
    ],
    [
      "agents 0 memory has 65 items; a list holds at most 64; split the file into several files with the same origin",
      {
        ...MIGRATION,
        agents: [
          {
            ...REVIEWER,
            memory: Array.from(
              { length: MAX_MIGRATION_ITEMS + 1 },
              (_, index) => ({
                sourceId: `note-${String(index)}`,
                text: "A note.",
              }),
            ),
          },
        ],
      },
    ],
  ]);
  const full = Array.from({ length: MAX_MIGRATION_ITEMS }, (_, index) => ({
    ...BUILD,
    sourceId: `host-${String(index)}`,
  }));
  const atCap = await parse({ ...EMPTY, hosts: full });
  assert.equal(atCap.hosts?.length, 64);
});

type Node = Readonly<Record<string, unknown>>;

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every object schema of a JSON Schema, at any depth. */
const objectsOf = (value: unknown): readonly Node[] => {
  if (Array.isArray(value)) return value.flatMap(objectsOf);
  if (!isNode(value)) return [];
  return [
    ...(value.type === "object" ? [value] : []),
    ...Object.values(value).flatMap(objectsOf),
  ];
};

/** The committed JSON Schema; `scripts/write-migration-schema.mjs` writes it again from the format. */
const COMMITTED = new URL("../../../migration.schema.json", import.meta.url);

void test("the committed JSON Schema is the one the format generates", async () => {
  const committed: unknown = JSON.parse(await readFile(COMMITTED, "utf8"));
  assert.deepEqual(
    committed,
    migrationJsonSchema(),
    "Run 'node apps/cli/scripts/write-migration-schema.mjs' to write the file again.",
  );
});

void test("every object of the JSON Schema refuses a field it does not name", () => {
  const objects = objectsOf(migrationJsonSchema());
  assert.equal(objects.length > 15, true);
  assert.deepEqual(
    objects.filter((node) => node.additionalProperties !== false),
    [],
  );
});
