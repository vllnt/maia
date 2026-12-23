import { expect, type Page, type Route, test } from "@playwright/test";

import { freshCode } from "../../stack/stack.ts";
import {
  beyondSignedOutReads,
  stackOf,
  watchErrors,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * A one-use code of `maia panel open` opened at the web app's root,
 * `<origin>/#code=<code>` (the link the command prints opens the Node's
 * own `/panel/` page instead). The code is a credential, so nothing here
 * prints it: the page moves by script (no address in a step's title),
 * every check reads a yes or no, and this file keeps no trace.
 */
test.use({ trace: "off" });

const OPERATIONS = "**/panel/api/operations";

/** Whether an address is a Workspace of the shell with nothing after its path: the sign-in code left it. */
const isCleanWorkspace = (address: string) => {
  const url = new URL(address);
  return (
    /^\/preview\/w\/[^/]+$/u.test(url.pathname) &&
    url.hash === "" &&
    url.search === ""
  );
};

/**
 * Records, in order, whether each address the main frame shows holds a
 * code: when a page loads, after every History API call (the router's
 * own writes included) and at every fragment change. The page sends the
 * yes or no alone, never the address.
 */
const recordAddresses = async (page: Page) => {
  const holds: boolean[] = [];
  await page.exposeFunction("noteAddressHoldsCode", (held: boolean) => {
    holds.push(held);
  });
  await page.addInitScript(() => {
    const { history, location } = globalThis;
    const note = () => {
      const tell: unknown = Reflect.get(globalThis, "noteAddressHoldsCode");
      if (typeof tell === "function" && location.protocol.startsWith("http"))
        Reflect.apply(tell, undefined, [location.hash.includes("code=")]);
    };
    const pushState = history.pushState.bind(history);
    const replaceState = history.replaceState.bind(history);
    history.pushState = (...call) => {
      pushState(...call);
      note();
    };
    history.replaceState = (...call) => {
      replaceState(...call);
      note();
    };
    globalThis.addEventListener("hashchange", note);
    note();
  });
  return holds;
};

/** Holds every Node operation until the returned release, so the window between sign-in and the first answer shows. */
const holdReads = async (page: Page) => {
  const held: Route[] = [];
  const state = { open: false };
  await page.route(OPERATIONS, async (route) => {
    if (state.open) await route.continue();
    else held.push(route);
  });
  return async () => {
    state.open = true;
    await Promise.all(held.map(async (route) => route.continue()));
  };
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("the Node's printed link", { tag: "@flow:sign-in-paste" }, () => {
  test("signs the window in at /preview, and the code never comes back into the address", async ({
    page,
  }) => {
    const errors = watchErrors(page);
    const holds = await recordAddresses(page);
    const release = await holdReads(page);
    const view = await stackOf();
    const link = `${view.front.origin}/#code=${await freshCode(view)}`;
    await page.evaluate((address) => {
      setTimeout(() => {
        globalThis.location.href = address;
      }, 0);
    }, link);
    await expect
      .poll(() => holds.includes(false), {
        message: "the page removes the code from the address",
      })
      .toBe(true);
    await whenHydrated(page);
    await expect(page.getByRole("banner")).toBeVisible();
    expect(
      await page.evaluate(() => location.hash.includes("code=")),
      "the code stays out of the address while the Node's first read waits",
    ).toBe(false);
    await release();
    await expect
      .poll(() => isCleanWorkspace(page.url()), {
        message: "lands on a Workspace, the code gone from the address",
      })
      .toBe(true);
    await expect(page.getByTestId("sign-in-prompt")).toHaveCount(0);
    const removed = holds.indexOf(false);
    expect(
      holds.slice(removed).includes(true),
      "no address after the code's removal holds a code",
    ).toBe(false);
    // The reads before the link signs the window in answer 401, which the browser logs.
    expect(beyondSignedOutReads(errors), "console errors").toEqual([]);
  });
});
