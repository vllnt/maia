import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { UpdateCard } from "../../host";

import { ShellUpdateCard, UPDATE_TEXT } from "./card";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const ACTIONS = { onLater: ignore, onNow: ignore, onWhenIdle: ignore };

const markupOf = (card: UpdateCard) =>
  renderToStaticMarkup(<ShellUpdateCard actions={ACTIONS} card={card} />);

/** The labels of the card's buttons, in order. */
const buttonsOf = (markup: string) =>
  [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/gu)].map(
    (match) => match[1],
  );

describe("the update card", () => {
  it("renders nothing while no update is ready", () => {
    expect(markupOf({ kind: "none" })).toBe("");
  });

  it.each([
    {
      buttons: ["Later", "Restart to update"],
      card: { busy: false, kind: "offer", version: "2.0.0" },
      name: "an idle page: Later and Restart to update",
    },
    {
      buttons: ["Later", "Update when idle"],
      card: { busy: true, kind: "offer", version: "2.0.0" },
      line: UPDATE_TEXT.busy,
      name: "a busy page: says a Session would be interrupted, Later and Update when idle",
    },
    {
      buttons: ["Updating…"],
      card: { kind: "updating", version: "2.0.0" },
      name: "while it updates: Updating…",
    },
    {
      buttons: ["Later"],
      card: { kind: "waiting", version: "2.0.0" },
      line: UPDATE_TEXT.waiting,
      name: "while it waits for idle: Later",
    },
    {
      buttons: ["Later"],
      card: { kind: "failed", version: "2.0.0" },
      line: UPDATE_TEXT.failed,
      name: "after a failed install: says the version stays, and Later",
    },
  ] satisfies readonly {
    readonly buttons: readonly string[];
    readonly card: UpdateCard;
    readonly line?: string;
    readonly name: string;
  }[])("$name", ({ buttons, card, ...expected }) => {
    const markup = markupOf(card);
    expect(markup).toContain("Maia 2.0.0 is ready");
    expect(buttonsOf(markup)).toEqual(buttons);
    expect(
      Object.values(UPDATE_TEXT).filter((text) => markup.includes(text)),
    ).toEqual("line" in expected ? [expected.line] : []);
  });
});
