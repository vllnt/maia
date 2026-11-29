import { describe, expect, it } from "vitest";

import { nextShown } from "./goal-backdrop";

const LIST = "/preview/w/w1/goals?project=p1";
const GOAL = "/preview/w/w1/goals/g1";

describe("a goal's drawer over the page that opened it", () => {
  it("opens over a page of the goal's Workspace, with that page's query", () => {
    expect(nextShown({ address: LIST }, GOAL)).toEqual({
      address: GOAL,
      backdrop: LIST,
    });
    expect(nextShown({ address: "/preview/w/w1/inbox" }, GOAL)).toEqual({
      address: GOAL,
      backdrop: "/preview/w/w1/inbox",
    });
  });

  it("keeps the same page under the drawer when another goal opens in it", () => {
    const open = nextShown({ address: LIST }, GOAL);
    expect(nextShown(open, "/preview/w/w1/goals/g2")).toEqual({
      address: "/preview/w/w1/goals/g2",
      backdrop: LIST,
    });
  });

  it("shows the goal's full page when it loads first, or comes from elsewhere", () => {
    expect(nextShown({ address: GOAL }, GOAL)).toEqual({ address: GOAL });
    expect(nextShown({ address: "/preview" }, GOAL)).toEqual({
      address: GOAL,
    });
    expect(nextShown({ address: "/preview/settings" }, GOAL)).toEqual({
      address: GOAL,
    });
    expect(nextShown({ address: "/preview/w/w2/goals" }, GOAL)).toEqual({
      address: GOAL,
    });
    expect(nextShown({ address: "/preview/w/w1/goals/g2" }, GOAL)).toEqual({
      address: GOAL,
    });
  });

  it("closes once the address leaves the goal (Back returns to the page)", () => {
    const open = nextShown({ address: LIST }, GOAL);
    expect(nextShown(open, LIST)).toEqual({ address: LIST });
  });
});
