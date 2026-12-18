import { Effect, References } from "effect";
import { describe, expect, it } from "vitest";

import {
  CurrentNodeSettings,
  CurrentRuntimeSettings,
} from "./node-settings.js";
import { RUNTIME_PROFILE_WARNING, withProcessSettings } from "./settings.js";
import { scriptedProcess } from "./testing/scripted-process.js";

const HOME = "/srv/maia";
const FILE = `${HOME}/config.toml`;

const OWN = `${HOME}/profiles/b/config.toml`;

/** Runs a command that reports the log level it sees, under a scripted config.toml. */
const start = async (
  config?: string,
  informational = false,
  profile?: {
    readonly files: Readonly<Record<string, string>>;
    readonly name: string;
  },
) => {
  const reported: string[] = [];
  const levels: string[] = [];
  const panelOrigins: (string | undefined)[] = [];
  const roots: (string | undefined)[] = [];
  const code = await Effect.runPromise(
    withProcessSettings(
      {
        informational,
        ...(profile === undefined ? {} : { profile: profile.name }),
      },
      (message) => {
        reported.push(message);
      },
    )(
      Effect.gen(function* () {
        levels.push(yield* References.MinimumLogLevel);
        panelOrigins.push((yield* CurrentNodeSettings).panelOrigin);
        roots.push((yield* CurrentRuntimeSettings).root);
        return 0;
      }),
    ).pipe(
      Effect.provide(
        scriptedProcess({
          environment: { ["MAIA_HOME"]: HOME },
          files: {
            ...(config === undefined ? {} : { [FILE]: config }),
            ...profile?.files,
          },
        }),
      ),
    ),
  );
  return { code, levels, panelOrigins, reported, roots };
};

const levelFor = async (config?: string) => {
  const outcome = await start(config);
  return outcome.levels;
};

describe("settings at start", () => {
  it("gives the command the log level of config.toml, info when the file sets none", async () => {
    expect(await levelFor('[log]\nlevel = "warn"\n')).toEqual(["Warn"]);
    expect(await levelFor('[log]\nlevel = "debug"\n')).toEqual(["Debug"]);
    expect(await levelFor()).toEqual(["Info"]);
  });

  it("refuses an invalid log level before the command runs, naming the key and the line", async () => {
    const outcome = await start('[log]\nlevel = "loud"\n');
    expect(outcome.code).toBe(70);
    expect(outcome.levels).toEqual([]);
    expect(outcome.reported).toEqual([
      `${FILE}:2: log.level: Expected "error" | "warn" | "info" | "debug"\n`,
    ]);
  });

  it("refuses an invalid network setting the same way", async () => {
    const outcome = await start('[network]\nhttps_proxy = "proxy"\n');
    expect(outcome.code).toBe(70);
    expect(outcome.reported[0]).toContain("network.https_proxy");
  });

  it("gives the command no extra panel origin unless node.panel_origin sets one", async () => {
    const unset = await start();
    const set = await start(
      '[node]\npanel_origin = "https://panel.example.internal:8443"\n',
    );
    expect(unset.panelOrigins).toEqual([undefined]);
    expect(set.panelOrigins).toEqual(["https://panel.example.internal:8443"]);
  });

  it("refuses a node.panel_origin that is not one https origin before the command runs, never printing the value", async () => {
    const values = [
      "http://panel.example.internal",
      "https://panel.example.internal/panel/",
      "https://panel.example.internal?next=1",
      "https://panel.example.internal#code",
      "https://owner:secret@panel.example.internal",
    ];
    const outcomes = await Promise.all(
      values.map((value) => start(`[node]\npanel_origin = "${value}"\n`)),
    );
    outcomes.forEach((outcome) => {
      expect(outcome.code).toBe(70);
      expect(outcome.levels).toEqual([]);
      expect(outcome.reported).toHaveLength(1);
      expect(outcome.reported[0]).toContain(`${FILE}:2: node.panel_origin:`);
      expect(outcome.reported[0]).not.toMatch(/secret|owner|example/u);
    });
  });

  it("gives the command runtime.root of config.toml, none when the file sets none", async () => {
    const unset = await start();
    const set = await start('[runtime]\nroot = "/srv/maia-dev2"\n');
    expect(unset.roots).toEqual([undefined]);
    expect(set.roots).toEqual(["/srv/maia-dev2"]);
    expect(set.reported).toEqual([]);
  });

  it("refuses a relative runtime.root before the command runs, naming the key", async () => {
    const outcome = await start('[runtime]\nroot = "maia"\n');
    expect(outcome.code).toBe(70);
    expect(outcome.roots).toEqual([]);
    expect(outcome.reported[0]).toContain(`${FILE}:2: runtime.root:`);
  });

  it("warns once of a deprecated runtime.profile and runs the command, which the key does not change", async () => {
    const outcome = await start('[runtime]\nprofile = "work"\n');
    expect(outcome.code).toBe(0);
    expect(outcome.reported).toEqual([RUNTIME_PROFILE_WARNING]);
    expect(outcome.roots).toEqual([undefined]);
  });

  it("lets a command that prints help or the version alone run when config.toml is broken, and refuses any other", async () => {
    const printing = await start("not toml [", true);
    const other = await start("not toml [");
    expect(printing.code).toBe(0);
    expect(printing.reported).toEqual([]);
    expect(other.code).toBe(70);
  });

  it("gives a named profile its own config.toml, whole, and warns once when it has none", async () => {
    const shared = '[log]\nlevel = "warn"\n';
    const own = await start(shared, false, {
      files: { [OWN]: '[log]\nlevel = "debug"\n' },
      name: "b",
    });
    expect([own.code, own.levels, own.reported]).toEqual([0, ["Debug"], []]);
    const fallback = await start(shared, false, { files: {}, name: "b" });
    expect(fallback.levels).toEqual(["Warn"]);
    expect(fallback.reported).toEqual([
      `${OWN} does not exist, so this profile reads ${FILE} for this canary only; create ${OWN} now, as a later canary stops a profile that has none.\n`,
    ]);
  });

  it("refuses a named profile whose file is broken, naming it, while the default profile still starts", async () => {
    const shared = '[log]\nlevel = "warn"\n';
    const broken = await start(shared, false, {
      files: { [OWN]: '[log]\nlevel = "loud"\n' },
      name: "b",
    });
    expect(broken.code).toBe(70);
    expect(broken.levels).toEqual([]);
    expect(broken.reported).toEqual([
      `${OWN}:2: log.level: Expected "error" | "warn" | "info" | "debug"\n`,
    ]);
    const other = await start(shared, false, {
      files: { [OWN]: '[log]\nlevel = "loud"\n' },
      name: "default",
    });
    expect([other.code, other.levels]).toEqual([0, ["Warn"]]);
  });
});
