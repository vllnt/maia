import { createSocket } from "node:dgram";

import { expect, type Page, test } from "@playwright/test";

import { expectLayoutHolds } from "../../layout/layout.ts";
import {
  expectNoSeriousViolations,
  expectQuiet,
  watchPage,
} from "../../layout/shell.ts";
import {
  COUNTER,
  ELSEWHERE,
  LEAVING,
  LEAVING_ELSEWHERE,
  LINKING,
  PROBE,
  stunPage,
} from "../html-preview-pages.ts";

import {
  boxOf,
  CAP,
  conversation,
  fenced,
  FRAME,
  FRAME_PATH,
  frameIn,
  heightOf,
  openSpoken,
  PAGE_FRAME,
  previews,
  runPreview,
  runPreviews,
} from "./shared.ts";

const FRAME_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts";

const LEFT =
  "This page tried to leave the preview, so it was stopped. This is its source.";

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
});
