import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";

import type { StreamRelayEvent } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { messageBridgeOf } from "../src/host/message-bridge";

import {
  fenceCause,
  fenceCauseOf,
  hostReading,
  orStop,
  parseSeededMaestroCommand,
  relayFrameDigest,
  startRelayTap,
  verifySeededRelay,
  watchExit,
} from "./relay-tap.ts";

/** Builds an unmasked RFC 6455 server-to-client text frame. */
const textFrame = (payload: string) => {
  const body = Buffer.from(payload, "utf8");
  const header =
    body.length < 126
      ? Buffer.from([129, body.length])
      : Buffer.from([129, 126, (body.length >> 8) & 255, body.length & 255]);
  return Buffer.concat([header, body]);
};

type Deliver = (id: unknown, event: unknown, documentId?: unknown) => boolean;

const noDelivery: Deliver = () => false;

const makeShellWindow = (
  onPost: (body: Record<string, unknown>) => unknown,
) => {
  let deliver: Deliver = noDelivery;
  const mark = Object.freeze({
    get _deliver() {
      return deliver;
    },
    set _deliver(next: Deliver) {
      deliver = next;
    },
    version: 1,
  });
  const postMessage = (body: Record<string, unknown>) =>
    Promise.resolve(onPost(body));
  return {
    deliver: (id: unknown, event: unknown, documentId?: unknown) =>
      mark._deliver(id, event, documentId),
    window: {
      ["__MAIA_SHELL__"]: mark,
      webkit: { messageHandlers: { maiaShell: { postMessage } } },
    },
  };
};

const openRawPairedSocket = (tapOrigin: string) =>
  new Promise<string>((resolve, reject) => {
    const tapPort = Number(new URL(tapOrigin).port);
    const socket = connect(tapPort, "127.0.0.1", () => {
      socket.write(
        `GET /api/v1/observations HTTP/1.1\r\nHost: 127.0.0.1:${String(tapPort)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nAuthorization: Maia-Pairing secret\r\n\r\n`,
      );
    });
    let received = "";
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
    });
    socket.on("end", () => {
      resolve(received);
    });
    socket.on("error", reject);
  });

const startMockNode = async (frames: readonly string[]) => {
  const seenAckHeaders: (string | string[] | undefined)[] = [];
  const server = createServer((incoming, response) => {
    seenAckHeaders.push(incoming.headers["x-maia-relay-ack"]);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        ok: true,
        replies: ["Heard: Live turn check #1", "Heard: Live turn check #2"],
      }),
    );
  });
  server.on("upgrade", (incoming, socket) => {
    if (incoming.headers.authorization !== "Maia-Pairing secret") {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    socket.write("HTTP/1.1 101 Switching Protocols\r\n\r\n");
    frames.forEach((frame) => {
      socket.write(textFrame(frame));
    });
    socket.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
    origin: `http://127.0.0.1:${String(port)}`,
    seenAckHeaders,
  };
};

/** A Node request envelope for `method`, with a parameter the tap must never print. */
const envelope = (method: string) =>
  JSON.stringify({
    messageId: "req_failure",
    payload: { method, parameters: { text: "kept out" } },
  });

const thrown = () => {
  throw new Error("watch unavailable");
};

/** An error answer in the Node's own shape (`localNodeErrorResponse`). */
const errorAnswer = (code: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...extra,
    kind: "response",
    messageId: "response_failure",
    payload: {
      error: { code, message: "kept out", retryable: false },
      ok: false,
    },
    protocolVersion: "1.0.0",
  });

/** One Node log record line as the run log keeps it: a timestamp, then the Node's JSON record. */
const line = (event: string, fields: Record<string, string>) =>
  `2026-12-19T06:00:00.000Z ${JSON.stringify({
    level: "ERROR",
    message: [`maia.node.${event}`, { ownerKind: "codex-probe", ...fields }],
    recordType: "log",
  })}`;
const unknown = (treeId: string) =>
  line("process_resource_cleanup_unknown", { reason: "exited", treeId });
const settlement = (phase: string, treeId: string) =>
  line("process_resource_authorization_settlement_failed", {
    phase,
    treeId,
  });
/** A record cut off before its tree, as a Node stopped mid-write leaves it. */
const cut = (record: string) => record.slice(0, record.indexOf("treeId"));
/** Joins Node log record lines into one log. */
const log = (...lines: string[]) => lines.join("\n");

