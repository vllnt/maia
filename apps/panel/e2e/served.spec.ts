import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import {
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
} from "@maiaos/protocol";
import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { PANEL_SESSION_STORAGE_KEY } from "@maiaos/sdk/browser/effect";
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { collectErrors } from "./test-node/harness.js";
import { SEEDED } from "./test-node/seed.js";
import { type ServedNode, startServedNode } from "./test-node/served.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".artifacts",
  "app-2-3x",
);

/** What each screen shows through the real Node: a seeded record, or the empty state of what it lacks. */
const SCREENS = [
  { name: "Agents", shows: SEEDED.agent },
  { name: "Routines", shows: SEEDED.routine },
  { name: "Interactions", shows: "No Sessions in this Project yet." },
  { name: "Sessions", shows: "No Sessions in this Project yet." },
];

/** Before the change feed, the Sessions list read the Node again every 10 seconds. */
const OLD_POLL_MS = 10_000;

/** The most a rename may take to show on the Sessions list: the feed's settle (0.5 s) and one read, with room for a loaded host. */
const RENAME_SHOWS_WITHIN_MS = 5000;

/**
 * The wait before each rename, one per rename. The waits differ, so the
 * renames land at different points of the old 10 second poll instead of
 * the same one; the test times each from the Node's receipt to its new title
 * on the page.
 */
const RENAME_WAITS_MS = [500, 2500, 4500, 6500, 8500];

/**
 * Chromium logs each 4xx response as a console error. A spec that makes the
 * Node refuse a session expects these, and no other error.
 */
const REFUSED =
  "Failed to load resource: the server responded with a status of 401";

type Watched = {
  readonly errors: string[];
  readonly requests: string[];
};

const run: { served?: ServedNode; watched: Watched } = {
  watched: { errors: [], requests: [] },
};

const servedOf = (): ServedNode => {
  if (run.served === undefined) throw new Error("The test Node did not start.");
  return run.served;
};

const originOf = () => servedOf().node.origin;

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

const choose = async (page: Page, name: string) => {
  await openNavigation(page);
  await page.getByRole("link", { name }).click();
};

