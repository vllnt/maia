import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, type Scope } from "effect";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
} from "../../../runtime/process/resource/index.js";

import { makeTrace } from "./trace.js";
import { makeWireCodec, type WireLine } from "./wire.js";
import { makeWirePlayer, type WirePlayer } from "./wire-replay.js";

const request: ProcessResourceLaunchRequest = {
  arguments_: ["serve"],
  environment: {},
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

/** A recording of one process: the adapter launches it and writes one line, and the process answers. */
const RECORDING: readonly WireLine[] = [
  { arguments: ["serve"], environment: [], process: 1, wire: "launch" },
  { frame: { say: "first" }, process: 1, wire: "in" },
  { frame: { said: "first" }, process: 1, wire: "out" },
];

type Played = { readonly held: ManagedProcess; readonly player: WirePlayer };

const say = (held: ManagedProcess, word: string) =>
  held.standardInput?.write(
    new TextEncoder().encode(`${JSON.stringify({ say: word })}\n`),
  ) ?? Effect.void;

/** A player of the recording, and the process an adapter holds once it did what the recording holds. */
const playedThrough = Effect.gen(function* () {
  const codec = makeWireCodec([], (text) => text);
  const trace = makeTrace();
  trace.add({ do: "start" });
  const player = yield* makeWirePlayer({
    codec,
    label: "test",
    trace,
    wire: RECORDING.map((line) => ({ at: 1, text: codec.recorded(line) })),
  });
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
