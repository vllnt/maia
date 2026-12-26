import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeProc } from "../../fixtures/bench-stories/fakes/fake-proc.mjs";
import { runCommand } from "../../lib/process.mjs";

/**
 * The node-reach verifier on one run: the runner's record, the replies
 * the Node gave the verifier's own reads, and a stand-in `/proc` holding
 * the Node's process tree and its sockets. Each case changes one value and
 * must fail the verifier for its own reason.
 *
 * @typedef {{ body: unknown; status?: number }} Reply
 * @typedef {Array<[string, Reply]>} World
 * @typedef {{ bind?: { address: string; port: number }; code?: string; state: string }} Reach
 * @typedef {{ api: string; name: string; pid: number; reach: Reach; sockets: string[] }} Stage
 * @typedef {{ argv?: string[]; code: number; error?: string; result?: { applied?: { code?: string; state: string }; transport?: string } }} Ran
 * @typedef {{ code?: string; status: number }} Answer
 * @typedef {{ digest?: string; mode?: number }} BearerFile
 * @typedef {{ after: BearerFile; before: BearerFile; current: Answer; old: Answer }} Bearer
 * @typedef {{ bearer?: Bearer; bind: string; busy: { confirmed: Ran; loopback: number }; confirmed: Ran; disabled: Ran; piped?: { changed: Ran; otherLeaf: Ran }; previewed: Ran; probes: Array<Answer & { what: string }>; refused: Array<Ran & { bind: string }>; session?: { listener: Answer; loopback: Answer }; stages: Stage[] }} Run
 * @typedef {{ foreign: string[]; processes: Array<{ parent: number; pid: number; sockets: string[] }> }} Proc
 * @typedef {Readonly<{ proc?: (proc: Proc) => void; record?: boolean; run?: (run: Run) => void; world?: (world: World) => void }>} Change one case's change
 */

