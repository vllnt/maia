import { expect, type Page, test } from "@playwright/test";

import { replyWithFiles, replyWithImages } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";

import { expectLayoutHolds } from "./layout.ts";
import { composer, openIn, ownWords, projectUrl, seededOf } from "./shell.ts";

/**
 * Files in the chat's composer against the seeded Node: the "+", a paste
 * and a drop each add a chip, the page refuses a file the Session cannot
 * take in plain words before it sends anything, and a sent image reaches
 * the stand-in Codex, which names its media type in the reply, while the
 * transcript shows the image on the person's message. A page and a drawing
 * reach it as text and show under the message: the drawing as an image,
 * the page in a sandboxed frame that runs none of its scripts.
 */

/** A page with a script that would mark itself if it ran. */
const PAGE = Buffer.from(
  '<!doctype html><title>Chart</title><p id="total">Total 42</p><script>document.body.append("SCRIPT RAN")</script>',
);

/** A drawing: one blue bar. */
const DRAWING = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="80" height="40" fill="#2563eb"/></svg>',
);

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
      '"notes.pdf" is not a file this Session takes. It takes GIF, JPEG, PNG, SVG, WebP and HTML files.',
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

  test("a page and a drawing reach the agent and show under the message, the page with no script", async ({
    page,
  }) => {
    const sent = sentFiles(page);
    await openWork(page);
    await page.getByLabel("Attach files", { exact: true }).setInputFiles([
      { buffer: PAGE, mimeType: "text/html", name: "chart.html" },
      { buffer: DRAWING, mimeType: "image/svg+xml", name: "bar.svg" },
    ]);
    await expect(chips(page).getByRole("listitem")).toHaveText([
      /chart\.html/u,
      /bar\.svg/u,
    ]);
    const words = ownWords("Explain this chart");
    await composer(page).fill(words);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(
      conversation(page).getByText(
        replyWithFiles(words, ["chart.html", "bar.svg"]),
      ),
    ).toBeVisible({ timeout: 60_000 });
    expect(sent).toContainEqual([
      { mediaType: "text/html", name: "chart.html" },
      { mediaType: "image/svg+xml", name: "bar.svg" },
    ]);
    const mine = conversation(page)
      .getByRole("article", { name: "You" })
      .filter({ hasText: words });
    await expect(mine.getByText(words, { exact: true })).toBeVisible();
    await expect(mine.getByText("Attached file")).toHaveCount(0);
    const drawing = mine.getByRole("img", { name: "bar.svg" });
    await expect(drawing).toBeVisible();
    expect(
      await drawing.evaluate((image) =>
        image instanceof HTMLImageElement ? image.naturalWidth : 0,
      ),
    ).toBe(120);
    const frame = mine.locator('iframe[title="HTML preview"]');
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    const inner = mine
      .frameLocator('iframe[title="HTML preview"]')
      .locator('iframe[title="Page"]');
    await expect(inner).toHaveAttribute("sandbox", "");
    const shown = mine
      .frameLocator('iframe[title="HTML preview"]')
      .frameLocator('iframe[title="Page"]');
    await expect(shown.getByText("Total 42")).toBeVisible();
    await expect(shown.getByText("SCRIPT RAN")).toHaveCount(0);
    await expect(page.locator("#total")).toHaveCount(0);
    await expect(mine.getByText("chart.html")).toBeVisible();
    await expectLayoutHolds(page);
  });
});
