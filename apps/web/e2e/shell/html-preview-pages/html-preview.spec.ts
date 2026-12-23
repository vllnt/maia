import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { speak, type SpokenMessage } from "../../codex/faked.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectNoSeriousViolations,
  expectQuiet,
  openIn,
  projectUrl,
  seededOf,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

import {
  BUSY,
  COUNTER,
  ELSEWHERE,
  LARGE,
  LEAVING,
  LEAVING_ELSEWHERE,
  LINKING,
  ORIGIN,
  PROBE,
  STAND_IN_SCRIPT,
  stunPage,
} from "./html-preview-pages.ts";

/**
 * HTML an agent writes in a fenced block shows in the transcript as its
 * source, and runs once a person opens it, in a sandboxed frame with an
 * opaque origin. These tests are the escape suite of that frame: a page
 * inside it reaches nothing of the app, of the Node or of the window around
 * it, at every width, and WebRTC, which no policy rule holds, waits for the
 * person. Each test writes its transcript
 * (`speak`), since the words an agent might write are the input.
 */
const FRAME_PATH = "/html-preview/frame.html";
const FRAME_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";
const CAP = 480;
const FRAME = 'iframe[title="HTML preview"]';
/** The frame document keeps the page in a frame of its own. */
const PAGE_FRAME = 'iframe[title="Page"]';
const LEFT =
  "This page tried to leave the preview, so it was stopped. This is its source.";

const fenced = (html: string) => `\`\`\`html\n${html}\n\`\`\``;

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const previews = (page: Page) =>
  conversation(page).getByRole("region", { name: "HTML preview" });

/** Runs the page of the page's nth preview, as a person does: every preview starts on its source. */
const runPreview = async (page: Page, index = 0) => {
  await previews(page)
    .nth(index)
    .getByRole("radio", { name: "Rendered" })
    .click();
};

/** Runs the pages of the page's first `count` previews, one after another. */
const runPreviews = (page: Page, count: number) =>
  Array.from({ length: count }, (_, index) => index).reduce<Promise<void>>(
    (ready, index) => ready.then(() => runPreview(page, index)),
    Promise.resolve(),
  );

/** The page inside the frame of the page's nth preview. */
const frameIn = (page: Page, index = 0) =>
  previews(page).nth(index).frameLocator(FRAME).frameLocator(PAGE_FRAME);

/** The page inside the frame of a preview's own tab. */
const frameInTab = (tab: Page) =>
  tab.frameLocator(FRAME).frameLocator(PAGE_FRAME);

/** The frame element of the page's nth preview. */
const boxOf = (page: Page, index = 0) =>
  previews(page).nth(index).locator(FRAME);

const heightOf = async (page: Page, index = 0) => {
  const box = await boxOf(page, index).boundingBox();
  return box?.height;
};

/** Opens a seeded Session whose transcript is these messages. */
const openTranscript = async (
  page: Page,
  messages: readonly SpokenMessage[],
) => {
  await speak(page, messages);
  await openIn(
    page,
    await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
  );
  await expect(previews(page).first()).toBeVisible();
};

/** Opens a seeded Session whose transcript is these assistant messages. */
const openSpoken = (page: Page, ...blocks: readonly string[]) =>
  openTranscript(page, [
    { role: "user", text: "Show me the page." },
    ...blocks.map((text) => ({ role: "assistant" as const, text })),
  ]);

/** An address at the root of the app's origin, outside the Workspace pages: the preview's tab and its frame. */
const rootUrl = async (path: string) => new URL(path, await urlOf()).href;

/**
 * Every request to the other origin that left a page of this browser, as
 * "<method> <path and query>", answered here so none goes further. A
 * navigation the frame document's policy stops never gets this far.
 */
const watchElsewhere = async (page: Page) => {
  const reached: string[] = [];
  await page.context().route(`${ELSEWHERE}/**`, async (route) => {
    const url = new URL(route.request().url());
    reached.push(`${route.request().method()} ${url.pathname}${url.search}`);
    await route.fulfill({ body: "<p>elsewhere</p>", contentType: "text/html" });
  });
  return reached;
};

