import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../../../testing/workspace";
import { type ConversationRef, subjectOf } from "../../lookup";
import type { SendOptions, SendOutcome } from "../../outbox";
import {
  choose,
  decodeChoice,
  encodeChoice,
  type PickerChoice,
  type PickerOffer,
} from "../../picker";
import { IGNORE, SYNC } from "../testing/connect-fixture";

import { answerOut, sendOut } from "./sending";

import { Conversation } from "..";

describe("a Session's question in the conversation", () => {
  it("offers the answer card only where an answer can reach the Node", () => {
    const html = (onSend?: () => void) =>
      renderToStaticMarkup(
        <Conversation
          data={PREVIEW_DATA}
          show={SYNC}
          {...(onSend === undefined ? {} : { onSend })}
        />,
      );
    expect(html()).not.toContain("Send answer");
    expect(html()).toContain("Waiting for your answer");
    expect(html(IGNORE)).toContain("Send answer");
  });

  it("sends the answer as a message, and a refusal puts the text back and reaches the card", () => {
    const subject = subjectOf(PREVIEW_DATA, SYNC);
    if (subject === undefined)
      throw new Error("The fixture has no pantry-sync.");
    const sent: { options?: SendOptions; text: string }[] = [];
    const settled: [string, SendOutcome["status"]][] = [];
    const heard: SendOutcome["status"][] = [];
    const posted: string[] = [];
    const restored: boolean[] = [];
    const refusal: SendOutcome = {
      retry: IGNORE,
      status: "failed",
      text: "The Node refused.",
    };
    answerOut(
      {
        onSend: (text, options) => {
          sent.push({ text, ...(options === undefined ? {} : { options }) });
          options?.onOutcome?.(refusal);
        },
        post: ({ after, deliver, text }) => {
          posted.push(text);
          deliver((outcome) => {
            restored.push(after(outcome));
          });
        },
        settle: (text, outcome) => {
          settled.push([text, outcome.status]);
          return true;
        },
        subject,
      },
      "Retry for up to 2 minutes",
      {
        after: (outcome) => {
          heard.push(outcome.status);
        },
        mode: "queue",
      },
    );
    expect(posted).toEqual(["Retry for up to 2 minutes"]);
    expect(sent).toMatchObject([
      { options: { mode: "queue" }, text: "Retry for up to 2 minutes" },
    ]);
    expect(settled).toEqual([["Retry for up to 2 minutes", "failed"]]);
    expect(heard).toEqual(["failed"]);
    // The bubble learns the text is back in the composer.
    expect(restored).toEqual([true]);
  });
});

describe("host consent for a new Session", () => {
  const OFFER: PickerOffer = {
    executors: [
      {
        efforts: [],
        glyph: "alpha",
        id: "exec-one",
        label: "Executor One",
        models: [],
        permissions: ["plan"],
      },
    ],
  };
  const DRAFT: ConversationRef = { kind: "new", projectId: "pantry" };

  /** Starts the draft with `choice` and gives what it sent and the choice the page keeps next. */
  const start = (choice: PickerChoice, background: boolean) => {
    const subject = subjectOf(PREVIEW_DATA, DRAFT);
    if (subject === undefined) throw new Error("The fixture has no pantry.");
    const sent: SendOptions[] = [];
    const kept: PickerChoice[] = [];
    const postedInBackground: boolean[] = [];
    sendOut(
      {
        choice,
        offer: OFFER,
        onSend: (_text, options) => {
          if (options !== undefined) sent.push(options);
        },
        post: ({ background, deliver }) => {
          postedInBackground.push(background === true);
          deliver(IGNORE);
        },
        setChoice: (next) => {
          kept.push(next);
        },
        settle: () => true,
        subject,
      },
      "Fix the build",
      { background, mode: "queue" },
    );
    return {
      kept,
      postedInBackground,
      starts: sent.flatMap(({ start }) => start?.starts ?? []),
    };
  };

  const hostChoice = choose({ executor: "exec-one" }, OFFER, {
    kind: "permission",
    value: "plan",
  });

  it.each([false, true])(
    "covers draft A alone: a new draft B in the same Project sends no host authority (background %s)",
    (background) => {
      const a = start(hostChoice, background);
      expect(a.postedInBackground).toEqual([background]);
      expect(a.starts).toEqual([
        { executor: "exec-one", hostAuthority: true, permission: "plan" },
      ]);
      // Draft B starts from what the page keeps, else from what this browser remembers.
      const next =
        a.kept.at(-1) ??
        decodeChoice(encodeChoice(hostChoice), OFFER) ??
        hostChoice;
      const b = start(next, background);
      expect(b.starts).toEqual([{ executor: "exec-one" }]);
      expect(
        decodeChoice(encodeChoice(hostChoice), OFFER)?.permission,
      ).toBeUndefined();
    },
  );
});
