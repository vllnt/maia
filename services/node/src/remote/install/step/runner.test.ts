import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect } from "vitest";

import {
  keyValues,
  REMOTE_DIAGNOSTIC_PREFIX,
  REMOTE_REFUSAL_EXIT,
  scriptNonce,
} from "../../host/index.js";
import {
  localHostLayer,
  makeTestHome,
  removeTestHome,
  type TestHome,
} from "../../testing/host.js";
import { SECRET, sshAnswering } from "../testing/ssh.js";

import { listedValues, runStep } from "./runner.js";

describe("step output", () => {
  it("reads key=value lines and repeated keys", () => {
    const stdout = "changed=1\nremoved=versions/a\nremoved=runtime/b\nnoise\n";
    expect(keyValues(stdout).get("changed")).toBe("1");
    expect(
      listedValues(stdout, "removed", new Set(["versions/a", "runtime/b"])),
    ).toEqual(["versions/a", "runtime/b"]);
  });

  it("lists only the values a step was asked to print", () => {
    const stdout = `removed=versions/a\nremoved=${SECRET}\nremoved=runtime/b\n`;
    expect(listedValues(stdout, "removed", new Set(["versions/a"]))).toEqual([
      "versions/a",
    ]);
  });

  it.effect("names the lock holder with 32 hexadecimal digits every time", () =>
    Effect.forEach(Array.from({ length: 500 }), () => scriptNonce).pipe(
      Effect.map((nonces) => {
        expect(nonces.every((nonce) => /^[a-f0-9]{32}$/u.test(nonce))).toBe(
          true,
        );
        expect(new Set(nonces).size).toBe(500);
      }),
    ),
  );
});

const failureOf = (exitCode: number, stderr: string) =>
  runStep("Probe", "true").pipe(
    Effect.flip,
    Effect.provide(sshAnswering(exitCode, stderr)),
  );

describe("a step that ssh could not run", () => {
  it.effect(
    "tells the operator to add an untrusted host key with the destination ssh was given",
    () =>
      failureOf(
        255,
        "No ED25519 host key is known for vps and you have requested strict checking.\nHost key verification failed.\n",
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toContain(
            "Probe failed on ssh:ubuntu@vps (exit 255).",
          );
          expect(error.message).toContain(
            'Verify its fingerprint, add it with "ssh ubuntu@vps", then retry.',
          );
          expect(error.message).not.toContain("ssh ssh:");
          expect(error.detail).toBeUndefined();
        }),
      ),
  );

  it.effect(
    "names a known failure in fixed words and shows nothing ssh printed",
    () =>
      failureOf(
        255,
        `debug1: ${SECRET}\nssh: connect to host vps port 22: Connection refused\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toContain("The host refused the connection.");
          expect(error.message).not.toMatch(/host key/iu);
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
          expect(error.detail).toBeUndefined();
        }),
      ),
  );

  it.effect("shows nothing ssh printed when it does not know the failure", () =>
    failureOf(255, `kex_exchange_identification: ${SECRET}\n`).pipe(
      Effect.map((error) => {
        expect(error.message).toContain("connect with ssh to see why");
        expect(JSON.stringify(error)).not.toMatch(
          /SECRET123|\/home\/maia|token=|kex/u,
        );
      }),
    ),
  );
});

const LINE = REMOTE_DIAGNOSTIC_PREFIX;

const UNEXPLAINED_65 =
  "Probe failed on ssh:ubuntu@vps (exit 65). The remote command failed; its own output is not shown.";

describe("a step that failed on the host", () => {
  it.effect(
    "words a refusal in Maia's own sentence for the ID the script wrote",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${SECRET}\nsystemctl: ${SECRET}\n${LINE}systemdReloadFailed\ntail ${SECRET}\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toBe(
            "Probe failed on ssh:ubuntu@vps (exit 65).",
          );
          expect(error.detail).toBe("systemd could not reload its units.");
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
        }),
      ),
  );

  it.effect("drops a prefixed line whose text is not a known ID", () =>
    Effect.forEach(
      [
        SECRET,
        "sk-live-secret",
        "systemdReloadFailed token=abc",
        "1: systemctl: not found",
        "__proto__",
        "constructor",
        "toString",
        "",
      ],
      (text) =>
        failureOf(REMOTE_REFUSAL_EXIT, `${LINE}${text}\n`).pipe(
          Effect.map((error) => {
            expect(error.message).toBe(UNEXPLAINED_65);
            expect(error.detail).toBeUndefined();
            expect(JSON.stringify(error)).not.toMatch(
              /SECRET123|sk-live-secret|token=|Object|native/u,
            );
          }),
        ),
    ),
  );

  it.effect(
    "takes the script's own refusal, the last ID, over an earlier forged one",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${LINE}lockHeld\n${LINE}systemdReloadFailed\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.detail).toBe("systemd could not reload its units.");
        }),
      ),
  );

  it.effect(
    "shows nothing when the last prefixed line is not an ID, since the script's own comes last",
    () =>
      failureOf(
        REMOTE_REFUSAL_EXIT,
        `${LINE}systemdReloadFailed\n${LINE}${SECRET}\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_65);
        }),
      ),
  );

  it.effect(
    "shows nothing a command printed when the script wrote no line of its own",
    () =>
      failureOf(
        1,
        `Failed to restart: ${SECRET}\nHost key verification failed\n`,
      ).pipe(
        Effect.map((error) => {
          expect(error.message).toBe(
            "Probe failed on ssh:ubuntu@vps (exit 1). The remote command failed; its own output is not shown.",
          );
          expect(error.detail).toBeUndefined();
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=|host key/iu,
          );
        }),
      ),
  );

  it.effect("trusts a Maia line only from a script that refused", () =>
    failureOf(1, `${LINE}systemdReloadFailed\n`).pipe(
      Effect.map((error) => {
        expect(error.detail).toBeUndefined();
        expect(error.message).toContain("its own output is not shown");
      }),
    ),
  );
});

