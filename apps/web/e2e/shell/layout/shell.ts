import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { FIXTURES, type ProjectKey } from "../../flows/fixture.ts";
import {
  errorsBeyondRecovered,
  failedOperationLog,
} from "../../relay-tap/operations.ts";
import { idOf } from "../../seed/seed.ts";
import { askAgain } from "../../seed/seed-sessions.ts";
import { nodeClientOf } from "../../stack/node.ts";
import { collectErrors, shot } from "../../stack/page.ts";
import {
  appUrl,
  freshCode,
  sharedStack,
  signInUrl,
  type StackView,
  workspaceUrl,
} from "../../stack/stack.ts";

/**
 * The new shell (`/preview/**`) on the run's shared test Node
 * (`e2e/stack/global-setup.ts`): a spec signs the page in through the HTTPS front
 * and reads what the seed made (`e2e/seed/seed.ts`). Addresses come from
 * `stack.ts` alone.
 */
const view: { stack?: Promise<StackView> } = {};

/** The shared stack's view, read once per worker. */
export const stackOf = async (): Promise<StackView> => {
  view.stack ??= sharedStack();
  return view.stack;
};

/** What the seed made: ids by the keys of `e2e/flows/fixture.ts`. */
export const seededOf = async () => {
  const stack = await stackOf();
  return stack.seeded;
};

/**
 * Keeps the seeded question open for a test that shows it: the Node closes
 * a question unanswered after 10 minutes, so the Session asks again
 * (`askAgain`) when the run reaches the test later than that.
 */
export const openQuestion = async () => {
  const stack = await stackOf();
  const question = FIXTURES.find(({ key }) => key === "question")?.run
    ?.turns[0];
  if (question === undefined) throw new Error("The seed asks no question.");
  await askAgain(
    {
      client: await nodeClientOf(stack.node.root),
      id: idOf(stack.seeded, "question"),
      key: `question_again_${String(Date.now())}`,
    },
    question,
  );
};

/** An address of the app: `urlOf("/settings")`. */
export const urlOf = async (path = "") => appUrl(await stackOf(), path);

/** An address inside the Workspace a Project sits in: `inProject("web", "/goals")`. */
export const inProject = async (project: ProjectKey, path = "") => {
  const stack = await stackOf();
  return workspaceUrl(stack, stack.seeded.homes[project], path);
};

/** The address of a Project's own page, inside its Workspace. */
export const projectUrl = async (project: ProjectKey, path = "") => {
  const { projects } = await seededOf();
  return inProject(project, `/p/${projects[project]}${path}`);
};

/**
 * Signs the page in to the shared Node: the sign-in page redeems a fresh
 * code from the address's fragment, then offers the way back.
 */
export const signIn = async (page: Page) => {
  const stack = await stackOf();
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
};

export type Theme = "dark" | "light";

export const THEMES: readonly Theme[] = ["dark", "light"];

/** How a spec opens a page: signed in (the default) or not, in a theme. */
export type Opening = {
  readonly signedIn?: boolean;
  readonly theme?: Theme;
};

/**
 * Opens an address of the app, signed in unless asked otherwise, in the
 * theme the browser's scheme sets (the shell follows it until a person picks
 * one), and waits for React to own the frame.
 */
export const openIn = async (
  page: Page,
  url: string,
  { signedIn = true, theme = "light" }: Opening = {},
) => {
  await page.emulateMedia({ colorScheme: theme });
  if (signedIn) await signIn(page);
  await page.goto(url);
  await expect(page.locator("html")).toHaveClass(new RegExp(theme, "u"));
  await whenHydrated(page);
};

/** The Node operations the page called that failed (see `failedOperationLog`). */
export const failedOperations = (page: Page) => {
  const log = failedOperationLog();
  page.on("response", (response) => {
    if (!response.url().endsWith("/panel/api/operations")) return;
    log.note({
      body: response.request().postDataJSON(),
      status: response.status(),
    });
  });
  return log;
};

/** The guards every page keeps: no console error and no failed Node operation. */
export const watchPage = (page: Page) => {
  const { failed, recovered } = failedOperations(page);
  return { errors: collectErrors(page), failed, recovered };
};

/**
 * Checks the guards `watchPage` collected. The browser's line for a 409 the
 * page recovered by its own retry is not an error the person meets.
 */