describe("the loopback relay tap", () => {
  const snapshot =
    '{"kind":"snapshot","operationId":"observe.events","sequence":"0"}';
  const attached =
    '{"kind":"attached","terminal":false,"operationId":"session.attach"}';
  const catchUpTurn2 =
    '{"kind":"records","terminal":false,"operationId":"session.attach","streamId":"stream_catchup","data":{"records":[{"sequence":2,"text":"Heard: Live turn check #2"}]}}';
  const synced =
    '{"kind":"synchronized","terminal":false,"operationId":"session.attach"}';
  const liveTurn1 =
    '{"kind":"records","terminal":false,"operationId":"session.attach","streamId":"stream_live","data":{"records":[{"sequence":1,"text":"Heard: Live turn check #1"}]}}';
  const liveTurn2 =
    '{"kind":"records","terminal":false,"operationId":"session.attach","streamId":"stream_live","data":{"records":[{"sequence":2,"text":"Heard: Live turn check #2"}]}}';

  it("passes when the renderer acknowledges each seeded live-lane turn frame and strips the ack header upstream", async () => {
    const upstream = await startMockNode([
      snapshot,
      attached,
      synced,
      liveTurn1,
      liveTurn2,
    ]);
    const tap = await startRelayTap(upstream.origin);
    try {
      const probe = await fetch(`${tap.origin}/api/v1/operations`, {
        method: "POST",
      });
      expect(probe.headers.get("x-maia-relay-tap")).toBe("1");
      await openRawPairedSocket(tap.origin);
      expect(verifySeededRelay(tap.stats, 2)).toMatchObject({
        missingTurns: [1, 2],
        ok: false,
      });

      const postedAcks: string[] = [];
      const shell = makeShellWindow(async (body) => {
        if (body.command === "node_request") {
          const ack =
            typeof body.relayAcks === "string" ? body.relayAcks : undefined;
          if (ack !== undefined) postedAcks.push(ack);
          const reply = await fetch(`${tap.origin}/api/v1/operations`, {
            headers: ack === undefined ? {} : { "x-maia-relay-ack": ack },
            method: "POST",
          });
          return { ok: true, value: await reply.json() };
        }
        return { ok: true, value: undefined };
      });
      const bridge = messageBridgeOf(shell.window);
      const events: StreamRelayEvent[] = [];
      const frames = bridge.openChannel((event) => {
        events.push(event);
      });
      await bridge.command("session_attach", { attachId: "attach_1", frames });

      expect(shell.deliver(1, { kind: "frame", text: liveTurn1 })).toBe(true);
      expect(shell.deliver(1, { kind: "frame", text: liveTurn2 })).toBe(true);
      await bridge.request("node_request", {
        envelope: { operationId: "session.items" },
        requestId: "req_1",
      });

      expect(events).toHaveLength(2);
      expect(postedAcks).toEqual([
        `${relayFrameDigest(liveTurn1)},${relayFrameDigest(liveTurn2)}`,
      ]);
      expect(upstream.seenAckHeaders).toEqual([undefined, undefined]);
      expect(verifySeededRelay(tap.stats, 2)).toMatchObject({
        missingTurns: [],
        ok: true,
      });
      expect(verifySeededRelay(tap.stats, 2).summary).toContain("http=[200:2]");
    } finally {
      await tap.close();
      await upstream.close();
    }
  });

  it("fails deterministically when live relay delivery is suppressed even if pre-synchronized catch-up and fallback HTTP polling return the suppressed turn", async () => {
    const upstream = await startMockNode([
      snapshot,
      attached,
      catchUpTurn2,
      synced,
      liveTurn1,
      liveTurn2,
    ]);
    const tap = await startRelayTap(upstream.origin);
    try {
      await openRawPairedSocket(tap.origin);
      const shell = makeShellWindow(async (body) => {
        if (body.command === "node_request") {
          const ack =
            typeof body.relayAcks === "string" ? body.relayAcks : undefined;
          const reply = await fetch(`${tap.origin}/api/v1/operations`, {
            headers: ack === undefined ? {} : { "x-maia-relay-ack": ack },
            method: "POST",
          });
          return { ok: true, value: await reply.json() };
        }
        return { ok: true, value: undefined };
      });
      const bridge = messageBridgeOf(shell.window);
      const events: StreamRelayEvent[] = [];
      const frames = bridge.openChannel((event) => {
        events.push(event);
      });
      await bridge.command("session_attach", { attachId: "attach_1", frames });

      // Deliver pre-synchronized catch-up for turn #2 plus live turn #1, while suppressing live turn #2.
      expect(shell.deliver(1, { kind: "frame", text: snapshot })).toBe(true);
      expect(shell.deliver(1, { kind: "frame", text: catchUpTurn2 })).toBe(
        true,
      );
      expect(shell.deliver(1, { kind: "frame", text: liveTurn1 })).toBe(true);
      expect(events).toHaveLength(3);

      // Fallback HTTP polling still returns both replies to the UI.
      const polled = (await bridge.request("node_request", {
        envelope: { operationId: "session.items" },
        requestId: "req_poll",
      })) as { replies: string[] };
      expect(polled.replies).toEqual([
        "Heard: Live turn check #1",
        "Heard: Live turn check #2",
      ]);

      // Verification fails because turn #2 arrived before synchronized rather than on the live lane.
      expect(verifySeededRelay(tap.stats, 2)).toMatchObject({
        missingTurns: [2],
        ok: false,
      });
    } finally {
      await tap.close();
      await upstream.close();
    }
  });

  it("names the registry operation and the envelope's error code of each answer that is not a 200, and nothing else of either body", async () => {
    // A credential-shaped method, from plainly fake parts, and a method the
    // registry does not hold must print as "?".
    const fakeToken = ["tok", "FAKE", "9A8B"].join("_");
    const answers = new Map([
      ["connection.models.list", 429],
      ["presentation.session-list.show", 429],
      ["private.note", 429],
      ["session.list", 429],
      ["turn.send", 504],
      [fakeToken, 429],
    ]);
    const upstream = createServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      incoming.once("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.includes("private.note")) {
          // The envelope's own error code counts, never one nested elsewhere.
          response.writeHead(429, { "content-type": "application/json" });
          response.end(
            errorAnswer("saturated", {
              details: { error: { code: "internal_error" } },
            }),
          );
          return;
        }
        if (text.includes("connection.models.list")) {
          // An unknown own code prints "?", even beside a known nested one.
          response.writeHead(429, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              kind: "response",
              payload: {
                details: { error: { code: "saturated" } },
                error: { code: "private_note", message: "kept out" },
                ok: false,
              },
            }),
          );
          return;
        }
        if (text.includes("session.history.read")) {
          // An answer cut off before its end still names its code.
          response.writeHead(504, { "content-length": "200" });
          response.write(
            '{"kind":"response","messageId":"response_cut","payload":{"error":{"code":"deadline_exceeded"',
          );
          setTimeout(() => {
            response.destroy();
          }, 20);
          return;
        }
        const status =
          [...answers].find(([method]) => text.includes(method))?.[1] ?? 200;
        const code = status === 429 ? "saturated" : "deadline_exceeded";
        response.writeHead(status, { "content-type": "application/json" });
        response.end(status === 200 ? '{"ok":true}' : errorAnswer(code));
      });
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const { port } = upstream.address() as AddressInfo;
    const tap = await startRelayTap(`http://127.0.0.1:${String(port)}`);
    const post = (body: string, signal?: AbortSignal) =>
      fetch(`${tap.origin}/api/v1/operations`, {
        body,
        method: "POST",
        ...(signal === undefined ? {} : { signal }),
      }).then((reply) => reply.text());
    const cut = new AbortController();
    try {
      await post(envelope("session.list"));
      await post(envelope("session.list"));
      await post(envelope("turn.send"));
      await post(envelope("sessions.list"));
      await post("not an envelope session.list");
      await post(envelope("presentation.session-list.show"));
      await post(envelope(fakeToken));
      await post(envelope("private.note"));
      await post(envelope("connection.models.list"));
      const cutOff = post(envelope("session.history.read"), cut.signal).catch(
        () => "cut off",
      );

      await expect
        .poll(() => verifySeededRelay(tap.stats, 0).summary)
        .toContain(
          "failures=[?/429/saturated:3,connection.models.list/429/?:1,presentation.session-list.show/429/saturated:1,session.history.read/504/deadline_exceeded:1,session.list/429/saturated:2,turn.send/504/deadline_exceeded:1]",
        );
      const { summary } = verifySeededRelay(tap.stats, 0);
      // The tap settles the cut-off answer when the Node closes it, before the client gives up.
      expect(summary).toContain("unanswered=[]");
      expect(summary).not.toContain("kept out");
      expect(summary).not.toContain("FAKE");
      expect(summary).not.toContain("private");
      cut.abort();
      await cutOff;
    } finally {
      await tap.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => {
        upstream.close(() => {
          resolve();
        });
      });
    }
  });

  it("names a slow answer by its operation and status, a request the Node never answers by its operation, and one aborted unanswered as aborted", async () => {
    const upstream = createServer((incoming, response) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      incoming.once("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.includes("session.wait")) return;
        setTimeout(
          () => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end('{"ok":true}');
          },
          text.includes("turn.send") ? 300 : 0,
        );
      });
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });
    const { port } = upstream.address() as AddressInfo;
    const tap = await startRelayTap(
      `http://127.0.0.1:${String(port)}`,
      undefined,
      200,
    );
    const post = (body: string, signal?: AbortSignal) =>
      fetch(`${tap.origin}/api/v1/operations`, {
        body,
        method: "POST",
        ...(signal === undefined ? {} : { signal }),
      }).then((reply) => reply.text());
    const hold = new AbortController();
    try {
      await post(envelope("sessions.list"));
      await post(envelope("turn.send"));
      const waiting = post(envelope("session.wait"), hold.signal).catch(
        () => "aborted",
      );

      await expect
        .poll(() => verifySeededRelay(tap.stats, 0).summary)
        .toContain("slow=[turn.send/200:1] unanswered=[session.wait:1]");
      // Abort it past the slow threshold, as a client's write deadline does,
      // counted from when the tap holds it, so its own clock passes 200 ms.
      await new Promise((resolve) => {
        setTimeout(resolve, 250);
      });
      hold.abort();
      await waiting;
      await expect
        .poll(() => verifySeededRelay(tap.stats, 0).summary)
        .toContain(
          "slow=[session.wait/aborted:1,turn.send/200:1] unanswered=[]",
        );
    } finally {
      await tap.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => {
        upstream.close(() => {
          resolve();
        });
      });
    }
  });

  it("reads the host's load per CPU and the Node's node.status latency as fixed numbers, a failed or throwing probe with its time, and a probe that never answers as a timeout", async () => {
    const answered = await hostReading(() => Promise.resolve({}), "probe_1");
    const failed = await hostReading(
      () => Promise.reject(new Error("kept out")),
      "probe_2",
    );
    const thrown = await hostReading(() => {
      throw new Error("kept out too");
    }, "probe_3");
    const silent = await hostReading(
      () =>
        new Promise(() => {
          // Never settles, like a Node that stops answering.
        }),
      "probe_4",
      50,
    );

    const unknown = String.raw` fenced:\? cleanup_unknown:\?\]$`;
    expect(answered).toMatch(
      new RegExp(
        String.raw`^host=\[load/cpu:\d+\.\d{2} status:\d+ms${unknown}`,
        "u",
      ),
    );
    expect(failed).toMatch(
      new RegExp(
        String.raw`^host=\[load/cpu:\d+\.\d{2} status:failed:\d+ms${unknown}`,
        "u",
      ),
    );
    expect(thrown).toMatch(
      new RegExp(
        String.raw`^host=\[load/cpu:\d+\.\d{2} status:failed:\d+ms${unknown}`,
        "u",
      ),
    );
    expect(silent).toMatch(
      new RegExp(
        String.raw`^host=\[load/cpu:\d+\.\d{2} status:timeout${unknown}`,
        "u",
      ),
    );
  });

  it("reads the fenced and cleanup-unknown process tree counts of node.status, and only counts", async () => {
    const fenced = await hostReading(
      () =>
        Promise.resolve({
          processResources: { cleanupUnknownTrees: 2, fencedTrees: 1 },
        }),
      "probe_5",
    );
    const odd = await hostReading(
      () =>
        Promise.resolve({
          processResources: {
            cleanupUnknownTrees: -1,
            fencedTrees: "kept out",
          },
        }),
      "probe_6",
    );
    // A JSON null answer, as a Node could send one.
    const empty = await hostReading(
      () => Promise.resolve(JSON.parse("null") as unknown),
      "probe_7",
    );

    expect(fenced).toMatch(
      /^host=\[load\/cpu:\d+\.\d{2} status:\d+ms fenced:1 cleanup_unknown:2\]$/u,
    );
    expect(odd).toMatch(
      /^host=\[load\/cpu:\d+\.\d{2} status:\d+ms fenced:\? cleanup_unknown:\?\]$/u,
    );
    expect(empty).toMatch(
      /^host=\[load\/cpu:\d+\.\d{2} status:\d+ms fenced:\? cleanup_unknown:\?\]$/u,
    );
  });

  it("names the cause of the first cleanup-unknown tree from the Node log as one fixed word", async () => {
    expect(fenceCause(log(line("node_ready", {})))).toBe("none");
    expect(fenceCause(log(unknown("tree_a")))).toBe("host_cleanup_unresolved");
    expect(
      fenceCause(
        log(settlement("tree_settled_clean", "tree_a"), unknown("tree_a")),
      ),
    ).toBe("settlement_failed");
    expect(
      fenceCause(
        log(
          settlement("tree_settled_cleanup_unknown", "tree_a"),
          unknown("tree_a"),
        ),
      ),
    ).toBe("host_cleanup_unresolved");
    expect(
      fenceCause(
        log(settlement("tree_settled_clean", "tree_b"), unknown("tree_a")),
      ),
    ).toBe("host_cleanup_unresolved");
    expect(
      fenceCause(
        log(
          unknown("tree_a"),
          settlement("tree_settled_clean", "tree_b"),
          unknown("tree_b"),
        ),
      ),
    ).toBe("host_cleanup_unresolved");
    expect(
      fenceCause(
        log(
          settlement("tree_settled_clean", "tree_a"),
          line("process_resource_cleanup_unknown", { reason: "exited" }),
        ),
      ),
    ).toBe("host_cleanup_unresolved");
    // A record cut off before its end counts once whole, for its own tree.
    const clean = settlement("tree_settled_clean", "tree_a");
    expect(fenceCause(log(clean, cut(unknown("tree_a"))))).toBe("none");
    expect(fenceCause(log(clean, unknown("tree_a")))).toBe("settlement_failed");
    expect(fenceCause(log(clean, cut(unknown("tree_b"))))).toBe("none");
    expect(fenceCause(log(clean, unknown("tree_b")))).toBe(
      "host_cleanup_unresolved",
    );
    await expect(fenceCauseOf("/no/such/node-root")).resolves.toBe("?");
  });

  it("watches a Node's exit without ever throwing or leaving a rejection, when the watch throws, rejects or its callback throws", async () => {
    const calls: string[] = [];
    const onExit = () => {
      calls.push("exit");
    };
    // A watch that throws while it starts must not throw at the caller.
    const fromThrow = watchExit(thrown, onExit);
    const fromReject = watchExit(
      () => Promise.reject(new Error("watch unavailable")),
      onExit,
    );
    const fromCallback = watchExit(() => Promise.resolve(), thrown);
    await Promise.all([fromThrow, fromReject, fromCallback]);
    expect(calls).toStrictEqual([]);

    await watchExit(() => Promise.resolve(), onExit);
    expect(calls).toStrictEqual(["exit"]);
  });

  it("stops what a failing seeding started, keeps the first failure, and stops nothing when it succeeds", async () => {
    const stops: string[] = [];
    const stop = () => {
      stops.push("stop");
      return Promise.resolve();
    };
    const failed = new Error("seeding failed");
    await expect(orStop(Promise.reject(failed), stop)).rejects.toBe(failed);
    expect(stops).toStrictEqual(["stop"]);

    // A stop that fails too leaves the seeding's failure standing.
    await expect(
      orStop(Promise.reject(failed), () => Promise.reject(new Error("stop"))),
    ).rejects.toBe(failed);

    await expect(orStop(Promise.resolve("code"), stop)).resolves.toBe("code");
    expect(stops).toStrictEqual(["stop"]);
  });

  it("parses seeded Maestro device targets and custom commands", () => {
    expect(parseSeededMaestroCommand(["ipad", "3"], "maestro.sh", {})).toEqual({
      arguments_: ["maestro.sh", "ipad", "3"],
      command: "sh",
      custom: false,
      expectedTurns: 3,
      verifyRelay: true,
    });
    expect(
      parseSeededMaestroCommand(["--", "node", "probe.mjs"], "maestro.sh", {
        ["MAIA_REQUIRE_RELAY"]: "1",
        ["MAIA_REQUIRE_RELAY_TURNS"]: "2",
      }),
    ).toEqual({
      arguments_: ["probe.mjs"],
      command: "node",
      custom: true,
      expectedTurns: 2,
      verifyRelay: true,
    });
    expect(() =>
      parseSeededMaestroCommand(["android"], "maestro.sh", {}),
    ).toThrow(/usage: maestro-node\.mjs/u);
  });
});
