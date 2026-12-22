import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";
import {
  askingSession,
  makeApproval,
  SESSION_ID,
  sessionReply,
} from "../testing/approval-fixtures.js";

import {
  askersOf,
  labelsOf,
  nameOf,
  NO_LABELS,
  type SessionLabels,
} from "./session-labels.js";

const OTHER = "session_inbox_two";

/** The Session a `session.show` request asks for. */
const askedFor = (parameters: unknown): unknown =>
  parameters !== null && typeof parameters === "object"
    ? Reflect.get(parameters, "sessionId")
    : undefined;

describe("the Sessions that asked", () => {
  it("are each named once, in a fixed order", () => {
    expect(
      askersOf([
        makeApproval(1, { sessionId: OTHER }),
        makeApproval(2),
        makeApproval(3, { sessionId: OTHER }),
      ]),
    ).toEqual([SESSION_ID, OTHER].toSorted());
    expect(askersOf([])).toEqual([]);
  });
});

describe("the labels of the Sessions that asked", () => {
  it("hold the title and the Agent of each Session, one read each", async () => {
    const { client, requests } = scriptedReads(
      answerWith({
        "session.show": (parameters) => {
          return askedFor(parameters) === OTHER
            ? sessionReply(
                askingSession({
                  agentDefinitionRef: {
                    contentDigest: `sha256:${"c".repeat(64)}`,
                    key: "reviewer",
                    version: "1",
                  },
                  id: OTHER,
                  title: "Review the diff",
                }),
              )
            : sessionReply(askingSession());
        },
      }),
    );
    const labels = await Effect.runPromise(
      labelsOf(client, [SESSION_ID, OTHER]),
    );
    expect(requests.map(({ parameters }) => parameters)).toEqual([
      { sessionId: SESSION_ID },
      { sessionId: OTHER },
    ]);
    expect(labels.get(SESSION_ID)).toEqual({ title: "Fix the flaky test" });
    expect(labels.get(OTHER)).toEqual({
      agent: "reviewer",
      title: "Review the diff",
    });
  });

  it("leave out a Session the Node would not show, and keep the others", async () => {
    const { client } = scriptedReads(
      answerWith({
        "session.show": (parameters) =>
          askedFor(parameters) === OTHER
            ? { refusal: "resource_not_found" }
            : sessionReply(askingSession()),
      }),
    );
    const labels = await Effect.runPromise(
      labelsOf(client, [SESSION_ID, OTHER]),
    );
    expect([...labels.keys()]).toEqual([SESSION_ID]);
  });

  it.each([
    { refusal: "unsupported_method" },
    { refusal: "role_denied" },
    { silence: true },
  ] as const)("are empty when the Node answers %j", async (answer) => {
    const { client } = scriptedReads(answerWith({ "session.show": answer }));
    const labels = await Effect.runPromise(labelsOf(client, [SESSION_ID]));
    expect(labels.size).toBe(0);
  });

  it("ask nothing for no Session", async () => {
    const { client, requests } = scriptedReads(answerWith({}));
    const labels = await Effect.runPromise(labelsOf(client, []));
    expect(labels.size).toBe(0);
    expect(requests).toEqual([]);
  });
});

describe("the name of the Session that asked", () => {
  const labels: SessionLabels = new Map([[SESSION_ID, { title: "Fix it" }]]);

  it("is its title when the Node gave one, and its identifier otherwise", () => {
    expect(nameOf(labels, SESSION_ID)).toBe("Fix it");
    expect(nameOf(labels, OTHER)).toBe(OTHER);
    expect(nameOf(NO_LABELS, SESSION_ID)).toBe(SESSION_ID);
    expect(nameOf(new Map([[SESSION_ID, {}]]), SESSION_ID)).toBe(SESSION_ID);
  });
});