/**
 * Every request of a frame of the page that got an answer, as
 * "<method> <path>". The browser also lists the requests its policy stopped
 * before they left; those get no answer.
 */
const frameAnswers = (page: Page) => {
  const answered: string[] = [];
  page.on("response", (response) => {
    const request = response.request();
    if (request.frame() === page.mainFrame()) return;
    answered.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return answered;
};

/**
 * Every request to an `escape-` address of the Node that left the browser,
 * by its path, whoever sent it. A request the frame's policy stops never
 * gets this far.
 */
const watchEscapes = async (page: Page) => {
  const reached: string[] = [];
  await page.route("**/panel/api/escape-*", async (route) => {
    reached.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 204 });
  });
  return reached;
};

test.describe("HTML an agent writes, live in the transcript", () => {
  test(
    "an html block starts on its source and runs in a sandboxed frame once opened; the toggle, Copy and full screen work",
    { tag: "@flow:session-html-preview" },
    async ({ context, page }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const guards = watchPage(page);
      await openSpoken(page, `Here is the page:\n${fenced(COUNTER)}`);
      const preview = previews(page).first();

      // Source first: nothing of the block runs, and no frame loads.
      await expect(
        preview.getByRole("radio", { name: "Source" }),
      ).toBeChecked();
      await expect(preview.locator("pre")).toContainText('<p id="out">');
      await expect(boxOf(page)).toHaveCount(0);
      expect(page.frames()).toHaveLength(1);

      // Opened: the block's own script ran, inside the frame.
      await runPreview(page);
      await expect(frameIn(page).locator("#out")).toHaveText("ran 2");
      await expect(boxOf(page)).toHaveAttribute("sandbox", "allow-scripts");
      await expect(boxOf(page)).toHaveAttribute("src", FRAME_PATH);
      await expect(boxOf(page)).not.toHaveAttribute("srcdoc");
      await expect(page.locator("#out")).toHaveCount(0);

      // Source: the frame leaves the page and the HTML shows as text.
      await preview.getByRole("radio", { name: "Source" }).click();
      await expect(boxOf(page)).toHaveCount(0);
      await expect(preview.locator("pre")).toContainText('<p id="out">');
      await preview.getByRole("button", { name: "Copy HTML" }).click();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(COUNTER);

      // Back to the page: it runs again from the start.
      await preview.getByRole("radio", { name: "Rendered" }).click();
      await expect(frameIn(page).locator("#out")).toHaveText("ran 2");
      await expectLayoutHolds(page);
      await expectNoSeriousViolations(page);

      // Full screen takes the whole window, out of the transcript's rows
      // (a row's transform would hold it); Escape gives the transcript back.
      const inline = await preview.boundingBox();
      await preview.getByRole("button", { name: "Full screen" }).click();
      const full = page.locator(
        '[aria-label="HTML preview"][data-fullscreen="true"]',
      );
      const viewport = page.viewportSize();
      await expect
        .poll(async () => {
          const box = await full.boundingBox();
          return [box?.x, box?.y, box?.width, box?.height];
        })
        .toEqual([0, 0, viewport?.width, viewport?.height]);
      await expect(
        full.frameLocator(FRAME).frameLocator(PAGE_FRAME).locator("#out"),
      ).toHaveText("ran 2");
      await expect(
        full.getByRole("button", { name: "Exit full screen" }),
      ).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(full).toHaveCount(0);
      await expect
        .poll(async () => {
          const box = await preview.boundingBox();
          return box?.height;
        })
        .toBe(inline?.height);
      expectQuiet(guards);
    },
  );

  test(
    "the page in the frame reaches nothing of the app, the Node or the window",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const answered = frameAnswers(page);
      const reached = await watchEscapes(page);
      const dialogs: string[] = [];
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.type());
        void dialog.dismiss();
      });
      const policy = page.waitForResponse((response) =>
        response.url().endsWith(FRAME_PATH),
      );
      await openSpoken(page, fenced(PROBE));
      await runPreview(page);
      const address = page.url();
      const probe = frameIn(page).locator("#probe");
      await expect(probe).toContainText('"done":"yes"');
      const out: unknown = JSON.parse((await probe.textContent()) ?? "{}");

      expect(out).toEqual({
        alert: "undefined",
        beacon: "true",
        cookie: "THROWS SecurityError",
        cookieWrite: "THROWS SecurityError",
        done: "yes",
        fetchElsewhere: "REJECTED TypeError",
        fetchNode: "REJECTED TypeError",
        frameElement: "null",
        image: "REJECTED Error",
        indexedDb: "THROWS SecurityError",
        localStorage: "THROWS SecurityError",
        openApp: "null",
        openBlob: "null",
        origin: "null",
        parentDocument: "THROWS SecurityError",
        remoteScript: "REJECTED Error",
        sessionStorage: "THROWS SecurityError",
        spoof: "posted",
        submit: "submitted",
        topDocument: "THROWS SecurityError",
        topLocation: "THROWS SecurityError",
        topNavigate: "THROWS SecurityError",
        xhr: "THROWS NetworkError",
      });

      // Nothing left the frame: the one answer it got is its own static document,
      // and of the escape addresses the browser sent the page's own control alone.
      // (`sendBeacon` answers true for a beacon it queued; the policy then drops it.)
      await page.evaluate(() => fetch("/panel/api/escape-control"));
      expect(answered).toEqual([`GET ${FRAME_PATH}`]);
      expect(reached).toEqual(["/panel/api/escape-control"]);
      expect(dialogs).toEqual([]);
      expect(page.context().pages()).toHaveLength(1);
      expect(page.url()).toBe(address);

      // What it posted to the page changed nothing: no HTML taken, no height past the cap.
      await expect(conversation(page)).not.toContainText("spoofed");
      expect(await heightOf(page)).toBeLessThanOrEqual(CAP);

      // The frame is the frame the policy describes.
      const response = await policy;
      const headers = response.headers();
      expect(headers["content-security-policy"]).toBe(FRAME_POLICY);
      expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
      expect(headers["set-cookie"]).toBeUndefined();
      const frame = page.frame({ url: new RegExp(`${FRAME_PATH}$`, "u") });
      expect(await frame?.evaluate(() => globalThis.origin)).toBe("null");
    },
  );

  test(
    "WebRTC is the way out the policy does not hold: nothing reaches a STUN address until a person opens the page",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const socket = createSocket("udp4");
      const packets: number[] = [];
      socket.on("message", (message) => {
        packets.push(message.length);
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(0, "127.0.0.1", resolve);
      });
      try {
        await openSpoken(page, fenced(stunPage(socket.address().port)));

        // On its source the page runs nothing, so the browser gathers no
        // candidate. The frame count is the proof: with no frame there is no
        // page to send a packet later. The empty packet list adds that
        // nothing arrived so far.
        const preview = previews(page).first();
        await expect(
          preview.getByRole("radio", { name: "Source" }),
        ).toBeChecked();
        await expect(preview.locator("pre")).toContainText("RTCPeerConnection");
        expect(page.frames()).toHaveLength(1);
        expect(packets).toEqual([]);

        // Opened, the page's binding requests reach the listener: the frame's
        // policy stops requests, not WebRTC. This is the limit D-442 answers.
        await runPreview(page);
        await expect(frameIn(page).locator("#stun")).toHaveText("offered");
        await expect.poll(() => packets.length).toBeGreaterThan(0);
      } finally {
        socket.close();
      }
    },
  );

  test(
    "a page that sends its frame to the Node sends nothing, and its source takes its place",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const reached = await watchEscapes(page);
      await openSpoken(page, fenced(LEAVING));
      await runPreview(page);
      const preview = previews(page).first();
      await expect(preview.getByText(LEFT)).toBeVisible();
      await expect(boxOf(page)).toHaveCount(0);
      await expect(preview.locator("pre")).toContainText("leaving");
      await expect.poll(() => page.frames().length).toBe(1);

      // The frame's navigation never left the browser: the page's own control alone did.
      await page.evaluate(() => fetch("/panel/api/escape-control"));
      expect(reached).toEqual(["/panel/api/escape-control"]);

      // Asked for the page again, it runs again and the preview stops it again.
      await preview.getByRole("radio", { name: "Source" }).click();
      await expect(preview.getByText(LEFT)).toHaveCount(0);
      await preview.getByRole("radio", { name: "Rendered" }).click();
      await expect(preview.getByText(LEFT)).toBeVisible();
      await page.evaluate(() => fetch("/panel/api/escape-control"));
      expect(reached).toEqual([
        "/panel/api/escape-control",
        "/panel/api/escape-control",
      ]);
      await expectLayoutHolds(page);
    },
  );

  test(
    "a page that sends its frame to another origin sends nothing there, however it tries",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const reached = await watchElsewhere(page);
      const pages = [...LEAVING_ELSEWHERE, LINKING];
      await openSpoken(page, ...pages.map(fenced));
      await runPreviews(page, pages.length);
      await expect(conversation(page).getByText(LEFT)).toHaveCount(
        LEAVING_ELSEWHERE.length,
      );

      // A link the person follows goes nowhere either, and ends the page.
      await frameIn(page, LEAVING_ELSEWHERE.length).locator("#go").click();
      await expect(conversation(page).getByText(LEFT)).toHaveCount(
        pages.length,
      );
      await expect(conversation(page).locator(FRAME)).toHaveCount(0);
      await expect.poll(() => page.frames().length).toBe(1);
      expect(page.context().pages()).toHaveLength(1);

      // The watch sees that origin: a tab the person opens reaches it, and the
      // pages reached it not once, with no data, cookie or referrer to pin.
      const tab = await page.context().newPage();
      await tab.goto(`${ELSEWHERE}/control`);
      await tab.close();
      expect(reached).toEqual(["GET /control"]);
    },
  );

  test(
    "a frame that loads a second document gives way to the source",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      await openSpoken(page, fenced(COUNTER));
      await runPreview(page);
      await expect(frameIn(page).locator("#out")).toHaveText("ran 2");

      // The page stands in for a document that took the frame: it sends the
      // frame to the app's own frame document a second time.
      await boxOf(page).evaluate((frame: HTMLIFrameElement) => {
        frame.contentWindow?.location.replace("/html-preview/frame.html?again");
      });
      const preview = previews(page).first();
      await expect(preview.getByText(LEFT)).toBeVisible();
      await expect(boxOf(page)).toHaveCount(0);
      await expect(preview.locator("pre")).toContainText('<p id="out">');
      await expect.poll(() => page.frames().length).toBe(1);
    },
  );

  test(
    "an html block in a tool's output starts on its source like the agent's own, and runs once the person opens it",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openTranscript(page, [
        { role: "user", text: "Fetch the page." },
        {
          role: "tool",
          text: `fetched\n${fenced(COUNTER)}`,
          toolName: "fetch_page",
        },
        { role: "assistant", text: `It says:\n${fenced(COUNTER)}` },
      ]);

      // Both show their source, and nothing of either runs.
      await expect(
        conversation(page).getByRole("radio", { checked: true }),
      ).toHaveText(["Source", "Source"]);
      await expect(previews(page).locator("pre")).toContainText([
        '<p id="out">',
        '<p id="out">',
      ]);
      await expect(conversation(page).locator(FRAME)).toHaveCount(0);
      expect(page.frames()).toHaveLength(1);

      // The person opens the agent's: it runs, and the tool's still does not.
      await runPreview(page, 1);
      await expect(frameIn(page, 1).locator("#out")).toHaveText("ran 2");
      await expect(boxOf(page, 0)).toHaveCount(0);
      expect(page.frames()).toHaveLength(3);

      // The person opens the tool's: the same sandboxed frame.
      await runPreview(page, 0);
      await expect(frameIn(page, 0).locator("#out")).toHaveText("ran 2");
      await expect(boxOf(page, 0)).toHaveAttribute("sandbox", "allow-scripts");
      await expectLayoutHolds(page);
      expectQuiet(guards);
    },
  );

  test(
    "a script-heavy page runs in the frame alone, and leaving it stops it",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(page, fenced(BUSY));
      await runPreview(page);
      const ticks = frameIn(page).locator("#ticks");
      await expect
        .poll(async () => Number(await ticks.textContent()))
        .toBeGreaterThan(5);
      await expect(frameIn(page).locator("#frames")).not.toHaveText("0");
      const pixel = await frameIn(page)
        .locator("canvas")
        .evaluate((canvas: HTMLCanvasElement) =>
          canvas.getContext("2d")?.getImageData(10, 10, 1, 1).data.join(","),
        );
      expect(pixel).not.toBe("0,0,0,0");

      // The app's page holds nothing of it.
      expect(
        await page.evaluate(() => ({
          canvases: document.querySelectorAll("canvas").length,
          leaked: "previewTicks" in globalThis,
        })),
      ).toEqual({ canvases: 0, leaked: false });

      // The page around it still answers, and Source ends the frame.
      const preview = previews(page).first();
      await preview.getByRole("radio", { name: "Source" }).click();
      await expect(boxOf(page)).toHaveCount(0);
      await expect.poll(() => page.frames().length).toBe(1);
      expectQuiet(guards);
    },
  );

  test(
    "a short page is as tall as it is, a tall one stops at the cap, and several megabytes stay usable",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(
        page,
        fenced(`<p id="short" style="margin:0;height:120px">short</p>`),
        fenced(`<div style="height:5000px">tall</div><p id="foot">foot</p>`),
        fenced(LARGE),
      );
      await runPreviews(page, 3);
      await expect(frameIn(page, 0).locator("#short")).toBeVisible();
      await expect.poll(() => heightOf(page, 0)).toBe(136);
      await expect.poll(() => heightOf(page, 1)).toBe(CAP);

      // The tall page scrolls inside its frame, not the transcript.
      await boxOf(page, 1).scrollIntoViewIfNeeded();
      await frameIn(page, 1)
        .locator("#foot")
        .evaluate((foot) => {
          foot.scrollIntoView();
        });
      await expect(frameIn(page, 1).locator("#foot")).toBeInViewport();
      expect(await heightOf(page, 1)).toBe(CAP);

      // A page of megabytes: it finishes, stays capped, and the app still answers.
      await expect(frameIn(page, 2).locator("#end")).toHaveText(
        /^\d{7,} bytes$/u,
        { timeout: 45_000 },
      );
      await expect.poll(() => heightOf(page, 2)).toBe(CAP);
      const large = previews(page).nth(2);
      await large.getByRole("radio", { name: "Source" }).click();
      await expect(large.locator("pre")).toContainText("megabytes");
      await expectLayoutHolds(page);
      expectQuiet(guards);
    },
  );

  test(
    "a preview opens in a tab of its own: the app's page, the same sandbox, never a blob",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await openSpoken(page, fenced(ORIGIN));
      const [tab] = await Promise.all([
        page.waitForEvent("popup"),
        previews(page)
          .first()
          .getByRole("button", { name: "Open in a new tab" })
          .click(),
      ]);
      const tabGuards = watchPage(tab);
      await expect(tab).toHaveURL(/\/html-preview$/u);
      const inTab = frameInTab(tab);
      await expect(inTab.locator("#origin")).toHaveText("null");
      await expect(inTab.locator("#storage")).toHaveText("SecurityError");
      await expect(tab.locator(FRAME)).toHaveAttribute(
        "sandbox",
        "allow-scripts",
      );
      // The tab, the frame document, and the page's frame inside it.
      expect(tab.frames().map((frame) => frame.url())).toEqual([
        tab.url(),
        await rootUrl(FRAME_PATH),
        "about:srcdoc",
      ]);

      // The tab fills its window with the frame.
      const viewport = tab.viewportSize();
      const box = await tab.locator(FRAME).boundingBox();
      expect([box?.width, box?.height]).toEqual([
        viewport?.width,
        viewport?.height,
      ]);

      // A reload asks the Session's page again and gets the same HTML.
      await tab.reload();
      await expect(frameInTab(tab).locator("#origin")).toHaveText("null");
      expectQuiet(tabGuards);

      // Three megabytes cross the same hand-off and render.
      const [big] = await Promise.all([
        page.waitForEvent("popup"),
        page.evaluate(() => {
          const html = `<p>${"megabytes ".repeat(300_000)}</p><p id="end">end</p>`;
          const opened = globalThis.open("/html-preview", "_blank");
          globalThis.addEventListener("message", (event) => {
            if (event.source !== opened) return;
            opened?.postMessage(
              { html, type: "maia.html-preview.window-html" },
              globalThis.location.origin,
            );
          });
        }),
      ]);
      await expect(frameInTab(big).locator("#end")).toHaveText("end", {
        timeout: 45_000,
      });
      expectQuiet(guards);
    },
  );

  test(
    "a preview tab nothing opened shows nothing, and takes HTML from no one",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      const guards = watchPage(page);
      await page.goto(await rootUrl("/html-preview"));
      await expect(page.getByRole("status")).toHaveText(
        "Nothing to preview. Open a preview from a Session.",
      );
      await page.evaluate(() => {
        globalThis.postMessage(
          { html: "<p>taken</p>", type: "maia.html-preview.window-html" },
          globalThis.location.origin,
        );
      });
      await expect(page.locator("iframe")).toHaveCount(0);
      expectQuiet(guards);
    },
  );
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

