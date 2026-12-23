import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../../testing/workspace";
import { type ConversationRef, subjectOf } from "../lookup";
import { choiceOf } from "../picker";

import type { ConversationViewProps } from "./model";
import { ignore, PANTRY } from "./testing/view-fixture";
import { ConversationView } from "./view";

describe("ConversationView transcript reads", () => {
  const read = (
    ref: ConversationRef,
    state: "failed" | "refreshing",
    extra: Partial<ConversationViewProps> = {},
  ) => {
    const subject = subjectOf(PREVIEW_DATA, ref);
    if (subject === undefined) throw new Error("The subject must exist.");
    return renderToStaticMarkup(
      <ConversationView
        choice={choiceOf(
          subject.picker,
          PREVIEW_DATA.pickerOptions,
          subject.machine,
        )}
        draft=""
        onChoose={ignore}
        onDraftChange={ignore}
        onSend={ignore}
        subject={{ ...subject, read: state }}
        {...extra}
      />,
    );
  };

  it("says the transcript did not load, with Retry, instead of an empty conversation", () => {
    const html = read({ kind: "session", sessionId: "pantry-sync" }, "failed", {
      onReload: ignore,
    });
    expect(html).toContain("Couldn&#x27;t load the transcript");
    expect(html).toContain(">Retry<");
    const empty = subjectOf(PREVIEW_DATA, PANTRY);
    if (empty === undefined) throw new Error("The subject must exist.");
    const none = renderToStaticMarkup(
      <ConversationView
        choice={choiceOf(
          empty.picker,
          PREVIEW_DATA.pickerOptions,
          empty.machine,
        )}
        draft=""
        onChoose={ignore}
        onDraftChange={ignore}
        onSend={ignore}
        subject={{ ...empty, messages: [], read: "failed" }}
      />,
    );
    expect(none).not.toContain("hand it a task");
  });

  it("keeps the messages while the Node is busy and says it refreshes", () => {
    const html = read(PANTRY, "refreshing");
    expect(html).toContain("Refreshing…");
    expect(html).toContain("switch between grams and ounces");
    expect(html).not.toContain("Couldn&#x27;t load the transcript");
  });
});

describe("ConversationView before the Node gave the transcript", () => {
  it("never says a Session has no messages before the Node gave its transcript: loading, then busy with Retry", () => {
    const session = subjectOf(PREVIEW_DATA, {
      kind: "session",
      sessionId: "pantry-sync",
    });
    if (session === undefined) throw new Error("The subject must exist.");
    const shown = (read: "busy" | "loading") =>
      renderToStaticMarkup(
        <ConversationView
          choice={choiceOf(
            session.picker,
            PREVIEW_DATA.pickerOptions,
            session.machine,
          )}
          draft=""
          onChoose={ignore}
          onDraftChange={ignore}
          onReload={ignore}
          onSend={ignore}
          subject={{
            ...session,
            lastKnown: "Latest answer: Synced.",
            messages: [],
            read,
          }}
        />,
      );
    const loading = shown("loading");
    expect(loading).toContain("Loading the transcript…");
    expect(loading).toContain("Latest answer: Synced.");
    expect(loading).not.toContain(session.emptyLine);
    const busy = shown("busy");
    expect(busy).toContain(
      "Couldn&#x27;t load the transcript yet: the Node is busy",
    );
    expect(busy).toContain(">Retry<");
    expect(busy).not.toContain(session.emptyLine);
  });
});
