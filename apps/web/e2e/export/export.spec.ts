import { expect, type Page, test } from "@playwright/test";

import { speak } from "../codex/faked.ts";
import { FIXTURES, PROJECTS } from "../flows/fixture.ts";
import { idOf } from "../seed/seed.ts";
import { expectLayoutHolds } from "../shell/layout/layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  projectRow,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  urlOf,
  watchPage,
  whenHydrated,
} from "../shell/layout/shell.ts";

/**
 * The static export as a shell hosts it: one HTML file per page, the shell
 * served for every `/preview` path the export has no file for, no Next
 * server. A person signs in through the test Node, opens a Workspace, a
 * Project and a Session, goes back, and reloads a deep link.
 */
const MAIN = FIXTURES.find(({ key }) => key === "main")?.title ?? "main";

/** A screen's title, after the unread count the attention views put first, as "(2) ". */
const titled = (name: string) =>
  new RegExp(`^(?:\\(\\d+\\) )?${name} · Maia$`, "u");

/**
 * Loads `address` afresh, a path the export has no file for, so the host
 * answers with the root page: the Web Project's Workspace, which is not the
 * one `/preview` opens first.
 */
const openByAddress = async (page: Page, address: string) => {
  await page.goto(address);
  await whenHydrated(page);
  await expect(page).toHaveURL(address);
};

const sessionRow = (page: Page) =>
  rightPanel(page)
    .getByRole("region", { name: "Sessions" })
    .getByRole("link", { name: new RegExp(MAIN, "u") });

const sessionHeading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: MAIN });

const FRAME_PATH = "/html-preview/frame.html";

/** A page that says its origin and whether a request to the Node left the frame. */
const REACHING = `<p id="out">static</p>
<script>fetch("/panel/api/escape-export").then(() => "sent", () => "refused").then((how) => { document.getElementById("out").textContent = self.origin + " " + how; });</script>`;

/** An origin that is not the app's. The spec answers it itself, so no request goes out to it. */
const ELSEWHERE = "https://elsewhere.example";

/** Pages that send their own frame away: to the Node, and to another origin at once and after a moment. */
const LEAVING = [
  `<script>location.href = "/panel/api/escape-navigation";</script><p>to the Node</p>`,
  `<script>location.href = "${ELSEWHERE}/land?d=now";</script><p>elsewhere now</p>`,
  `<p>elsewhere later</p><script>setTimeout(() => { location.href = "${ELSEWHERE}/land?d=later"; }, 200);</script>`,
];

/** Every request to an \`escape-\` address of the Node that left the browser, by its path. */
const watchEscapes = async (page: Page) => {
  const reached: string[] = [];
  await page.route("**/panel/api/escape-*", async (route) => {
    reached.push(new URL(route.request().url()).pathname);
    await route.fulfill({ status: 204 });
  });
  return reached;
};

