import { expect, type Page, test } from "@playwright/test";

import { replyWithImages } from "../fixture.ts";
import { idOf } from "../seed.ts";

import { expectLayoutHolds } from "./layout.ts";
import { composer, openIn, ownWords, projectUrl, seededOf } from "./shell.ts";

/**
 * Files in the chat's composer against the seeded Node: the "+", a paste
 * and a drop each add a chip, the page refuses a file the Session cannot
 * take in plain words before it sends anything, and a sent image reaches
 * the stand-in Codex, which names its media type in the reply, while the
 * transcript shows the image on the person's message.
 */

/** A 1x1 PNG. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const chips = (page: Page) =>
  page.getByRole("list", { name: "Attached files" });

const openWork = async (page: Page) => {
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), "work")}`),
  );
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};

/** The attachments of each `turn.send` the page sends, by name and media type. */
const sentFiles = (page: Page) => {
  const sent: { readonly mediaType: string; readonly name: string }[][] = [];
  page.on("request", (request) => {
    const body = request.postData() ?? "";
    if (!body.includes('"method":"turn.send"')) return;
    const parsed: unknown = JSON.parse(body);
    const files =
      (parsed as { payload?: { parameters?: { attachments?: unknown[] } } })
        .payload?.parameters?.attachments ?? [];
    sent.push(
      files.map((file) => {
        const { mediaType, name } = file as { mediaType: string; name: string };
        return { mediaType, name };
      }),
    );
  });
  return sent;
};

type Dropped = {
  readonly bytes: readonly number[];
  readonly name: string;
  readonly type: string;
};

/** Fires a paste or a drop of `files` on `target`, as the browser does. */
const transfer = async (
  target: ReturnType<Page["locator"]>,
  kind: "drop" | "paste",
  files: readonly Dropped[],
) => {
  await target.evaluate(
    (element, { files: given, kind: event }) => {
      const data = new DataTransfer();
      given.forEach(({ bytes, name, type }) => {
        data.items.add(new File([new Uint8Array(bytes)], name, { type }));
      });
      element.dispatchEvent(
        event === "paste"
          ? new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: data,
            })
          : new DragEvent("drop", {
              bubbles: true,
              cancelable: true,
              dataTransfer: data,
            }),
      );
    },
    { files, kind },
  );
};

test.describe("files in the chat", { tag: "@flow:session-send" }, () => {
  test("an image picked with + reaches the agent and shows on the message", async ({
    page,
  }) => {
    const sent = sentFiles(page);
    await openWork(page);
    await page.getByLabel("Attach files", { exact: true }).setInputFiles({
      buffer: PNG,
      mimeType: "image/png",
      name: "dot.png",
    });
    await expect(chips(page).getByRole("listitem")).toHaveText([/dot\.png/u]);
    const words = ownWords("What is in this image");
    await composer(page).fill(words);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(chips(page)).toBeHidden();
    await expect(
      conversation(page).getByText(replyWithImages(words, ["image/png"])),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      conversation(page)
        .getByRole("article", { name: "You" })
        .filter({ hasText: words })
        .getByText("1 image attached"),
    ).toBeVisible();
    expect(sent).toContainEqual([{ mediaType: "image/png", name: "dot.png" }]);
    await expectLayoutHolds(page);
  });

  test("a paste and a drop add chips, Remove takes one off, and a file the Session cannot take is refused before send", async ({
    page,
  }) => {
    const sent = sentFiles(page);
    await openWork(page);
    const bytes = [...PNG];
    await transfer(composer(page), "paste", [
      { bytes, name: "pasted.png", type: "image/png" },
    ]);
    await transfer(composer(page), "drop", [
      { bytes, name: "dropped.png", type: "image/png" },
      { bytes: [37, 80, 68, 70], name: "notes.pdf", type: "application/pdf" },
    ]);
    await expect(chips(page).getByRole("listitem")).toHaveText([
      /pasted\.png/u,
      /dropped\.png/u,
    ]);
    await expect(
      page.getByRole("alert").filter({ hasText: "notes.pdf" }),
    ).toHaveText(
      '"notes.pdf" is not a file this Session takes. It takes GIF, JPEG, PNG and WebP images.',
    );
    await page.getByRole("button", { name: "Remove pasted.png" }).click();
    await expect(chips(page).getByRole("listitem")).toHaveText([
      /dropped\.png/u,
    ]);
    await expect(
      page.getByRole("alert").filter({ hasText: "notes.pdf" }),
    ).toBeHidden();
    // The page sent nothing: files wait for the message.
    expect(sent).toStrictEqual([]);
  });
});
