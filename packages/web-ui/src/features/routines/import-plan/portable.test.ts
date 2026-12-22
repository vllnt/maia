import { EXECUTOR_IDS, MAX_TURN_INPUT_BYTES } from "@maiaos/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { mapRoutineFile, parseRoutineFile, plain } from "./portable.js";

const NAME = "host-health-digest";
const GOAL = "Summarize the health of this host.";
const BODY = "Report anything that needs a person.\n";
const CREDENTIALS = ["/path/to/key", "gateway.example"] as const;
const ENGINE =
  '{"base_url":"https://gateway.example","cli":"claude","effort":"high","key_file":"/path/to/key","model":"model-x","timeout_s":900}';
const TOOLS =
  '{"collect":[{"argv":["uptime"],"name":"uptime"},{"argv":["free","-m"],"name":"memory"}]}';
const OPTIONS = { projectId: "project_01" };

type Slots = Partial<
  Record<
    | "engine"
    | "extra"
    | "host"
    | "id"
    | "promptFile"
    | "schedule"
    | "schema"
    | "tools",
    string
  >
>;

/** One routine file as text; a slot replaces one member as JSON text, `extra` appends members. */
const fileText = ({
  engine = ENGINE,
  extra = "",
  host = '"any"',
  id = `"${NAME}"`,
  promptFile = `"${NAME}.md"`,
  schedule = '{"times":["07:30","19:30"]}',
  schema = '"vllnt.routine/v1"',
  tools = TOOLS,
}: Slots = {}): string =>
  `{"engine":${engine},"goal":"${GOAL}","host":${host},"id":${id},"prompt_file":${promptFile},"schedule":${schedule},"schema":${schema},"tools":${tools}${extra}}`;

const mapFrom = (text: string, body = BODY, fileName = `${NAME}.json`) =>
  Effect.runSync(
    Effect.result(
      parseRoutineFile(text, fileName).pipe(
        Effect.flatMap((file) => mapRoutineFile(file, body, OPTIONS)),
      ),
    ),
  );

const mapped = (text: string, body?: string) => {
  const outcome = mapFrom(text, body);
  if (outcome._tag === "Failure")
    throw new Error(`Refused: ${outcome.failure.message}`);
  return outcome.success;
};

const refused = (text: string, body?: string, fileName?: string) => {
  const outcome = mapFrom(text, body, fileName);
  if (outcome._tag === "Success")
    throw new Error("The file should be refused.");
  return outcome.failure;
};

const scheduleOf = (schedule: string) =>
  mapped(fileText({ schedule })).draft.schedule;

describe("a routine file", () => {
  it("maps onto one routine draft, with what the plan shows about it", () => {
    const { collect, draft, host, ignored } = mapped(fileText());
    expect(host).toBe("any");
    expect(collect).toBe(2);
    expect(draft.name).toBe(NAME);
    expect(draft.paused).toBeUndefined();
    expect(draft.schedule).toEqual({
      expression: "30 7,19 * * *",
      timezone: "Europe/Paris",
    });
    expect(draft.template).toEqual({
      executor: EXECUTOR_IDS.claudeCode,
      projectId: "project_01",
      prompt: [
        GOAL,
        BODY.trimEnd(),
        [
          "Before you answer, run these read-only commands and use their output:",
          "- uptime: uptime",
          "- memory: free -m",
        ].join("\n"),
      ].join("\n\n"),
    });
    expect(ignored).toEqual([
      "engine.model",
      "engine.effort",
      "engine.timeout_s",
    ]);
  });

  it("never lets the credentials of the file reach the draft or the plan", () => {
    const everything = JSON.stringify(mapped(fileText()));
    CREDENTIALS.forEach((secret) => {
      expect(everything).not.toContain(secret);
    });
  });

  it("imports paused when it is disabled, and maps the other engine to its executor", () => {
    const { draft } = mapped(
      fileText({
        engine: ENGINE.replace('"claude"', '"codex"'),
        extra: ',"enabled":false',
      }),
    );
    expect(draft.paused).toBe(true);
    expect(draft.template.executor).toBe(EXECUTOR_IDS.codex);
  });

  it("imports active when it is enabled", () => {
    expect(mapped(fileText({ extra: ',"enabled":true' })).draft.paused).toBe(
      undefined,
    );
  });

  it("lists gate, output, owner and maia as ignored, and maps no model", () => {
    const { draft, ignored } = mapped(
      fileText({
        extra:
          ',"gate":{"kind":"none"},"maia":{"note":"x"},"output":{"kind":"log"},"owner":"ops"',
      }),
    );
    expect(ignored.slice(-4)).toEqual(["gate", "output", "owner", "maia"]);
    expect(ignored).toContain("engine.model");
    expect(draft.template).not.toHaveProperty("model");
    expect(draft.template).not.toHaveProperty("connectionId");
  });

  it("accepts empty agent and mcp lists and adds no collect block", () => {
    const { collect, draft } = mapped(
      fileText({ tools: '{"agent":[],"mcp":[]}' }),
    );
    expect(collect).toBe(0);
    expect(draft.template.prompt).not.toContain("Before you answer");
  });
});

