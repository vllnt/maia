import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../../runtime/errors/index.js";
import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
} from "../../../../runtime/process/resource/index.js";

import { makeTrace } from "./trace.js";
import {
  INHERITED,
  type Launcher,
  launchLine,
  makeWireCodec,
  type WireLine,
} from "./wire.js";
import { makeWirePlayer, type WirePlayer } from "./wire-replay.js";

const MODEL = "http://127.0.0.1:9";
const KEY = "a-key-no-service-knows";

/** The Node's own variables at a recording, and at a replay on another machine. */
const RECORDED_NODE = { ["HOME"]: "/home/recorder", ["PATH"]: "/recorder/bin" };
const REPLAYING_NODE = { ["HOME"]: "/", ["PATH"]: "/usr/bin" };

const launcherOf = (inherited: Launcher["inherited"]): Launcher => ({
  credentials: [KEY],
  inherited,
});

/** The launch of a Session that may not write: it asks for no filesystem mode. */
const unsandboxed: ProcessResourceLaunchRequest = {
  arguments_: ["serve"],
  environment: {
    ["MODEL_ADDRESS"]: MODEL,
    ["MODEL_KEY"]: KEY,
    ["PATH"]: REPLAYING_NODE.PATH,
  },
  executable: "vendor",
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: { commandId: "command_replay", kind: "git-inspection" },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: "<worktree>",
};

/** The launch the recording holds: a Session that may write, in the vendor's own sandbox. */
const request: ProcessResourceLaunchRequest = {
  ...unsandboxed,
  filesystem: "vendor-sandbox",
};

/**
 * A recording of one process: the adapter launches it and writes one line, and
 * the process answers. The recording's Node has its own variables.
 */
const RECORDING: readonly WireLine[] = [
  launchLine(
    {
      ...request,
      environment: { ...request.environment, ["PATH"]: RECORDED_NODE.PATH },
    },
    1,
    launcherOf(RECORDED_NODE),
  ),
  { frame: { say: "first" }, process: 1, wire: "in" },
  { frame: { said: "first" }, process: 1, wire: "out" },
];

type Played = { readonly held: ManagedProcess; readonly player: WirePlayer };

const say = (held: ManagedProcess, word: string) =>
  held.standardInput?.write(
    new TextEncoder().encode(`${JSON.stringify({ say: word })}\n`),
  ) ?? Effect.void;

/** A player of the recording, on a Node whose own variables differ from the recording's. */
const playing = Effect.gen(function* () {
  const codec = makeWireCodec([], (text) => text);
  const trace = makeTrace();
  trace.add({ do: "start" });
  return yield* makeWirePlayer({
    codec,
    label: "test",
    launcher: launcherOf(REPLAYING_NODE),
    trace,
    wire: RECORDING.map((line) => ({ at: 1, text: codec.recorded(line) })),
  });
});

/** A player of the recording, and the process an adapter holds once it did what the recording holds. */
const playedThrough = Effect.gen(function* () {
  const player = yield* playing;
  const held = yield* player.manager.spawn(request);
  yield* say(held, "first");
  yield* player.finished;
  return { held, player };
});

/** What a check of the player says: its failure in words, or `kept`. */
const told = (check: Effect.Effect<unknown, NodeRuntimeError>) =>
  Effect.match(check, {
    onFailure: ({ message }) => message,
    onSuccess: () => "kept",
  });

/**
 * Plays the recording through, lets the adapter do one thing more, and
 * answers what the player then reports at the run's end and how its scope
 * closed.
 */
const after = (
  more: (
    played: Played,
  ) => Effect.Effect<unknown, NodeRuntimeError, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const reported: string[] = [];
    const closed = yield* Effect.gen(function* () {
      const played = yield* playedThrough;
      yield* more(played);
      reported.push(yield* told(played.player.kept));
    }).pipe(Effect.scoped, Effect.exit);
    return {
      closed: Exit.isFailure(closed) ? Cause.pretty(closed.cause) : "closed",
      reported: reported.join(""),
    };
  });

const LEFT =
  "The test adapter left its recording at wire line 4: after the recording's last line it did";

/** What the player says of an adapter that launches `launched` where the recording holds `request`. */
const launching = (launched: ProcessResourceLaunchRequest) =>
  Effect.gen(function* () {
    const player = yield* playing;
    yield* player.manager.spawn(launched);
    return yield* told(player.finished);
  }).pipe(Effect.scoped);