/** The bootstrap shell is itself named `maia-remote`, so its own errors carry the prefix. */
describe("a step that failed in the real shell", () => {
  let home: TestHome;

  beforeAll(async () => {
    home = await makeTestHome({ fakeSystemctl: false });
  });

  afterAll(async () => {
    await removeTestHome(home);
  });

  const failing = (script: string) =>
    runStep("Probe", script).pipe(
      Effect.flip,
      Effect.provide(localHostLayer(home)),
    );

  const UNEXPLAINED_LOCAL =
    "Probe failed on local (exit 65). The remote command failed; its own output is not shown.";

  it.live(
    "drops the error the shell wrote for a command that is not installed",
    () =>
      failing("command-that-is-not-installed || exit 65").pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_LOCAL);
          expect(JSON.stringify(error)).not.toContain("not-installed");
        }),
      ),
  );

  it.live(
    "drops a prefixed secret a command printed before the script refused",
    () =>
      failing(`printf '${LINE}%s\\n' '${SECRET}' >&2; exit 65`).pipe(
        Effect.map((error) => {
          expect(error.detail).toBeUndefined();
          expect(error.message).toBe(UNEXPLAINED_LOCAL);
          expect(JSON.stringify(error)).not.toMatch(
            /SECRET123|\/home\/maia|token=/u,
          );
        }),
      ),
  );

  it.live("words the refusal the script's own fail wrote", () =>
    failing(
      `printf '${LINE}%s\\n' '${SECRET}' >&2; fail() { printf '${LINE}%s\\n' "$1" >&2; exit 65; }; fail symbolicLink`,
    ).pipe(
      Effect.map((error) => {
        expect(error.detail).toBe(
          "A path Maia manages is a symbolic link; Maia never follows one.",
        );
        expect(JSON.stringify(error)).not.toMatch(/SECRET123|token=/u);
      }),
    ),
  );
});
