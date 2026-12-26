import { spawn } from "node:child_process";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { execFilePromise } from "../native-host/index.js";

import {
  InspectionFailure,
  makePs,
  ownedEntries,
  type Ps,
} from "./process-inspection.js";

const TOOL = "/usr/bin/tool";
const OWNER = 100;
const FOREIGN_ENVIRONMENT = "FOREIGN_SECRET=another-process-environment";

const LISTING = [
  "    1     0 /sbin/launchd",
  "  100     1 /usr/bin/node",
  "  200   100 /bin/helper-host",
  "  300   200 /usr/bin/tool",
  "  400     1 /usr/bin/tool",
  "  500   999 /usr/bin/tool",
  "  600   200 /usr/bin/other",
].join("\n");

type Script = {
  readonly environment?: string;
  /** The answer to the next identity query for the pid. */
  readonly identities: string[];
};

/** A `ps` that answers from a script and records each call. */
const scripted = (script: Script) => {
  const calls: (readonly string[])[] = [];
  const ps: Ps = (arguments_) => {
    calls.push(arguments_);
    if (arguments_[0]?.startsWith("-ax")) return Effect.succeed(LISTING);
    if (arguments_[0] === "-E")
      return Effect.succeed(
        script.environment ?? `${TOOL} -i ${FOREIGN_ENVIRONMENT}`,
      );
    return Effect.succeed(script.identities.shift() ?? "");
  };
  return { calls, ps };
};

const entries = (ps: Ps) =>
  Effect.runPromise(ownedEntries({ executable: TOOL, ownerPid: OWNER, ps }));

describe("the process inspection", () => {
  it("reads a compact listing and asks for the full entry of its own process only", async () => {
    const { calls, ps } = scripted({
      environment: `${TOOL} -i`,
      identities: ["200 /usr/bin/tool", "200 /usr/bin/tool"],
    });

    const found = await entries(ps);

    expect(found).toEqual([`${TOOL} -i`]);
    expect(calls[0]).toEqual(["-axo", "pid=,ppid=,comm="]);
    expect(
      calls.filter((call) => call.includes("-E")).map((call) => call[3]),
    ).toEqual(["300"]);
  });

  it("asks for no environment of a pid that shows another process", async () => {
    const { calls, ps } = scripted({ identities: ["1 /usr/bin/other"] });

    const found = await entries(ps);

    expect(found).toEqual([]);
    expect(calls.some((call) => call.includes("-E"))).toBe(false);
  });

  it("drops the environment of a pid reused during the query", async () => {
    const { ps } = scripted({
      identities: ["200 /usr/bin/tool", "1 /usr/bin/foreign"],
    });

    const found = await entries(ps);

    expect(JSON.stringify(found)).not.toContain(FOREIGN_ENVIRONMENT);
    expect(found).toEqual([]);
  });

  describe.skipIf(process.platform !== "darwin")("on the host", () => {
    it("fails an inspection without the tool's output", async () => {
      const raw: unknown = await execFilePromise(
        "/bin/ps",
        ["-axo", "pid=,ppid=,comm="],
        { maxBuffer: 2000 },
      ).catch((error: unknown) => error);
      const partial =
        typeof raw === "object" && raw !== null && "stdout" in raw
          ? String(raw.stdout).slice(0, 200)
          : "";

      const failure = await Effect.runPromise(
        Effect.flip(makePs(2000)(["-axo", "pid=,ppid=,comm="])),
      );

      expect(partial.length).toBe(200);
      expect(failure).toBeInstanceOf(InspectionFailure);
      expect(
        JSON.stringify(failure, Object.getOwnPropertyNames(failure)),
      ).not.toContain(partial.slice(0, 100).trim());
    });

    it("finds its own child by the executable path the host lists", async () => {
      const child = spawn("/bin/sleep", ["30"], { env: {}, stdio: "ignore" });
      try {
        const found = await Effect.runPromise(
          ownedEntries({
            executable: "/bin/sleep",
            ownerPid: process.pid,
            ps: makePs(),
          }),
        );

        expect(found.map((entry) => entry.startsWith("/bin/sleep 30"))).toEqual(
          [true],
        );
      } finally {
        child.kill();
      }
    });
  });
});
