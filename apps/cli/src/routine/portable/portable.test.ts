import assert from "node:assert/strict";
import test from "node:test";

import { EXECUTOR_IDS, type Routine } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  CREDENTIALS,
  PROMPT_BODY,
  ROUTINE_ENGINE,
  ROUTINE_GOAL,
  ROUTINE_NAME,
  ROUTINE_PROMPT,
  routineText,
} from "../../testing/routine-file.js";

import {
  holdsDefinition,
  type MapOptions,
  mapRoutineFile,
  parseRoutineFile,
} from "./portable.js";

const BODY = `${PROMPT_BODY}\n`;
const OPTIONS: MapOptions = { projectId: "project_01" };

const mapFrom = (text: string, options: MapOptions = OPTIONS, body = BODY) =>
  Effect.runPromise(
    Effect.result(
      parseRoutineFile(text, ROUTINE_NAME).pipe(
        Effect.flatMap((file) => mapRoutineFile(file, body, options)),
      ),
    ),
  );

const mapped = async (text: string, options?: MapOptions, body?: string) => {
  const outcome = await mapFrom(text, options, body);
  if (outcome._tag === "Failure")
    return assert.fail(`Refused: ${outcome.failure.message}`);
  return outcome.success;
};

const refusalOf = async (text: string, options?: MapOptions, body?: string) => {
  const outcome = await mapFrom(text, options, body);
  if (outcome._tag === "Success")
    return assert.fail("The file should be refused.");
  return outcome.failure;
};

const scheduleOf = async (schedule: string) => {
  const { input } = await mapped(routineText({ schedule }));
  return input.schedule;
};

void test("a routine file maps onto one routine create input", async () => {
  const { collect, host, ignored, input } = await mapped(routineText());
  assert.equal(host, "node-a");
  assert.equal(collect, 3);
  assert.deepEqual(input.schedule, {
    expression: "30 7,19 * * *",
    timezone: "Europe/Paris",
  });
  assert.equal(input.name, ROUTINE_NAME);
  assert.equal(input.paused, undefined);
  assert.deepEqual(input.template, {
    executor: EXECUTOR_IDS.claudeCode,
    projectId: "project_01",
    prompt: ROUTINE_PROMPT,
  });
  assert.deepEqual(ignored, [
    "engine.model",
    "engine.effort",
    "engine.timeout_s",
  ]);
});

void test("the credentials of a routine file never reach the input or the plan", async () => {
  const everything = JSON.stringify(await mapped(routineText()));
  CREDENTIALS.forEach((secret) => {
    assert.equal(everything.includes(secret), false);
  });
});

void test("a model goes with a Connection and is otherwise listed as ignored", async () => {
  const withConnection = await mapped(routineText(), {
    ...OPTIONS,
    connectionId: "connection_01",
  });
  assert.equal(withConnection.input.template.connectionId, "connection_01");
  assert.equal(withConnection.input.template.model, "model-x");
  assert.equal(withConnection.ignored.includes("engine.model"), false);
  const without = await mapped(routineText());
  assert.equal(without.input.template.model, undefined);
  assert.equal(without.ignored.includes("engine.model"), true);
});

void test("a disabled routine imports paused and the other engine maps to its executor", async () => {
  const { input } = await mapped(
    routineText({
      engine: ROUTINE_ENGINE.replace('"claude"', '"codex"'),
      extra: ',"enabled":false',
    }),
  );
  assert.equal(input.paused, true);
  assert.equal(input.template.executor, EXECUTOR_IDS.codex);
});

void test("gate, output, owner and maia are listed as ignored", async () => {
  const { ignored } = await mapped(
    routineText({
      extra:
        ',"gate":{"kind":"none"},"maia":{"note":"x"},"output":{"kind":"log"},"owner":"ops"',
    }),
  );
  assert.deepEqual(ignored.slice(-4), ["gate", "output", "owner", "maia"]);
});

const CRON_CASES: readonly (readonly [string, string])[] = [
  ['{"times":["07:30","19:30"]}', "30 7,19 * * *"],
  ['{"times":["06:00"]}', "0 6 * * *"],
  ['{"times":["07:00","07:30"]}', "0,30 7 * * *"],
  ['{"times":["19:30","07:30"]}', "30 7,19 * * *"],
  ['{"every_minutes":15}', "*/15 * * * *"],
  ['{"every_minutes":30}', "*/30 * * * *"],
  ['{"every_minutes":60}', "0 */1 * * *"],
  ['{"every_minutes":120}', "0 */2 * * *"],
  ['{"every_minutes":720}', "0 */12 * * *"],
  ['{"every_minutes":1440}', "0 0 * * *"],
];
CRON_CASES.forEach(([schedule, expression]) => {
  void test(`schedule ${schedule} maps to cron ${expression}`, async () => {
    assert.deepEqual(await scheduleOf(schedule), {
      expression,
      timezone: "Europe/Paris",
    });
  });
});

void test("a timezone passes through and an event schedule maps to its event", async () => {
  assert.deepEqual(await scheduleOf('{"every_minutes":30,"timezone":"UTC"}'), {
    expression: "*/30 * * * *",
    timezone: "UTC",
  });
  assert.deepEqual(await scheduleOf('{"event":"session.completed"}'), {
    event: "session.completed",
  });
});