export const expectQuiet = ({
  errors,
  failed,
  recovered,
}: ReturnType<typeof watchPage>) => {
  expect(failed, "failed Node operations").toEqual([]);
  expect(errorsBeyondRecovered(errors, recovered), "console errors").toEqual(
    [],
  );
};

/**
 * Waits until React has hydrated the frame. Rows such as a Project's are
 * buttons that route through React, so a press before hydration does
 * nothing; React marks each element it owns with a `__reactFiber` key.
 */
export const whenHydrated = async (page: Page) => {
  await page.waitForFunction(() => {
    const header = document.querySelector("header");
    return (
      header !== null &&
      Object.keys(header).some((key) => key.startsWith("__reactFiber"))
    );
  });
};

/** Console errors and page errors; the shell starts in an empty browser, so nothing leaks between tests. */
export const watchErrors = (page: Page) => collectErrors(page);

/** The browser's line for a Node read a signed-out window makes: the Node answers 401. */
const SIGNED_OUT_READ =
  /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\) \(https:\/\/127\.0\.0\.1:\d+\/panel\/api\/operations\)$/u;

/** The console errors other than a signed-out window's refused reads. */
export const beyondSignedOutReads = (errors: readonly string[]) =>
  errors.filter((error) => !SIGNED_OUT_READ.test(error));

/** How long `settleAnimations` waits at most, in milliseconds. */
const SETTLE_LIMIT = 5000;

/**
 * Waits for the page's running animations that end to finish, so a check
 * sees a drawer, menu or dialog where it comes to rest, not while it
 * slides or fades in. An endless loop (a running Session's motion), a paused
 * animation and a timeline-driven one never finish, so the wait skips
 * them, and it gives up after `SETTLE_LIMIT` so a stuck one cannot hang.
 */
export const settleAnimations = async (page: Page) => {
  await page.evaluate(async (limit) => {
    const ending = document.getAnimations().filter((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return (
        animation.playState === "running" &&
        animation.playbackRate !== 0 &&
        typeof end === "number" &&
        Number.isFinite(end)
      );
    });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, limit);
      void Promise.allSettled(
        ending.map(async ({ finished }) => finished),
      ).then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }, SETTLE_LIMIT);
};

/**
 * Zero serious or critical axe violations on the page once it settled, or
 * within the part of it that `within` selects. A layer that opened a
 * moment ago still fades in, and axe would measure its text blended with
 * what lies behind, so the scan waits for its animations first.
 */
export const expectNoSeriousViolations = async (
  page: Page,
  within?: string,
) => {
  await settleAnimations(page);
  const builder = new AxeBuilder({ page });
  const { violations } = await (
    within === undefined ? builder : builder.include(within)
  ).analyze();
  expect(
    violations
      .filter(({ impact }) => impact === "serious" || impact === "critical")
      .map(
        ({ id, impact, nodes }) =>
          `${String(impact)} ${id}: ${nodes
            .slice(0, 5)
            .map(({ target }) => String(target))
            .join(" | ")}`,
      ),
  ).toEqual([]);
};

/**
 * The text of every visible element `selector` finds meets axe's contrast
 * rule: axe measured it (none left incomplete, which a tint it cannot blend
 * gives) and found none too faint.
 */
export const expectReadable = async (page: Page, selector: string) => {
  await settleAnimations(page);
  const { incomplete, passes, violations } = await new AxeBuilder({ page })
    .include(selector)
    .withRules(["color-contrast"])
    .analyze();
  const nodes = (results: typeof passes) =>
    results.flatMap(({ nodes: found }) =>
      found.map(({ target }) => String(target)),
    );
  expect(nodes(violations), "too faint").toEqual([]);
  expect(nodes(incomplete), "not measured").toEqual([]);
  expect(nodes(passes).length, "measured").toBeGreaterThan(0);
};

/**
 * Counts each time the top bar (`banner`) or the centre (`main`) leaves the
 * page: a frame that mounts again on its own (a
 * provider that swapped its tree, a layout that changed shape) drops them. Call before `goto`; read with
 * `topBarRemovals`.
 */
