/** The routine id, which is also the file's base name. */
export const ROUTINE_NAME = "host-health-digest";
/** The goal line that starts every fixture prompt. */
export const ROUTINE_GOAL = "Summarize the health of this host.";
/** The prompt file body the fixture routine reads. */
export const PROMPT_BODY = "Report anything that needs a person.\n";
/** The prompt of the fixture routine: its goal, its prompt file and its collect commands. */
export const ROUTINE_PROMPT = [
  ROUTINE_GOAL,
  PROMPT_BODY.trimEnd(),
  [
    "Before you answer, run these read-only commands and use their output:",
    "- uptime: uptime",
    "- memory: free -m",
    "- disk: df -h",
  ].join("\n"),
].join("\n\n");
/** What the fixture engine names and no code may read, send or print. */
export const CREDENTIALS = ["/path/to/key", "gateway.example"] as const;

/** The engine names a key file that does not exist, so any read of it would fail. */
export const ROUTINE_ENGINE =
  '{"base_url":"https://gateway.example","cli":"claude","effort":"high","key_file":"/path/to/key","model":"model-x","timeout_s":900}';
/** Three collect commands that read the host. */
export const ROUTINE_TOOLS =
  '{"collect":[{"argv":["uptime"],"name":"uptime"},{"argv":["free","-m"],"name":"memory"},{"argv":["df","-h"],"name":"disk"}]}';

/** The JSON members of one routine file; each slot is JSON text so a test can break it. */
export type RoutineSlots = {
  readonly engine?: string;
  readonly extra?: string;
  readonly host?: string;
  readonly id?: string;
  readonly promptFile?: string;
  readonly schedule?: string;
  readonly schema?: string;
  readonly tools?: string;
};

/**
 * One `vllnt.routine/v1` file as text: a generic host health digest that runs
 * twice a day on `node-a`. A slot replaces one member; `extra` appends members.
 */
export const routineText = ({
  engine = ROUTINE_ENGINE,
  extra = "",
  host = '"node-a"',
  id = `"${ROUTINE_NAME}"`,
  promptFile = `"${ROUTINE_NAME}.md"`,
  schedule = '{"times":["07:30","19:30"]}',
  schema = '"vllnt.routine/v1"',
  tools = ROUTINE_TOOLS,
}: RoutineSlots = {}): string =>
  `{"engine":${engine},"goal":"${ROUTINE_GOAL}","host":${host},"id":${id},"prompt_file":${promptFile},"schedule":${schedule},"schema":${schema},"tools":${tools}${extra}}`;