[
  '{"times":["07:30","19:45"]}',
  '{"every_minutes":7}',
  '{"every_minutes":90}',
  '{"every_minutes":1000}',
].forEach((schedule) => {
  void test(`schedule ${schedule} is refused as schedule_unsupported`, async () => {
    const refusal = await refusalOf(routineText({ schedule }));
    assert.equal(refusal.code, "schedule_unsupported");
  });
});

const INVALID: readonly (readonly [string, string])[] = [
  ["another schema", routineText({ schema: '"maia.routines/v0"' })],
  ["another id than the file name", routineText({ id: '"other-routine"' })],
  ["an unknown key", routineText({ extra: ',"extra":"/path/to/key"' })],
  [
    "an unknown engine key",
    routineText({ engine: `${ROUTINE_ENGINE.slice(0, -1)},"extra":1}` }),
  ],
  [
    "an unknown engine",
    routineText({ engine: ROUTINE_ENGINE.replace('"claude"', '"x"') }),
  ],
  ["no schedule form", routineText({ schedule: "{}" })],
  [
    "two schedule forms",
    routineText({ schedule: '{"event":"a.b","every_minutes":30}' }),
  ],
  ["a bad time", routineText({ schedule: '{"times":["7:30"]}' })],
  [
    "an interval below five minutes",
    routineText({ schedule: '{"every_minutes":4}' }),
  ],
  ["a prompt file in a folder", routineText({ promptFile: '"../p.md"' })],
];
INVALID.forEach(([label, text]) => {
  void test(`a routine file with ${label} is refused as file_invalid`, async () => {
    const refusal = await refusalOf(text);
    assert.equal(refusal.code, "file_invalid");
    CREDENTIALS.forEach((secret) => {
      assert.equal(refusal.message.includes(secret), false);
    });
  });
});

void test("text that is not JSON is refused as file_invalid", async () => {
  const refusal = await refusalOf("{ nope");
  assert.equal(refusal.code, "file_invalid");
  assert.equal(refusal.message, "The file is not valid JSON.");
});

['{"agent":["a"]}', '{"mcp":["m"]}'].forEach((tools) => {
  void test(`per-routine tools ${tools} are refused as tools_unsupported`, async () => {
    const refusal = await refusalOf(routineText({ tools }));
    assert.equal(refusal.code, "tools_unsupported");
  });
});

void test("empty agent and mcp lists are accepted and add no collect block", async () => {
  const { input } = await mapped(
    routineText({ tools: '{"agent":[],"mcp":[]}' }),
  );
  assert.equal(input.template.prompt.includes("Before you answer"), false);
});

void test("a prompt of exactly the turn limit imports and one byte more is refused as prompt_too_large", async () => {
  const text = routineText({ tools: "{}" });
  const room = 16_384 - new TextEncoder().encode(ROUTINE_GOAL).length - 2;
  const fits = await mapped(text, OPTIONS, "x".repeat(room));
  assert.equal(
    new TextEncoder().encode(fits.input.template.prompt).length,
    16_384,
  );
  const refusal = await refusalOf(text, OPTIONS, "x".repeat(room + 1));
  assert.equal(refusal.code, "prompt_too_large");
});

void test("the same file maps to the same command ID and another prompt to another", async () => {
  const first = await mapped(routineText());
  const again = await mapped(routineText());
  const other = await mapped(routineText(), OPTIONS, "Another body.");
  assert.match(first.input.commandId, /^command_[0-9a-f]{32}$/u);
  assert.equal(first.input.commandId, again.input.commandId);
  assert.notEqual(first.input.commandId, other.input.commandId);
});

const liveFrom = async (text: string): Promise<Routine> => {
  const { input } = await mapped(text);
  return {
    confirmedBy: "actor_local_user",
    createdAt: "2026-10-01T00:00:00.000Z",
    id: `routine_${"a".repeat(32)}`,
    name: input.name,
    revision: "1",
    schedule: input.schedule,
    schemaVersion: "maia.routine/v1",
    state: "active",
    template: input.template,
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
};

void test("a live routine holds a definition when schedule and template match, in any state", async () => {
  const { input } = await mapped(routineText());
  const active = await liveFrom(routineText());
  assert.equal(holdsDefinition(active, input), true);
  assert.equal(holdsDefinition({ ...active, state: "paused" }, input), true);
  assert.equal(
    holdsDefinition(
      { ...active, template: { ...active.template, mode: "new" } },
      input,
    ),
    true,
  );
});

void test("a live routine with another schedule or prompt does not hold the definition", async () => {
  const { input } = await mapped(routineText());
  const rescheduled = await liveFrom(
    routineText({ schedule: '{"times":["08:30","20:30"]}' }),
  );
  assert.equal(holdsDefinition(rescheduled, input), false);
  const reworded = await liveFrom(routineText());
  assert.equal(
    holdsDefinition(
      { ...reworded, template: { ...reworded.template, prompt: "Other." } },
      input,
    ),
    false,
  );
});
