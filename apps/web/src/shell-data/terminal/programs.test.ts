import { Effect, Exit, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import { sessionOf } from "../../testing/session-fixtures";
import {
  chunkOf as chunk,
  leaseOf,
  readyRequestOf,
  terminalOf as terminal,
  terminalReceiptOf,
  writeAnswerOf,
} from "../../testing/terminal-fixtures";

import { appendOutput, inputOf, KEEP_CHARACTERS, plainOf } from "./output";
import {
  confirmWrite,
  makeTerminalCache,
  previewWrite,
  readSessionTerminal,
} from "./programs";

const methodOf = ({ body }: Sent): string =>
  /"method":"([^"]+)"/u.exec(body)?.[1] ?? "";

const runWith = <TValue, TError>(
  answer: (sent: Sent) => Response,
  program: Effect.Effect<TValue, TError, Connection>,
) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  return Effect.runPromiseExit(program.pipe(Effect.provide(layer))).then(
    (exit) => ({ exit, page }),
  );
};

const SESSION = { method: "session.show", session: sessionOf() };

/** A newer terminal that exited: the pane follows the running one instead. */
const EXITED = terminal("terminal_exited", {
  createdAt: "2026-11-23T09:00:00.000Z",
  exit: { code: 0, observedAt: "2026-11-23T09:30:00.000Z" },
  state: "exited",
});

describe("the terminal's output", () => {
  it("drops control sequences and keeps line ends", () => {
    expect(plainOf("\u001B[1;32mok\u001B[0m\r\nnext\r")).toBe("ok\nnext");
  });

  it("keeps only the newest characters", () => {
    expect(appendOutput("a".repeat(KEEP_CHARACTERS), "b")).toHaveLength(
      KEEP_CHARACTERS,
    );
  });

  it("sends a line as UTF-8 ending with Enter", () => {
    expect(atob(inputOf("ls"))).toBe("ls\r");
  });
});

/** A Node with one running and one exited terminal, whose output reads once from the start. */
const withOutput = (sent: Sent) => {
  const method = methodOf(sent);
  if (method === "session.show") return succeeded(sent, SESSION);
  if (method === "terminal.list")
    return succeeded(sent, {
      items: [terminal("terminal_one"), EXITED],
      method,
    });
  const first = sent.body.includes('"afterChunkCursor":"0"');
  return succeeded(sent, {
    headChunkCursor: "2",
    items: first ? [chunk("1", "$ ls\r\n"), chunk("2", "a b\r\n")] : [],
    method,
    terminalId: "terminal_one",
  });
};

describe("reading a Session's terminal", () => {
  it("follows the newest running terminal, and reads only the chunks after those it holds", async () => {
    const cache = makeTerminalCache();
    const first = await runWith(
      withOutput,
      readSessionTerminal(cache, "session_one"),
    );
    expect(first.exit).toStrictEqual(
      Exit.succeed(
        expect.objectContaining({ kind: "ready", output: "$ ls\na b\n" }),
      ),
    );
    const again = await runWith(
      withOutput,
      readSessionTerminal(cache, "session_one"),
    );
    const reads = again.page.sent.filter(
      (sent) => methodOf(sent) === "terminal.read",
    );
    expect(
      reads.map(({ body }) => /"afterChunkCursor":"(\d+)"/u.exec(body)?.[1]),
    ).toEqual(["2"]);
    expect(reads[0]?.body).toContain('"terminalId":"terminal_one"');
    expect(again.exit).toStrictEqual(
      Exit.succeed(expect.objectContaining({ output: "$ ls\na b\n" })),
    );
  });

  it("says when the working copy has no terminal", async () => {
    const { exit } = await runWith(
      (sent) =>
        methodOf(sent) === "session.show"
          ? succeeded(sent, SESSION)
          : succeeded(sent, { items: [], method: "terminal.list" }),
      readSessionTerminal(makeTerminalCache(), "session_one"),
    );
    expect(exit).toStrictEqual(
      Exit.succeed({ kind: "none", workspaceId: "workspace_one" }),
    );
  });
});

/** The pane's ask, read through the Node (`terminal.show`) and then confirmed. */
const SEND = previewWrite({ terminalId: "terminal_one", text: "ls" }).pipe(
  Effect.flatMap(confirmWrite),
);

/** The requests after the confirmation's read of the terminal. */
const confirmed = (sent: readonly Sent[]) =>
  sent.filter((one) => methodOf(one) !== "terminal.show");

/** A Node that hands over the controls at once and takes the line, with `write` answering the write. */
const controlsThen =
  (write: (sent: Sent) => Response, shown: object = terminal("terminal_one")) =>
  (sent: Sent): Response => {
    const method = methodOf(sent);
    if (method === "terminal.show")
      return succeeded(sent, { method, terminal: shown });
    if (method === "terminal.controller.request")
      return succeeded(sent, {
        controllerRequest: readyRequestOf(),
        method,
        outcome: "acknowledged",
        receipt: terminalReceiptOf("controller.request", "4", 1),
      });
    if (method === "terminal.controller.acquire")
      return succeeded(sent, {
        lease: leaseOf(),
        method,
        outcome: "acknowledged",
        receipt: terminalReceiptOf("controller.acquire", "5", 2),
      });
    if (method === "terminal.input.write") return write(sent);
    return succeeded(sent, {
      lease: leaseOf("released"),
      method,
      outcome: "acknowledged",
      receipt: terminalReceiptOf("controller.release", "7", 4),
    });
  };

describe("writing a confirmed line", () => {
  it("takes the controls, writes the line as input 1 at the revision each receipt gave, lets go, and gives the Node's receipt", async () => {
    const { exit, page } = await runWith(
      controlsThen((sent) => succeeded(sent, writeAnswerOf(3, "6"))),
      SEND,
    );
    expect(exit).toStrictEqual(
      Exit.succeed({
        acceptedBytes: 3,
        receiptId: "receipt_write",
      }),
    );
    expect(confirmed(page.sent).map(methodOf)).toEqual([
      "terminal.controller.request",
      "terminal.controller.acquire",
      "terminal.input.write",
      "terminal.controller.release",
    ]);
    const [, acquire, write, release] = confirmed(page.sent).map(
      ({ body }) => body,
    );
    expect(acquire).toContain('"expectedTerminalRevision":"4"');
    expect(write).toContain('"expectedTerminalRevision":"5"');
    expect(write).toContain('"inputSequence":1');
    expect(write).toContain(`"bytesBase64":"${inputOf("ls")}"`);
    expect(release).toContain('"expectedTerminalRevision":"6"');
  });

  it("lets go of the controls and fails with the Node's words when it refuses the line", async () => {
    const { exit, page } = await runWith(
      controlsThen((sent) =>
        failedWith(
          sent,
          {
            code: "authorization_denied",
            message: "A trusted client must confirm terminal input.",
          },
          403,
        ),
      ),
      SEND,
    );
    expect(exit).toStrictEqual(
      Exit.fail({
        code: "authorization_denied",
        text: "A trusted client must confirm terminal input.",
      }),
    );
    expect(page.sent.map(methodOf).at(-1)).toBe("terminal.controller.release");
    expect(page.sent.at(-1)?.body).toContain('"expectedTerminalRevision":"5"');
  });

  it("sends nothing to a terminal that does not run", async () => {
    const { exit, page } = await runWith(
      controlsThen((sent) => succeeded(sent, {}), EXITED),
      SEND,
    );
    expect(exit).toStrictEqual(
      Exit.fail({ text: "The terminal is exited, so it takes no input." }),
    );
    expect(confirmed(page.sent)).toEqual([]);
  });
});