describe("the schedule of a routine file", () => {
  it.each([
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
  ])("maps %s to cron %s", (given, expression) => {
    expect(scheduleOf(given)).toEqual({ expression, timezone: "Europe/Paris" });
  });

  it("passes a timezone through", () => {
    expect(scheduleOf('{"every_minutes":30,"timezone":"UTC"}')).toEqual({
      expression: "*/30 * * * *",
      timezone: "UTC",
    });
  });

  it("maps an event to an event schedule", () => {
    expect(scheduleOf('{"event":"session.completed"}')).toEqual({
      event: "session.completed",
    });
  });

  it.each([
    '{"times":["07:30","19:45"]}',
    '{"every_minutes":7}',
    '{"every_minutes":90}',
    '{"every_minutes":1000}',
  ])("refuses %s as schedule_unsupported", (given) => {
    expect(refused(fileText({ schedule: given })).code).toBe(
      "schedule_unsupported",
    );
  });
});

describe("a routine file that is not valid", () => {
  it.each([
    ["another schema", fileText({ schema: '"maia.routines/v0"' })],
    ["another id than the file name", fileText({ id: '"other-routine"' })],
    ["an unknown key", fileText({ extra: ',"extra":"/path/to/key"' })],
    [
      "an unknown engine key",
      fileText({ engine: `${ENGINE.slice(0, -1)},"extra":1}` }),
    ],
    [
      "an unknown engine",
      fileText({ engine: ENGINE.replace('"claude"', '"x"') }),
    ],
    ["no schedule form", fileText({ schedule: "{}" })],
    [
      "two schedule forms",
      fileText({ schedule: '{"event":"a.b","every_minutes":30}' }),
    ],
    ["a bad time", fileText({ schedule: '{"times":["7:30"]}' })],
    [
      "an interval below five minutes",
      fileText({ schedule: '{"every_minutes":4}' }),
    ],
    ["a prompt file in a folder", fileText({ promptFile: '"../p.md"' })],
    [
      "a credential where a number belongs",
      fileText({
        engine: ENGINE.replace('"timeout_s":900', '"timeout_s":"/path/to/key"'),
      }),
    ],
  ])(
    "is refused as file_invalid with %s, and never echoes a value",
    (_label, text) => {
      const { code, message } = refused(text);
      expect(code).toBe("file_invalid");
      CREDENTIALS.forEach((secret) => {
        expect(message).not.toContain(secret);
      });
      expect(message).not.toContain("other-routine");
      expect(message).not.toContain("maia.routines/v0");
    },
  );

  it("is refused when the id differs from the file name, naming the file and not the id", () => {
    const { code, message } = refused(fileText({ id: '"other-routine"' }));
    expect(code).toBe("file_invalid");
    expect(message).toBe(`The routine id must equal the file name ${NAME}.`);
  });

  it("takes the file name without its .json extension, or as given when it has none", () => {
    expect(refused(fileText(), BODY, "other-routine.json").message).toContain(
      "other-routine",
    );
    expect(refused(fileText(), BODY, "other-routine").message).toContain(
      "other-routine",
    );
    expect(mapFrom(fileText(), BODY, NAME)._tag).toBe("Success");
  });

  it("is refused as file_invalid when the text is not JSON, and the message holds none of it", () => {
    const { code, message } = refused('{ "key_file": "/path/to/key" ');
    expect(code).toBe("file_invalid");
    expect(message).toBe("The file is not valid JSON.");
  });

  it("is refused when the JSON is not an object of the format", () => {
    expect(refused('"/path/to/key"').code).toBe("file_invalid");
    expect(refused("[1, 2]").code).toBe("file_invalid");
    expect(refused("null").code).toBe("file_invalid");
  });

  it.each(['{"agent":["a"]}', '{"mcp":["m"]}'])(
    "refuses the per-routine tools %s as tools_unsupported",
    (tools) => {
      expect(refused(fileText({ tools })).code).toBe("tools_unsupported");
    },
  );
});

describe("the prompt of a routine file", () => {
  it("fits at exactly the turn limit and is refused as prompt_too_large one byte over", () => {
    const text = fileText({ tools: "{}" });
    const room =
      MAX_TURN_INPUT_BYTES - new TextEncoder().encode(GOAL).length - 2;
    expect(
      new TextEncoder().encode(
        mapped(text, "x".repeat(room)).draft.template.prompt,
      ).length,
    ).toBe(MAX_TURN_INPUT_BYTES);
    const over = refused(text, "x".repeat(room + 1));
    expect(over.code).toBe("prompt_too_large");
    expect(over.message).not.toContain("xxxx");
  });
});

describe("plain text", () => {
  it("replaces control and bidirectional characters and keeps the rest", () => {
    expect(plain("a\nb\tc‮d\u0000e")).toBe("a�b�c�d�e");
    expect(plain("host-health-digest")).toBe("host-health-digest");
  });
});