const goTo = async (page: Page, name: string) => {
  await choose(page, name);
  await expect(heading(page, name)).toBeVisible();
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

/** Records the page's console errors and the address of every request it makes. */
const watch = (page: Page): Watched => {
  const watched: Watched = { errors: collectErrors(page), requests: [] };
  page.on("request", (request) => {
    watched.requests.push(request.url());
  });
  return watched;
};

/** Opens the page `maia panel open` printed and waits for the signed-in panel. */
const signIn = async (page: Page) => {
  const address = await servedOf().pairingPage();
  expect(address).toMatch(
    new RegExp(
      `^${originOf()}${NODE_API_PANEL_PATH}#code=[A-Za-z0-9_-]{43}$`,
      "u",
    ),
  );
  await page.goto(address);
  await expect(heading(page, "Agents")).toBeVisible();
  return address;
};

const signInAgain = (page: Page) => heading(page, "Sign in again");

/** The address `maia panel open` opens in the browser: the panel, with no code. */
const panelAddress = () => `${originOf()}${NODE_API_PANEL_PATH}`;

const pasteField = (page: Page) => page.getByLabel("Sign-in link or code");

const signInButton = (page: Page) =>
  page.getByRole("button", { exact: true, name: "Sign in" });

const historyLength = (page: Page) => page.evaluate(() => history.length);

/** What a person copies from the terminal: the whole link, or its code alone. */
const PASTES = [
  { name: "the printed link", shape: (link: string) => link },
  {
    name: "the bare code",
    shape: (link: string) => new URL(link).hash.replace("#code=", ""),
  },
];

const signOutButton = (page: Page) =>
  page.getByRole("button", { name: "Sign out" });

/** The session value the page keeps, or none once it forgot it. */
const storedSession = (page: Page) =>
  page.evaluate(
    (key) => sessionStorage.getItem(key),
    PANEL_SESSION_STORAGE_KEY,
  );

/** The two halves of a session: the cookie the Node set and the value the page keeps. */
type Halves = { readonly cookie: string; readonly session: string };

const halvesOf = async (
  context: BrowserContext,
  page: Page,
): Promise<Halves> => {
  const cookies = await context.cookies(`${originOf()}${NODE_API_PANEL_PATH}`);
  const session = await storedSession(page);
  const cookie = cookies.find(({ name }) => name === "maia-panel")?.value;
  if (cookie === undefined || session === null)
    throw new Error("The page holds no session.");
  return { cookie, session };
};

/**
 * What the Node answers a `node.status` request sent with both halves of a
 * session, from outside the page but with the page's origin: 200 while the
 * Node holds the session, 401 once it ended it.
 */
const statusWith = async (
  request: APIRequestContext,
  halves: Halves,
  messageId: string,
) => {
  const response = await request.post(
    `${originOf()}${NODE_API_PANEL_OPERATION_PATH}`,
    {
      data: {
        kind: "request",
        messageId,
        payload: { method: "node.status", parameters: {} },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      },
      headers: {
        cookie: `maia-panel=${halves.cookie}`,
        [NODE_API_PANEL_SESSION_HEADER]: halves.session,
        origin: originOf(),
      },
    },
  );
  return response.status();
};

const isSignOut = (method: string, url: string) =>
  method === "DELETE" && url === `${originOf()}${NODE_API_PANEL_SESSION_PATH}`;

test.describe("the panel served by the Node itself", () => {
  test.beforeAll(async () => {
    run.served = await startServedNode();
  });

  test.afterAll(async () => {
    await run.served?.stop();
  });

  test.beforeEach(({ page }) => {
    run.watched = watch(page);
  });

  test.afterEach(() => {
    expect(
      run.watched.requests.filter(
        (url) => !url.startsWith(`${originOf()}${NODE_API_PANEL_PATH}`),
      ),
      "requests off the Node's panel path",
    ).toEqual([]);
  });

  test("signs in with the code maia panel open prints and drops it from the address", async ({
    page,
  }) => {
    await signIn(page);
    expect(new URL(page.url()).hash).toBe("");
    await expect(page).toHaveURL(`${originOf()}${NODE_API_PANEL_PATH}`);
    await expect(page.getByText(SEEDED.agent)).toBeVisible();
    expect(run.watched.errors, "console errors").toEqual([]);
  });

  SCREENS.forEach(({ name, shows }) => {
    test(`reads ${name} from the Node after a sign-in`, async ({
      page,
    }, testInfo) => {
      await signIn(page);
      await goTo(page, name);
      await expect(page.getByText(shows)).toBeVisible();
      await expectNoViolations(page);
      await page.screenshot({
        fullPage: true,
        path: join(SHOTS, `${name.toLowerCase()}-${testInfo.project.name}.png`),
      });
      expect(run.watched.errors, "console errors").toEqual([]);
    });
  });

  test("stays signed in across a reload with the stored session and the cookie", async ({
    context,
    page,
  }) => {
    await signIn(page);
    await goTo(page, "Routines");
    await page.reload();
    await expect(heading(page, "Routines")).toBeVisible();
    await expect(page.getByText(SEEDED.routine)).toBeVisible();
    const cookies = await context.cookies(
      `${originOf()}${NODE_API_PANEL_PATH}`,
    );
    expect(
      cookies.map(({ httpOnly, name, path, sameSite }) => ({
        httpOnly,
        name,
        path,
        sameSite,
      })),
    ).toEqual([
      {
        httpOnly: true,
        name: "maia-panel",
        path: NODE_API_PANEL_PATH,
        sameSite: "Strict",
      },
    ]);
    expect(
      await page.evaluate(
        (key) => sessionStorage.getItem(key)?.length,
        PANEL_SESSION_STORAGE_KEY,
      ),
    ).toBe(43);
    expect(run.watched.errors, "console errors").toEqual([]);
  });

  test("refuses a second use of the same code and asks to sign in again", async ({
    browser,
    page,
  }, testInfo) => {
    const address = await signIn(page);
    const { hasTouch, isMobile, viewport } = testInfo.project.use;
    const elsewhere = await browser.newContext({
      ...(hasTouch === undefined ? {} : { hasTouch }),
      ...(isMobile === undefined ? {} : { isMobile }),
      ...(viewport === undefined ? {} : { viewport }),
    });
    const other = await elsewhere.newPage();
    const watched = watch(other);
    await other.goto(address);
    await expect(signInAgain(other)).toBeVisible();
    await expect(
      other.getByText("The Node did not accept this sign-in link."),
    ).toBeVisible();
    await expect(other.getByText("maia panel open")).toBeVisible();
    expect(new URL(other.url()).hash).toBe("");
    await expectNoViolations(other);
    await other.screenshot({
      fullPage: true,
      path: join(SHOTS, `refused-${testInfo.project.name}.png`),
    });
    expect(watched.errors.filter((text) => !text.startsWith(REFUSED))).toEqual(
      [],
    );
    expect(watched.errors.length).toBe(1);
    expect(
      watched.requests.filter((url) => !url.startsWith(originOf())),
    ).toEqual([]);
    await elsewhere.close();
    expect(run.watched.errors, "console errors").toEqual([]);
  });

  test("signs out from the header, and the Node ends the session", async ({
    context,
    page,
    request,
  }, testInfo) => {
    await signIn(page);
    // Let the first read settle, so no request is in flight at the sign-out.
    await expect(page.getByText(SEEDED.agent)).toBeVisible();
    const halves = await halvesOf(context, page);
    expect(
      await statusWith(request, halves, "request_before_sign_out"),
      "before the sign-out",
    ).toBe(200);
    const deleted = page.waitForResponse((response) =>
      isSignOut(response.request().method(), response.url()),
    );
    await signOutButton(page).click();
    const response = await deleted;
    expect(response.status()).toBe(200);
    await expect(signInAgain(page)).toBeVisible();
    await expect(
      page.getByText("This page has no session with the Node"),
    ).toBeVisible();
    expect(await storedSession(page)).toBeNull();
    expect(
      await statusWith(request, halves, "request_after_sign_out"),
      "after the sign-out",
    ).toBe(401);
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, `signed-out-${testInfo.project.name}.png`),
    });
    await page.reload();
    await expect(signInAgain(page)).toBeVisible();
    expect(
      run.watched.errors.filter((text) => !text.startsWith(REFUSED)),
      "console errors besides the Node's refusals",
    ).toEqual([]);
  });

  test("disables Sign out while the Node answers and sends one request", async ({
    page,
  }) => {
    await signIn(page);
    await expect(page.getByText(SEEDED.agent)).toBeVisible();
    // Holds the sign-out request, then sends it to the Node unchanged.
    const hold = Promise.withResolvers<string>();
    const sent: string[] = [];
    await page.route(
      (url) => url.href === `${originOf()}${NODE_API_PANEL_SESSION_PATH}`,
      async (route) => {
        sent.push(route.request().method());
        await hold.promise;
        await route.continue();
      },
    );
    await signOutButton(page).click();
    await expect(signOutButton(page)).toBeDisabled();
    await signOutButton(page).click({ force: true });
    // The page shows its screens until the Node has answered, but holds no
    // session value already: a reload now could not act.
    await expect(heading(page, "Agents")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
    hold.resolve("answer");
    await expect(signInAgain(page)).toBeVisible();
    expect(sent).toEqual(["DELETE"]);
  });

  test("asks to sign in when opened without a code, with a field for the printed link", async ({
    page,
  }, testInfo) => {
    await page.goto(panelAddress());
    await expect(signInAgain(page)).toBeVisible();
    await expect(pasteField(page)).toBeVisible();
    await expect(pasteField(page)).toBeEmpty();
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, `sign-in-${testInfo.project.name}.png`),
    });
    expect(run.watched.errors, "console errors").toEqual([]);
  });

  PASTES.forEach(({ name, shape }) => {
    test(`signs in with ${name} pasted into the field, and keeps it out of the address`, async ({
      page,
    }) => {
      const pasted = shape(await servedOf().pairingPage());
      await page.goto(panelAddress());
      const entries = await historyLength(page);
      await pasteField(page).fill(pasted);
      await signInButton(page).click();
      await expect(heading(page, "Agents")).toBeVisible();
      await expect(page.getByText(SEEDED.agent)).toBeVisible();
      await expect(page).toHaveURL(panelAddress());
      expect(await historyLength(page), "history entries").toBe(entries);
      expect(
        await page.evaluate(
          (key) => sessionStorage.getItem(key)?.length,
          PANEL_SESSION_STORAGE_KEY,
        ),
      ).toBe(43);
      expect(run.watched.errors, "console errors").toEqual([]);
    });
  });

  test("keeps the form and says why when the pasted code is refused, then takes a good one", async ({
    page,
  }, testInfo) => {
    await page.goto(panelAddress());
    await pasteField(page).fill(Buffer.alloc(32, 1).toString("base64url"));
    await signInButton(page).click();
    await expect(page.getByRole("alert")).toContainText(
      "The Node did not accept this sign-in link.",
    );
    await expect(pasteField(page)).toBeVisible();
    await expect(pasteField(page)).toBeEmpty();
    await expect(pasteField(page)).toHaveAttribute("aria-invalid", "true");
    await expect(page).toHaveURL(panelAddress());
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, `sign-in-refused-${testInfo.project.name}.png`),
    });
    await pasteField(page).fill(await servedOf().pairingPage());
    await signInButton(page).click();
    await expect(heading(page, "Agents")).toBeVisible();
    expect(
      run.watched.errors.filter((text) => !text.startsWith(REFUSED)),
      "console errors besides the Node's refusals",
    ).toEqual([]);
    expect(run.watched.errors.length, "the Node's refusals").toBe(1);
  });

  test("shows a Session rename the Node commits, without a reload, well inside the old poll", async ({
    page,
  }, testInfo) => {
    const { client } = servedOf().node;
    const stamp = `${testInfo.project.name}_${String(Date.now())}`;
    const ids = (name: string) => ({ messageId: `request_${name}_${stamp}` });
    const { items: projects } = await client.listProjects(
      { limit: 100 },
      ids("projects"),
    );
    const project = projects.find(({ name }) => name === SEEDED.project);
    if (project === undefined)
      throw new Error("The seeded Project is missing.");
    const { items: workspaces } = await client.listWorkspaces(
      { limit: 100, projectId: project.id },
      ids("workspaces"),
    );
    const workspace = workspaces[0];
    if (workspace === undefined)
      throw new Error("The seeded Workspace is missing.");
    const created = await client.createSession(
      {
        commandId: `command_live_${stamp}`,
        expectedRevision: "0",
        title: `Live ${stamp} 0`,
        workspaceId: workspace.id,
      },
      ids("create"),
    );
    await signIn(page);
    await goTo(page, "Sessions");
    const rows = page.getByRole("list", { name: "Sessions" });
    await expect(rows).toContainText(`Live ${stamp} 0`);

    const { latencies } = await RENAME_WAITS_MS.reduce(
      async (previous, wait, index) => {
        const { latencies: before, revision } = await previous;
        const trial = index + 1;
        await page.waitForTimeout(wait);
        const title = `Live ${stamp} ${String(trial)}`;
        const renamed = await client.call(
          "session.rename",
          {
            commandId: `command_live_${stamp}_${String(trial)}`,
            expectedRevision: revision,
            sessionId: created.session.id,
            title,
          },
          ids(`rename_${String(trial)}`),
        );
        const committed = Date.now();
        await expect(rows).toContainText(title, {
          timeout: RENAME_SHOWS_WITHIN_MS,
        });
        return {
          latencies: [...before, Date.now() - committed],
          revision: renamed.session.revision,
        };
      },
      Promise.resolve({
        latencies: [] as readonly number[],
        revision: created.session.revision,
      }),
    );
    await mkdir(SHOTS, { recursive: true });
    await writeFile(
      join(SHOTS, `live-rename-${testInfo.project.name}.json`),
      `${JSON.stringify({ latencies }, undefined, 2)}\n`,
    );
    expect(Math.max(...latencies)).toBeLessThan(OLD_POLL_MS);
    expect(run.watched.errors, "console errors").toEqual([]);
  });
});