test.describe("the static export, served as a shell serves it", () => {
  test(
    "opens a Workspace, a Project and a Session, back and reload included",
    {
      tag: "@flow:frame",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await urlOf());
      await expect(page).toHaveURL(/\/preview\/w\/[^/]+$/u);
      await expect(page).toHaveTitle(titled("Workspace"));
      await expectLayoutHolds(page);

      await openByAddress(page, await inProject("web"));
      await expect(page).toHaveTitle(titled("Workspace"));

      await projectRow(page, PROJECTS.web.name).click();
      await expect(page).toHaveURL(await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await expect(composer(page)).toBeVisible();

      await showPanel(page);
      await sessionRow(page).click();
      const session = await projectUrl(
        "web",
        `/s/${idOf(await seededOf(), "main")}`,
      );
      await expect(page).toHaveURL(session);
      await expect(sessionHeading(page)).toBeVisible();
      await expect(
        page.getByRole("log", { name: "Conversation" }),
      ).toBeVisible();
      await expect(page).toHaveTitle(titled("Session"));

      await page.goBack();
      await expect(page).toHaveURL(await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await page.goForward();
      await expect(sessionHeading(page)).toBeVisible();

      await page.reload();
      await whenHydrated(page);
      await expect(page).toHaveURL(session);
      await expect(sessionHeading(page)).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "an html block, once opened, runs in the frame's exported document, which no header guards, and sends nothing",
    {
      tag: "@flow:session-html-preview",
    },
    async ({ page }) => {
      const sent = await watchEscapes(page);
      const frameAnswer = page.waitForResponse((response) =>
        response.url().endsWith(FRAME_PATH),
      );
      await speak(page, [
        { role: "user", text: "Show me the page." },
        { role: "assistant", text: `\`\`\`html\n${REACHING}\n\`\`\`` },
      ]);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
      );
      const preview = page
        .getByRole("log", { name: "Conversation" })
        .getByRole("region", { name: "HTML preview" });
      await preview.getByRole("radio", { name: "Rendered" }).click();
      const frame = preview.locator('iframe[title="HTML preview"]');
      await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
      await expect(frame).toHaveAttribute("src", FRAME_PATH);
      await expect(
        frame
          .contentFrame()
          .locator('iframe[title="Page"]')
          .contentFrame()
          .locator("#out"),
      ).toHaveText("null refused");
      const answer = await frameAnswer;
      expect(answer.headers()["content-security-policy"]).toBeUndefined();
      // The browser reports the refused request as a console error, so this
      // test checks what left the browser instead: the page's own control alone.
      await page.evaluate(() => fetch("/panel/api/escape-control"));
      expect(sent).toEqual(["/panel/api/escape-control"]);
      await expectLayoutHolds(page);
    },
  );

  test(
    "a page that sends its frame away sends nothing, with no header of this host to stop it",
    {
      tag: "@flow:session-html-preview",
    },
    async ({ page }) => {
      const sent = await watchEscapes(page);
      const elsewhere: string[] = [];
      await page.context().route(`${ELSEWHERE}/**`, async (route) => {
        elsewhere.push(new URL(route.request().url()).pathname);
        await route.fulfill({
          body: "<p>elsewhere</p>",
          contentType: "text/html",
        });
      });
      const hostAnswer = page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          response.request().frame() === page.mainFrame(),
      );
      await speak(page, [
        { role: "user", text: "Show me the pages." },
        ...LEAVING.map((html) => ({
          role: "assistant" as const,
          text: `\`\`\`html\n${html}\n\`\`\``,
        })),
      ]);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
      );
      const host = await hostAnswer;
      expect(host.headers()["content-security-policy"]).toBeUndefined();
      const conversation = page.getByRole("log", { name: "Conversation" });
      const previews = conversation.getByRole("region", {
        name: "HTML preview",
      });
      await LEAVING.reduce<Promise<void>>(
        (ready, _, index) =>
          ready.then(() =>
            previews
              .nth(index)
              .getByRole("radio", { name: "Rendered" })
              .click(),
          ),
        Promise.resolve(),
      );
      await expect(
        conversation.getByText(
          "This page tried to leave the preview, so it was stopped. This is its source.",
        ),
      ).toHaveCount(LEAVING.length);
      await expect(conversation.locator("iframe")).toHaveCount(0);

      // Of the two origins the pages aimed at, the page's own control and a
      // tab the person opens alone arrived.
      await page.evaluate(() => fetch("/panel/api/escape-control"));
      const tab = await page.context().newPage();
      await tab.goto(`${ELSEWHERE}/control`);
      await tab.close();
      expect(sent).toEqual(["/panel/api/escape-control"]);
      expect(elsewhere).toEqual(["/control"]);
    },
  );

  test(
    "a Project's Routines address keeps its #routines through the move to the Project's Home",
    {
      tag: "@flow:routines",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/routines"));
      await expect(page).toHaveURL(`${await projectUrl("web")}#routines`);
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      expectQuiet(watched);
    },
  );

  test(
    "a served build ignores ?mock=: no fixture cookie, and the Node answers as itself",
    {
      tag: "@flow:project-home",
    },
    async ({ context, page }) => {
      const watched = watchPage(page);
      // `refused` would turn every Node answer away if a fixture applied here.
      await openIn(page, `${await projectUrl("web")}?mock=refused`);
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await page.goto(`${await projectUrl("web")}?mock=reader`);
      await whenHydrated(page);
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      const cookies = await context.cookies();
      expect(cookies.filter(({ name }) => name === "maia-fixture")).toEqual([]);
      expectQuiet(watched);
    },
  );

  test(
    "/ opens the shell, and an unknown section says so inside it",
    {
      tag: "@flow:not-found",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      const shell = await urlOf();
      await openIn(page, shell.replace(/\/preview$/u, "/"));
      await expect(page).toHaveURL(/\/preview\/w\/[^/]+$/u);
      await page.goto(await urlOf("/settings/no-such-section"));
      await whenHydrated(page);
      await expect(page.getByText("There is no such section")).toBeVisible();
      await expect(page.getByRole("banner")).toBeVisible();
      await expect(page).toHaveTitle(titled("Settings"));
      expectQuiet(watched);
    },
  );
});