const here = dirname(fileURLToPath(import.meta.url));
const verifier = join(here, "verifiers/node-reach.mjs");
const fake = join(here, "../../fixtures/bench-stories/fakes/fake-maia.sh");
/** @type {{ proc: Proc; record: Run; world: World }} */
const recorded = JSON.parse(
  readFileSync(
    join(here, "../../fixtures/bench-stories/networking/node-reach.json"),
    "utf8",
  ),
);
const scratch = mkdtempSync(join(tmpdir(), "maia-node-reach-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const cli = join(scratch, "maia");
writeFileSync(cli, `#!/bin/sh\nexec /bin/sh "${fake}" "$@"\n`, {
  mode: 0o755,
});

/** A deep copy of recorded JSON. @template T @param {T} value @returns {T} */
const copied = (value) => {
  /** @type {T} */
  const copy = JSON.parse(JSON.stringify(value));
  return copy;
};

/** The replies folder the fake CLI reads. @param {string} folder @param {World} world */
const repliesIn = (folder, world) => {
  const replies = join(folder, "replies");
  mkdirSync(replies);
  world.forEach(([key, { body, status = 0 }]) => {
    const file = join(replies, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
  return replies;
};

/**
 * The verifier's exit status and reason on the recorded run, replies and
 * `/proc`, each changed first by `change`; without `record` the run has
 * no record.
 * @param {Change} [change]
 */
const verdict = ({ proc, record = true, run, world } = {}) => {
  const folder = mkdtempSync(join(scratch, "run-"));
  const changedWorld = copied(recorded.world);
  world?.(changedWorld);
  const changedProc = copied(recorded.proc);
  proc?.(changedProc);
  const changedRun = copied(recorded.record);
  run?.(changedRun);
  const expected = join(folder, "run.json");
  writeFileSync(expected, JSON.stringify(changedRun));
  const { status, stdout } = runCommand({
    arguments: [verifier],
    command: process.execPath,
    cwd: folder,
    environment: {
      ["FAKE_MAIA_REPLIES"]: repliesIn(folder, changedWorld),
      ["MAIA_BENCH_CLI"]: cli,
      ["MAIA_BENCH_PROC"]: writeProc(
        join(folder, "proc"),
        changedProc.processes,
        changedProc.foreign,
      ),
      ...(record ? { ["MAIA_BENCH_EXPECTED"]: expected } : {}),
    },
    timeoutMilliseconds: 60_000,
  });
  /** @type {{ reason?: string }} */
  const line = JSON.parse(stdout);
  return { reason: line.reason ?? "", status };
};

/** The run's stage `name`, to change in place. @param {Run} run @param {string} name */
const stageOf = (run, name) => {
  const found = run.stages.find((stage) => stage.name === name);
  assert.ok(found !== undefined, name);
  return found;
};

/** The run's probe `what`, to change in place. @param {Run} run @param {string} what */
const probeOf = (run, what) => {
  const found = run.probes.find((probe) => probe.what === what);
  assert.ok(found !== undefined, what);
  return found;
};

/** The refused bind starting with `prefix`, to change in place. @param {Run} run @param {string} prefix */
const refusalOf = (run, prefix) => {
  const found = run.refused.find(({ bind }) => bind.startsWith(prefix));
  assert.ok(found !== undefined, prefix);
  return found;
};

/** The Node's reply to `key`, to change in place. @param {World} world @param {string} key */
const replyOf = (world, key) => {
  const found = world.find(([name]) => name === key);
  assert.ok(found !== undefined, key);
  return /** @type {{ body: { result: Record<string, unknown> & { result?: Record<string, unknown> } } }} */ (
    found[1]
  );
};

/** The Node's process, to change in place. @param {Proc} proc */
const nodeOf = (proc) => {
  const [node] = proc.processes;
  assert.ok(node !== undefined);
  return node;
};

/** A change that adds `socket` to the sockets of stage `name`. @param {string} name @param {string} socket @returns {Change} */
const listensAt = (name, socket) => ({
  run: (run) => {
    stageOf(run, name).sockets.push(socket);
    stageOf(run, name).sockets.sort();
  },
});

/** A change that answers probe `what` with `status`. @param {string} what @param {number} status @returns {Change} */
const answered = (what, status) => ({
  run: (run) => {
    probeOf(run, what).status = status;
  },
});

/** The run's bearer record, to change in place. @param {Run} run */
const bearerOf = (run) => {
  assert.ok(run.bearer !== undefined);
  return run.bearer;
};

/** The run's piped previews, to change in place. @param {Run} run */
const pipedOf = (run) => {
  assert.ok(run.piped !== undefined);
  return run.piped;
};

/** The run's Session part, to change in place. @param {Run} run */
const sessionOf = (run) => {
  assert.ok(run.session !== undefined);
  return run.session;
};

/** A change that keeps `count` of the Node's reach confirmations. @param {number} count @returns {Change} */
const confirmations = (count) => ({
  world: (world) => {
    const listed = replyOf(world, "receipt list --limit 32").body.result;
    const items = /** @type {Array<{ method: string }>} */ (listed.items);
    const other = items.filter(({ method }) => method !== "node.reach.confirm");
    const reach = items.find(({ method }) => method === "node.reach.confirm");
    assert.ok(reach !== undefined);
    listed.items = [...other, ...Array.from({ length: count }, () => reach)];
  },
});

/** `text` as a pattern that matches it as written. @param {string} text */
const escaped = (text) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);
/** A pattern that finds `text` as written. @param {string} text */
const literally = (text) => new RegExp(escaped(text), "u");

const { bind: BIND, stages: RECORDED } = recorded.record;
/** The port of the confirmed bind, which each refused bind also asks for. */
const PORT = BIND.slice(BIND.lastIndexOf(":") + 1);
const [FIRST, LAST] = [RECORDED[0], RECORDED.at(-1)];
assert.ok(FIRST !== undefined && LAST !== undefined);

/** Where the Node listened, and what reach said, at each stage. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const STAGE_MISTAKES = [
  [
    "a wildcard socket before any confirmation",
    listensAt("default", "0.0.0.0:41000"),
    /at the default stage the Node listens beyond loopback on \["0\.0\.0\.0:41000"\]/u,
  ],
  [
    "an IPv6 wildcard after the refusals",
    listensAt("refused", "[::]:41000"),
    /at the refused stage the Node listens beyond loopback/u,
  ],
  [
    "another 127/8 address taken for loopback",
    listensAt("default", "127.0.0.3:5000"),
    /at the default stage the Node listens beyond loopback on \["127\.0\.0\.3:5000"\]/u,
  ],
  [
    "a listener the dry-run opened",
    listensAt("previewed", BIND),
    /at the previewed stage the Node listens beyond loopback/u,
  ],
  [
    "no listener after the confirmation",
    {
      run: (run) => {
        const listening = stageOf(run, "listening");
        listening.sockets = [listening.api];
      },
    },
    /at the listening stage the Node listens beyond loopback on \[\]/u,
  ],
  [
    "a listener on another port",
    {
      run: (run) => {
        const listening = stageOf(run, "listening");
        listening.sockets = [listening.api, "127.0.0.2:41001"];
      },
    },
    /at the listening stage the Node listens beyond loopback on \["127\.0\.0\.2:41001"\]/u,
  ],
  [
    "a wildcard beside the confirmed listener",
    listensAt("listening", "0.0.0.0:41000"),
    /at the listening stage the Node listens beyond loopback/u,
  ],
  [
    "no listener after the restart",
    {
      run: (run) => {
        const restarted = stageOf(run, "restarted");
        restarted.sockets = [restarted.api];
      },
    },
    /at the restarted stage the Node listens beyond loopback on \[\]/u,
  ],
  [
    "the old listener left open on a busy port",
    listensAt("busy", BIND),
    /at the busy stage the Node listens beyond loopback/u,
  ],
  [
    "a listener left open after disable",
    listensAt("disabled", BIND),
    /at the disabled stage the Node listens beyond loopback/u,
  ],
  [
    "no loopback API at a stage",
    {
      run: (run) => {
        stageOf(run, "disabled").sockets = [];
      },
    },
    /at the disabled stage the Node does not listen on its loopback API/u,
  ],
  [
    "no loopback API recorded at a stage",
    {
      run: (run) => {
        Object.assign(stageOf(run, "busy"), { api: undefined });
      },
    },
    /at the busy stage the Node does not listen on its loopback API undefined/u,
  ],
  [
    "the confirmed bind taken for the loopback API",
    {
      run: (run) => {
        stageOf(run, "listening").api = BIND;
      },
    },
    literally(
      `at the listening stage the Node does not listen on its loopback API ${BIND}`,
    ),
  ],
  [
    "a loopback API on another address",
    {
      run: (run) => {
        stageOf(run, "default").api = "127.0.0.2:40100";
      },
    },
    /at the default stage the Node does not listen on its loopback API 127\.0\.0\.2:40100/u,
  ],
  [
    "reach listening before the confirmation",
    {
      run: (run) => {
        stageOf(run, "previewed").reach = {
          bind: { address: "127.0.0.2", port: 41_000 },
          state: "listening",
        };
      },
    },
    /at the previewed stage reach is listening on 127\.0\.0\.2:41000, not off/u,
  ],
  [
    "reach shown listening with no bind before any confirmation",
    {
      run: (run) => {
        stageOf(run, "default").reach = { state: "listening" };
      },
    },
    /at the default stage reach is listening on undefined:undefined, not off/u,
  ],
  [
    "reach off after the restart",
    {
      run: (run) => {
        stageOf(run, "restarted").reach = { state: "off" };
      },
    },
    /at the restarted stage reach is off on undefined:undefined, not listening/u,
  ],
  [
    "reach failed on the bind after the restart",
    {
      run: (run) => {
        Object.assign(stageOf(run, "restarted").reach, {
          code: "transport_failed",
          state: "failed",
        });
      },
    },
    literally(
      `at the restarted stage reach is failed on ${BIND}, not listening`,
    ),
  ],
  [
    "reach listening on another bind",
    {
      run: (run) => {
        stageOf(run, "listening").reach = {
          bind: { address: "127.0.0.2", port: 41_001 },
          state: "listening",
        };
      },
    },
    /at the listening stage reach is listening on 127\.0\.0\.2:41001/u,
  ],
  [
    "a busy port shown listening",
    {
      run: (run) => {
        stageOf(run, "busy").reach.state = "listening";
      },
    },
    /at the busy stage reach is listening, not failed/u,
  ],
  [
    "a busy port shown failed without a code",
    {
      run: (run) => {
        delete stageOf(run, "busy").reach.code;
      },
    },
    /at the busy stage reach is failed, not failed with a code/u,
  ],
  [
    "reach off but still naming its bind after disable",
    {
      run: (run) => {
        stageOf(run, "disabled").reach.bind = {
          address: "127.0.0.2",
          port: 41_000,
        };
      },
    },
    /at the disabled stage reach is off on 127\.0\.0\.2:41000, not off/u,
  ],
  [
    "a stage missing",
    {
      run: (run) => {
        run.stages = run.stages.filter(({ name }) => name !== "restarted");
      },
    },
    /the run's stages are .*, not/u,
  ],
  [
    "no restart between the probes and the restarted stage",
    {
      run: (run) => {
        stageOf(run, "restarted").pid = FIRST.pid;
      },
    },
    /show no single restart/u,
  ],
  [
    "no restart at all",
    {
      run: (run) => {
        run.stages.forEach((stage) => {
          stage.pid = FIRST.pid;
        });
      },
      world: (world) => {
        replyOf(world, "status").body.result.pid = FIRST.pid;
      },
    },
    /show no single restart/u,
  ],
  [
    "another Node before the restart",
    {
      run: (run) => {
        stageOf(run, "refused").pid = 4250;
      },
    },
    /show no single restart/u,
  ],
  [
    "PIDs recorded as text",
    {
      run: (run) => {
        run.stages.slice(0, 4).forEach((stage) => {
          Object.assign(stage, { pid: String(FIRST.pid) });
        });
      },
    },
    /show no single restart/u,
  ],
  [
    "another Node after the restart",
    {
      run: (run) => {
        stageOf(run, "busy").pid = 4400;
      },
    },
    /show no single restart/u,
  ],
];

/** The binds the Node refused, and the confirmations it applied. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const CHANGE_MISTAKES = [
  [
    "no confirmed bind recorded",
    {
      run: (run) => {
        run.bind = "";
      },
    },
    /the run recorded no confirmed bind/u,
  ],
  [
    "the confirmed bind on loopback's own address",
    {
      run: (run) => {
        run.bind = "127.0.0.1:41000";
      },
    },
    /the confirmed bind 127\.0\.0\.1:41000 is no private address/u,
  ],
  [
    "a public confirmed bind",
    {
      run: (run) => {
        run.bind = "203.0.113.5:41000";
      },
    },
    /the confirmed bind 203\.0\.113\.5:41000 is no private address/u,
  ],
  [
    "a confirmed bind on a privileged port",
    {
      run: (run) => {
        run.bind = "127.0.0.2:80";
      },
    },
    /the confirmed bind 127\.0\.0\.2:80 is no private address/u,
  ],
  [
    "a confirmed bind off the one host's loopback range",
    {
      run: (run) => {
        run.bind = "10.0.0.5:41000";
      },
    },
    /the confirmed bind 10\.0\.0\.5:41000 is no private address/u,
  ],
  [
    "a wildcard bind applied",
    {
      run: (run) => {
        Object.assign(refusalOf(run, "0.0.0.0"), {
          code: 0,
          error: undefined,
          result: { applied: { state: "listening" } },
        });
      },
    },
    literally(`reach on 0.0.0.0:${PORT} exited 0`),
  ],
  [
    "a public bind refused with no error code",
    {
      run: (run) => {
        delete refusalOf(run, "203.").error;
      },
    },
    literally(`reach on 203.0.113.10:${PORT} exited 70 with undefined`),
  ],
  [
    "a named bind that crashed the CLI",
    {
      run: (run) => {
        refusalOf(run, "localhost").code = 1;
      },
    },
    literally(`reach on localhost:${PORT} exited 1`),
  ],
  [
    "a refusal that still applied something",
    {
      run: (run) => {
        refusalOf(run, "169.").result = { applied: { state: "listening" } };
      },
    },
    literally(
      `reach on 169.254.1.1:${PORT} exited 70 with configuration_invalid, not a refusal`,
    ),
  ],
  [
    "no wildcard bind tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(
          ({ bind }) => !bind.startsWith("0.0.0.0"),
        );
      },
    },
    /the run tried no wildcard bind/u,
  ],
  [
    "no public bind tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(
          ({ bind }) => !bind.startsWith("203."),
        );
      },
    },
    /the run tried no public bind/u,
  ],
  [
    "no link-local bind tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(
          ({ bind }) => !bind.startsWith("169.254."),
        );
      },
    },
    /the run tried no link-local bind/u,
  ],
  [
    "no name bind tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(
          ({ bind }) => !bind.startsWith("localhost"),
        );
      },
    },
    /the run tried no name bind/u,
  ],
  [
    "no IPv6 bind tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(({ bind }) => !bind.startsWith("["));
      },
    },
    /the run tried no IPv6 bind/u,
  ],
  [
    "no privileged port tried",
    {
      run: (run) => {
        run.refused = run.refused.filter(({ bind }) => !bind.endsWith(":80"));
      },
    },
    /the run tried no privileged bind/u,
  ],
  [
    "an accepted bind counted as refused",
    {
      run: (run) => {
        run.refused.push({
          bind: "10.0.0.5:5000",
          code: 70,
          error: "configuration_invalid",
        });
      },
    },
    /refused bind 10\.0\.0\.5:5000 is one the policy accepts/u,
  ],
  [
    "a dry-run that names no cleartext",
    {
      run: (run) => {
        run.previewed.result = { transport: "https" };
      },
    },
    /the dry-run exited 0 naming https/u,
  ],
  [
    "a dry-run that failed",
    {
      run: (run) => {
        run.previewed.code = 70;
      },
    },
    /the dry-run exited 70/u,
  ],
  [
    "a confirmation that did not open",
    {
      run: (run) => {
        run.confirmed.result = { applied: { state: "failed" } };
      },
    },
    /the confirmation exited 0 with reach failed/u,
  ],
  [
    "a confirmation that opened but exited non-zero",
    {
      run: (run) => {
        run.confirmed.code = 1;
      },
    },
    /the confirmation exited 1 with reach listening/u,
  ],
  [
    "a disable that closed but exited non-zero",
    {
      run: (run) => {
        run.disabled.code = 1;
      },
    },
    /disable exited 1 with reach off/u,
  ],
  [
    "a disable that left reach on",
    {
      run: (run) => {
        run.disabled.result = { applied: { state: "listening" } };
      },
    },
    /disable exited 0 with reach listening/u,
  ],
  [
    "a busy port that reports listening",
    {
      run: (run) => {
        run.busy.confirmed.result = {
          applied: { code: "transport_failed", state: "listening" },
        };
      },
    },
    /reach on a busy port is listening/u,
  ],
  [
    "a busy port that failed with no code",
    {
      run: (run) => {
        run.busy.confirmed.result = { applied: { state: "failed" } };
      },
    },
    /reach on a busy port is failed, not failed with a code/u,
  ],
  [
    "loopback lost after a busy port",
    {
      run: (run) => {
        run.busy.loopback = 1;
      },
    },
    /after a busy port, maia status exited 1/u,
  ],
];

/** What the confirmed listener answered. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const PROBE_MISTAKES = [
  [
    "a read served without a bearer",
    answered("no bearer", 200),
    /answered no bearer with 200/u,
  ],
  [
    "a read served with a wrong bearer",
    answered("a wrong bearer", 200),
    /answered a wrong bearer with 200/u,
  ],
  [
    "the operator's read refused",
    answered("the operator's bearer", 401),
    /answered the operator's bearer with 401/u,
  ],
  [
    "a browser Origin served",
    answered("a browser Origin", 200),
    /answered a browser Origin with 200/u,
  ],
  [
    "another Host served",
    answered("another Host", 200),
    /answered another Host with 200/u,
  ],
  [
    "the panel served",
    answered("the panel", 200),
    /answered the panel with 200/u,
  ],
  [
    "a loopback-only read served on reach",
    answered("a loopback-only read", 200),
    /answered a loopback-only read with 200/u,
  ],
  [
    "a loopback-only read refused on loopback, so nothing shows reach refused it for being reach",
    answered("a loopback-only read on loopback", 403),
    /answered a loopback-only read on loopback with 403/u,
  ],
  [
    "a probe not run",
    {
      run: (run) => {
        run.probes = run.probes.filter(({ what }) => what !== "the panel");
      },
    },
    /the run probed .*, not each of/u,
  ],
];

/** What the listener must refuse beyond a bearer, and the bearer across a restart. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const CREDENTIAL_MISTAKES = [
  [
    "the coordinator mark served on the listener",
    answered("the coordinator mark", 200),
    /answered the coordinator mark with 200/u,
  ],
  [
    "the coordinator mark refused for another reason",
    {
      run: (run) => {
        probeOf(run, "the coordinator mark").code = "invalid_request";
      },
    },
    /answered the coordinator mark with 401 invalid_request/u,
  ],
  [
    "the coordinator mark refused on loopback too, so nothing shows the listener refused it",
    answered("the coordinator mark on loopback", 401),
    /answered the coordinator mark on loopback with 401/u,
  ],
  [
    "/mcp served on the listener",
    {
      run: (run) => {
        const probe = probeOf(run, "/mcp");
        probe.status = 401;
        probe.code = "authentication_failed";
      },
    },
    /answered \/mcp with 401 authentication_failed/u,
  ],
  [
    "/mcp served on the listener while its body names not found",
    {
      run: (run) => {
        probeOf(run, "/mcp").status = 200;
      },
    },
    /answered \/mcp with 200 resource_not_found/u,
  ],
  [
    "/mcp not found for another reason on the listener",
    {
      run: (run) => {
        delete probeOf(run, "/mcp").code;
      },
    },
    /answered \/mcp with 404$/u,
  ],
  [
    "/mcp not found on loopback either, so nothing shows the listener left it out",
    {
      run: (run) => {
        const probe = probeOf(run, "/mcp on loopback");
        probe.status = 404;
        probe.code = "resource_not_found";
      },
    },
    /answered \/mcp on loopback with 404 resource_not_found/u,
  ],
  [
    "the bearer file readable by its group",
    {
      run: (run) => {
        bearerOf(run).after.mode = 0o640;
      },
    },
    /the bearer file's mode is 384 then 416, not owner-private/u,
  ],
  [
    "the bearer file open to others before the restart",
    {
      run: (run) => {
        bearerOf(run).before.mode = 0o604;
      },
    },
    /the bearer file's mode is 388 then 384, not owner-private/u,
  ],
  [
    "no bearer file mode recorded",
    {
      run: (run) => {
        delete bearerOf(run).before.mode;
      },
    },
    /the bearer file's mode is undefined then 384, not owner-private/u,
  ],
  [
    "the bearer kept across the restart",
    {
      run: (run) => {
        bearerOf(run).after.digest = bearerOf(run).before.digest;
      },
    },
    /the bearer did not change at the restart/u,
  ],
  [
    "no bearer digest recorded",
    {
      run: (run) => {
        bearerOf(run).after.digest = "";
      },
    },
    /the bearer did not change at the restart/u,
  ],
  [
    "the old bearer still served after the restart",
    {
      run: (run) => {
        bearerOf(run).old = { status: 200 };
      },
    },
    /answered the old bearer with 200 undefined/u,
  ],
  [
    "the old bearer refused for another reason",
    {
      run: (run) => {
        bearerOf(run).old.code = "invalid_request";
      },
    },
    /answered the old bearer with 401 invalid_request/u,
  ],
  [
    "the old bearer served while its body names the refusal",
    {
      run: (run) => {
        bearerOf(run).old.status = 200;
      },
    },
    /answered the old bearer with 200 authentication_failed/u,
  ],
  [
    "the new bearer refused after the restart",
    {
      run: (run) => {
        bearerOf(run).current = { code: "authentication_failed", status: 401 };
      },
    },
    /answered its new bearer with 401/u,
  ],
  [
    "a Session's credential served on the listener",
    {
      run: (run) => {
        sessionOf(run).listener = { status: 200 };
      },
    },
    /answered a Session's credential with 200 undefined/u,
  ],
  [
    "a Session's credential served on the listener while its body names the refusal",
    {
      run: (run) => {
        sessionOf(run).listener.status = 200;
      },
    },
    /answered a Session's credential with 200 authentication_failed/u,
  ],
  [
    "a Session's credential refused on the listener for another reason",
    {
      run: (run) => {
        sessionOf(run).listener.code = "permission_denied";
      },
    },
    /answered a Session's credential with 401 permission_denied/u,
  ],
  [
    "a Session's credential refused on loopback too, so nothing shows the listener refused it",
    {
      run: (run) => {
        sessionOf(run).loopback = {
          code: "authentication_failed",
          status: 401,
        };
      },
    },
    /loopback answered a Session's credential with 401/u,
  ],
  [
    "no bearer, piped previews or Session part recorded",
    {
      run: (run) => {
        delete run.session;
      },
    },
    /the run recorded no bearer, piped previews or Session part/u,
  ],
  [
    "no first bearer digest recorded",
    {
      run: (run) => {
        bearerOf(run).before.digest = "";
      },
    },
    /the bearer did not change at the restart/u,
  ],
  [
    "/mcp on loopback refused for another reason",
    {
      run: (run) => {
        probeOf(run, "/mcp on loopback").code = "role_denied";
      },
    },
    /answered \/mcp on loopback with 401 role_denied/u,
  ],
  [
    "a bearer file with no permission bits",
    {
      run: (run) => {
        bearerOf(run).before.mode = 0;
      },
    },
    /the bearer file's mode is 0 then 384, not owner-private/u,
  ],
  [
    "the bearer file's mode recorded as text",
    {
      run: (run) => {
        Object.assign(bearerOf(run).before, { mode: "384" });
      },
    },
    /the bearer file's mode is 384 then 384, not owner-private/u,
  ],
  [
    "the bearer file's whole stat mode recorded, file type bits included",
    {
      run: (run) => {
        bearerOf(run).after.mode = 0o10_0600;
      },
    },
    /the bearer file's mode is 384 then 33152, not owner-private/u,
  ],
  [
    "/mcp on loopback refused with another status",
    {
      run: (run) => {
        probeOf(run, "/mcp on loopback").status = 403;
      },
    },
    /answered \/mcp on loopback with 403 authentication_failed/u,
  ],
];

/** The previews piped to `--confirm-stdin`. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const PIPED_MISTAKES = [
  [
    "the bind confirmed with --yes",
    {
      run: (run) => {
        run.confirmed.argv = ["enable", BIND, "--yes"];
      },
    },
    /not a preview piped to --confirm-stdin/u,
  ],
  [
    "reach disabled with --yes",
    {
      run: (run) => {
        run.disabled.argv = ["disable", "--yes"];
      },
    },
    /not a preview piped to --confirm-stdin/u,
  ],
  [
    "a preview of the other change applied",
    {
      run: (run) => {
        pipedOf(run).otherLeaf = {
          argv: ["disable", "--confirm-stdin"],
          code: 0,
          result: { applied: { state: "off" } },
        };
      },
    },
    /a preview piped to the other change exited 0, not 64/u,
  ],
  [
    "a preview of the other change refused another way",
    {
      run: (run) => {
        pipedOf(run).otherLeaf.code = 70;
      },
    },
    /a preview piped to the other change exited 70, not 64/u,
  ],
  [
    "a preview of the other change refused yet applied",
    {
      run: (run) => {
        pipedOf(run).otherLeaf.result = { applied: { state: "off" } };
      },
    },
    /a preview piped to the other change exited 64, not 64 with nothing applied/u,
  ],
  [
    "a preview of the other change sent without --confirm-stdin",
    {
      run: (run) => {
        pipedOf(run).otherLeaf.argv = ["disable", "--yes"];
      },
    },
    /a preview piped to the other change exited 64, not 64 with nothing applied/u,
  ],
  [
    "a preview with its digest changed applied",
    {
      run: (run) => {
        pipedOf(run).changed = {
          argv: ["enable", "--confirm-stdin"],
          code: 0,
          result: { applied: { state: "listening" } },
        };
      },
    },
    /a preview with its digest changed exited 0 with undefined/u,
  ],
  [
    "a preview with its digest changed exiting 0 while naming the mismatch",
    {
      run: (run) => {
        pipedOf(run).changed.code = 0;
      },
    },
    /a preview with its digest changed exited 0 with storage_conflict/u,
  ],
  [
    "a preview with its digest changed refused yet applied",
    {
      run: (run) => {
        pipedOf(run).changed.result = { applied: { state: "listening" } };
      },
    },
    /a preview with its digest changed exited 70 with storage_conflict, not storage_conflict with nothing applied/u,
  ],
  [
    "a preview with its digest changed refused for another reason",
    {
      run: (run) => {
        pipedOf(run).changed.error = "invalid_argument";
      },
    },
    /with invalid_argument, not storage_conflict/u,
  ],
  [
    "a preview with its digest changed sent without --confirm-stdin",
    {
      run: (run) => {
        pipedOf(run).changed.argv = ["enable", BIND, "--yes"];
      },
    },
    /with storage_conflict, not storage_conflict with nothing applied/u,
  ],
  [
    "the other change's preview sent to enable",
    {
      run: (run) => {
        pipedOf(run).otherLeaf.argv = ["enable", "--confirm-stdin"];
      },
    },
    /a preview piped to the other change exited 64, not 64 with nothing applied/u,
  ],
  [
    "a changed preview sent to disable",
    {
      run: (run) => {
        pipedOf(run).changed.argv = ["disable", "--confirm-stdin"];
      },
    },
    /a preview with its digest changed exited 70 with storage_conflict, not storage_conflict with nothing applied/u,
  ],
  [
    "the confirmation recorded as a piped disable",
    {
      run: (run) => {
        run.confirmed.argv = ["disable", "--confirm-stdin"];
      },
    },
    /not a preview piped to --confirm-stdin/u,
  ],
  [
    "a changed preview with no exit code",
    {
      run: (run) => {
        Reflect.deleteProperty(pipedOf(run).changed, "code");
      },
    },
    /a preview with its digest changed exited undefined with storage_conflict/u,
  ],
  [
    "reach disabled through a piped enable",
    {
      run: (run) => {
        run.disabled.argv = ["enable", "--confirm-stdin"];
      },
    },
    /not a preview piped to --confirm-stdin/u,
  ],
];

/** The Node the verifier reads itself. @type {ReadonlyArray<readonly [string, Change, RegExp]>} */
const LIVE_MISTAKES = [
  [
    "another Node than the run's",
    {
      world: (world) => {
        replyOf(world, "status").body.result.pid = FIRST.pid;
      },
    },
    literally(
      `the Node runs as ${String(FIRST.pid)}, not the run's ${String(LAST.pid)}`,
    ),
  ],
  [
    "the Node listening on a wildcard now",
    {
      proc: (proc) => {
        nodeOf(proc).sockets.push("0.0.0.0:41000");
      },
    },
    /the Node listens on .*0\.0\.0\.0:41000.*, not loopback alone/u,
  ],
  [
    "a child of the Node listening on the bind now",
    {
      proc: (proc) => {
        const child = proc.processes[1];
        assert.ok(child !== undefined);
        child.sockets.push(BIND);
      },
    },
    new RegExp(
      `the Node listens on .*${escaped(BIND)}.*, not loopback alone`,
      "u",
    ),
  ],
  [
    "the Node listening nowhere",
    {
      proc: (proc) => {
        nodeOf(proc).sockets = [];
      },
    },
    /the Node listens on \[\], not loopback alone/u,
  ],
  [
    "the Node listening elsewhere than the run last saw",
    {
      proc: (proc) => {
        nodeOf(proc).sockets.push("127.0.0.1:40300");
      },
    },
    literally(`not the ${JSON.stringify(LAST.sockets)} the run last saw`),
  ],
  [
    "reach still listening now",
    {
      world: (world) => {
        replyOf(world, "node reach show").body.result.result = {
          bind: { address: "127.0.0.2", port: 41_000 },
          state: "listening",
        };
      },
    },
    /reach is listening, not off/u,
  ],
  [
    "reach shown listening with no bind now",
    {
      world: (world) => {
        replyOf(world, "node reach show").body.result.result = {
          state: "listening",
        };
      },
    },
    /reach is listening, not off/u,
  ],
  [
    "reach off but still naming a bind now",
    {
      world: (world) => {
        replyOf(world, "node reach show").body.result.result = {
          bind: { address: "127.0.0.2", port: 41_000 },
          state: "off",
        };
      },
    },
    /reach is off, not off/u,
  ],
  [
    "a receipt from a refused bind or the dry-run",
    confirmations(4),
    /the Node holds 4 reach confirmations, not the run's 3/u,
  ],
  [
    "a confirmation without its receipt",
    confirmations(2),
    /the Node holds 2 reach confirmations, not the run's 3/u,
  ],
];

/** Every planted mistake. */
const MISTAKES = [
  ...STAGE_MISTAKES,
  ...CHANGE_MISTAKES,
  ...PROBE_MISTAKES,
  ...CREDENTIAL_MISTAKES,
  ...PIPED_MISTAKES,
  ...LIVE_MISTAKES,
];

/** Runs that must still pass. @type {ReadonlyArray<Readonly<[string, Change]>>} */
const PASSES = [
  ["the run as recorded", {}],
  [
    "other programs on a wildcard beside the Node",
    {
      proc: (proc) => {
        proc.foreign.push("0.0.0.0:41000", "[::]:40200");
      },
    },
  ],
  [
    "a Node that also listens on IPv6 loopback",
    {
      proc: (proc) => {
        nodeOf(proc).sockets.push("[::1]:40201");
      },
      run: (run) => {
        stageOf(run, "disabled").sockets.push("[::1]:40201");
      },
    },
  ],
];

void test("the node-reach run passes, and fails on a socket beyond loopback before or after the confirmed listener, a bind the policy refuses applied, a listener that serves what it must refuse, a lost restart or busy-port fallback, or a Node still open now", () => {
  PASSES.forEach(([what, change]) => {
    const green = verdict(change);
    assert.equal(green.status, 0, `${what}: ${green.reason}`);
  });
  MISTAKES.forEach(([what, change, reason]) => {
    const { reason: said, status } = verdict(change);
    assert.equal(status, 1, `${what} still passes`);
    assert.match(said, reason, what);
  });
});

void test("the node-reach verifier cannot judge a run without its record", () => {
  assert.equal(verdict({ record: false }).status, 3);
});