export const watchTopBar = async (page: Page) => {
  await page.addInitScript(() => {
    // The frame's own header (a pane's header sits in its section or the
    // centre) and the centre itself, which holds the page.
    const TOP_BAR = "header:not(section header):not(main header), main";
    const state = globalThis as unknown as { topBarRemovals: number };
    state.topBarRemovals = 0;
    // From the first byte: React can hydrate, and swap a tree, before the
    // document finishes loading. Parsing adds nodes and never removes one, so a removal is React's.
    new MutationObserver((records) => {
      state.topBarRemovals += records
        .flatMap(({ removedNodes }) => [...removedNodes])
        .filter(
          (node) =>
            node instanceof Element &&
            (node.matches(TOP_BAR) || node.querySelector(TOP_BAR) !== null),
        ).length;
    }).observe(document, { childList: true, subtree: true });
  });
};

export const topBarRemovals = (page: Page) =>
  page.evaluate(
    () => (globalThis as unknown as { topBarRemovals: number }).topBarRemovals,
  );

/** The width below which both rails become drawers (`frame/layout.ts`). */
export const isMobile = (page: Page) =>
  (page.viewportSize()?.width ?? 1440) < 768;

/** The frame's tablet band, 768 to 1099 px (`frame/layout.ts`). */
export const isTablet = (page: Page) => {
  const width = page.viewportSize()?.width ?? 1440;
  return width >= 768 && width < 1100;
};

/** The page scrolls no wider than the window. */
export const expectNoHorizontalOverflow = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
};

/** Where a finger presses (`pointer: coarse`), each control is at least 44 by 44 px. */
export const expectTouchTargets = async (
  page: Page,
  targets: readonly Locator[],
) => {
  if (!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)))
    return;
  await Promise.all(
    targets.map(async (target) => {
      const box = await target.boundingBox();
      expect(box?.width, `${String(target)} width`).toBeGreaterThanOrEqual(44);
      expect(box?.height, `${String(target)} height`).toBeGreaterThanOrEqual(
        44,
      );
    }),
  );
};

export const sidebar = (page: Page) =>
  page
    .getByRole("complementary", { name: "Sidebar" })
    .or(page.getByRole("dialog", { name: "Sidebar" }));

/** Below 768 px the sidebar is a drawer: the top bar's button opens it. */
export const openRail = async (page: Page) => {
  if (!isMobile(page)) return;
  await page.getByRole("button", { name: "Show the sidebar" }).click();
  await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
};

/** A Project's row in the sidebar's tree. */
export const projectRow = (page: Page, name: string) =>
  sidebar(page).getByRole("treeitem", { level: 1 }).filter({ hasText: name });

/** The right panel: inline from 1100 px, inside the "Panel" drawer below. */
export const rightPanel = (page: Page) =>
  page.getByRole("region", { name: "Right panel" });

/**
 * Below 1100 px the right panel is a drawer: the page's button opens it. A
 * Session's page below 768 px shows its details button in that button's
 * place. Not for a page opened at an address naming a tab
 * (`?panel=`): that page opens the drawer itself a paint after it shows, and
 * a click here races it; wait for `rightPanel` instead.
 */
export const showPanel = async (page: Page) => {
  if (
    (isMobile(page) || isTablet(page)) &&
    !(await rightPanel(page).isVisible())
  )
    await page
      .getByRole("button", { name: "Show the panel" })
      .or(page.getByRole("button", { name: "Show Session details" }))
      .filter({ visible: true })
      .click();
  await expect(rightPanel(page)).toBeVisible();
};

/**
 * The chat's message field: a combobox while a `/` command or mention menu
 * is in its reach (it controls that list), a plain textbox otherwise.
 */
export const composer = (page: Page) =>
  page
    .getByRole("combobox", { name: "Message" })
    .or(page.getByRole("textbox", { name: "Message" }));

/**
 * `words` marked as this Playwright project's. The run shares one Node, so a
 * test finds the text that other projects wrote too. A word follows the
 * project's name, so no project's mark sits inside another's, as "tablet"
 * sits inside "tablet-landscape".
 */
export const ownWords = (words: string) =>
  `${words} on ${test.info().project.name} only`;

/** A screenshot named for the page, the project and the theme, under the run's shots folder. */
export const shotOf = async (page: Page, name: string, theme: Theme) => {
  await shot(page, `shell-${name}-${test.info().project.name}-${theme}`);
};