/** Each way a launch may leave its recording, and the text of the launch line that then differs. */
const OTHER_LAUNCHES: readonly (readonly [
  string,
  ProcessResourceLaunchRequest,
  string,
])[] = [
  [
    "another executable",
    { ...request, executable: "other" },
    '"executable":"other"',
  ],
  [
    "another working folder",
    { ...request, workingDirectory: "/elsewhere" },
    '"workingDirectory":"/elsewhere"',
  ],
  [
    "another model address",
    {
      ...request,
      environment: {
        ...request.environment,
        ["MODEL_ADDRESS"]: "http://model.invalid",
      },
    },
    '"MODEL_ADDRESS":"http://model.invalid"',
  ],
  [
    "a path of its own in place of the Node's",
    {
      ...request,
      environment: { ...request.environment, ["PATH"]: "/planted/bin" },
    },
    '"PATH":"/planted/bin"',
  ],
  [
    "another limit",
    { ...request, limits: { ...request.limits, maximumProcessCount: 9 } },
    '"maximumProcessCount":9',
  ],
  [
    "another owner",
    {
      ...request,
      owner: { commandId: "command_other", kind: "git-inspection" },
    },
    '"commandId":"command_other"',
  ],
  [
    "a read denial the recording lacks",
    { ...request, readDenials: ["/denied"] },
    '"readDenials":["/denied"]',
  ],
];

describe("a wire player at a launch", () => {
  it.live("takes the recorded launch from a Node with other variables", () =>
    Effect.gen(function* () {
      const { player } = yield* playedThrough;
      expect(yield* told(player.kept)).toBe("kept");
    }).pipe(Effect.scoped),
  );

  it.live.each(OTHER_LAUNCHES)(
    "fails an adapter that launches with %s",
    ([, launched, differs]) =>
      Effect.gen(function* () {
        const reported = yield* launching(launched);
        expect(reported).toContain(
          "The test adapter left its recording at wire line 1: it did",
        );
        expect(reported.split("where the recording holds")[0]).toContain(
          differs,
        );
      }),
  );

  it.live("fails an adapter that launches without the sandbox mode", () =>
    Effect.gen(function* () {
      const [did, recorded] = (yield* launching(unsandboxed)).split(
        "where the recording holds",
      );
      expect(did).toContain("left its recording at wire line 1: it did");
      expect(did).not.toContain('"filesystem"');
      expect(recorded).toContain('"filesystem":"vendor-sandbox"');
    }),
  );

  it("keeps a credential's name and never its value", () => {
    const text = JSON.stringify(RECORDING[0]);
    expect(text).toContain('"credentials":["MODEL_KEY"]');
    expect(text).not.toContain(KEY);
    expect(text).toContain(`"PATH":"${INHERITED}"`);
    expect(text).not.toContain(RECORDED_NODE.PATH);
  });
});

describe("a wire player after its recording's last line", () => {
  it.live("lets the adapter close and stop its process", () =>
    Effect.gen(function* () {
      const { closed, reported } = yield* after(({ held }) =>
        Effect.andThen(
          held.standardInput?.close ?? Effect.void,
          held.terminate ?? Effect.void,
        ),
      );
      expect({ closed, reported }).toEqual({
        closed: "closed",
        reported: "kept",
      });
    }),
  );

  it.live("fails on a write, naming the line the adapter wrote", () =>
    Effect.gen(function* () {
      const { closed, reported } = yield* after(({ held }) =>
        say(held, "more"),
      );
      expect(reported).toContain(LEFT);
      expect(reported).toContain('"say":"more"');
      expect(closed).toContain(LEFT);
    }),
  );

  it.live("fails on a launch", () =>
    Effect.gen(function* () {
      const { reported } = yield* after(({ player }) =>
        player.manager.spawn(request),
      );
      expect(reported).toContain(LEFT);
      expect(reported).toContain('"wire":"launch"');
    }),
  );

  it.live("ends a run at once on a write, before the run's end", () =>
    Effect.gen(function* () {
      const reported: string[] = [];
      yield* Effect.gen(function* () {
        const { held, player } = yield* playedThrough;
        yield* say(held, "more");
        reported.push(yield* told(player.strayed));
      }).pipe(Effect.scoped, Effect.exit);
      expect(reported.join("")).toContain(LEFT);
    }),
  );

  it.live("fails the scope on a write the adapter makes while it closes", () =>
    Effect.gen(function* () {
      const { closed, reported } = yield* after(({ held }) =>
        Effect.addFinalizer(() => Effect.ignore(say(held, "late"))),
      );
      expect(reported).toBe("kept");
      expect(closed).toContain(LEFT);
      expect(closed).toContain('"say":"late"');
    }),
  );
});