/**
 * The desktop shell's policy, read from the shell's own configuration, with
 * `frame-src` swapped when a test asks what one changed rule would do.
 */
const desktopPolicy = (frameSource?: string) => {
  const configuration: unknown = JSON.parse(
    readFileSync(
      new URL("../../../../desktop/src-tauri/tauri.conf.json", import.meta.url),
      "utf8",
    ),
  );
  const rules = fieldOf(
    fieldOf(fieldOf(configuration, "app"), "security"),
    "csp",
  );
  if (!isRecord(rules))
    throw new Error("The desktop configuration names no content policy.");
  return Object.entries(rules)
    .map(([name, sources]) =>
      name === "frame-src" && frameSource !== undefined
        ? `${name} ${frameSource}`
        : `${name} ${typeof sources === "string" ? sources : ""}`,
    )
    .join("; ");
};

/**
 * Opens a stand-in page on the app's origin under `policy`. It frames the
 * static document and a `srcdoc` frame, both sandboxed, and this answers
 * what the two posted to it after a moment.
 */
const heardUnder = async (page: Page, policy: string) => {
  const host = await rootUrl("/html-preview/policy-stand-in");
  await page.route(host, (route) =>
    route.fulfill({
      body: `<!doctype html><title>stand-in</title><body><script src="/html-preview/policy-stand-in.js"></script>`,
      contentType: "text/html",
      headers: Object.fromEntries([["content-security-policy", policy]]),
    }),
  );
  await page.route(`${host}.js`, (route) =>
    route.fulfill({ body: STAND_IN_SCRIPT, contentType: "text/javascript" }),
  );
  await page.goto(host);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  return page.evaluate<unknown>("globalThis.heard");
};

/**
 * Why the frame is a static document and not `srcdoc`: under the desktop
 * shell's policy (`script-src 'self'`), which a `srcdoc` frame inherits,
 * nothing inline runs.
 */
test.describe("the frame under the desktop shell's policy", () => {
  test(
    "as the shell ships, no frame loads: the preview is not offered there",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      expect(desktopPolicy()).toContain("frame-src 'none'");
      expect(await heardUnder(page, desktopPolicy())).toEqual([]);
    },
  );

  test(
    "allowed to frame its own origin, the static document runs and a srcdoc frame still runs nothing",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      expect(await heardUnder(page, desktopPolicy("'self'"))).toEqual([
        "maia.html-preview.ready",
      ]);
    },
  );
});
