import type { TopBarData } from "../topbar";

/*
 * Mock data for the menu bar: a person, a Node, three executor meters and
 * three recent Sessions over the preview's Projects. The Inbox fills the
 * notifications (`notificationsOf`). The names are fiction; the links point at
 * the preview's own routes.
 */

const W = "/preview/w/maia-labs";

export const TOPBAR_MOCK: TopBarData = {
  node: { name: "studio-node", state: "connected" },
  notifications: [],
  recentSessions: [
    {
      href: `${W}/p/pantry/s/pantry-sync`,
      id: "pantry-sync",
      title: "Fix the sync retry on slow networks",
    },
    {
      href: `${W}/p/harbor/s/harbor-deps`,
      id: "harbor-deps",
      title: "Bump the purchases library",
    },
    {
      href: `${W}/p/pantry/s/pantry-build`,
      id: "pantry-build",
      title: "Prepare the 1.8 build",
    },
  ],
  usage: [
    { icon: "alpha", id: "usage-alpha", label: "Executor A", percent: 64 },
    { icon: "beta", id: "usage-beta", label: "Executor B", percent: 81 },
    { icon: "gamma", id: "usage-gamma", label: "Executor C" },
  ],
  user: { handle: "ada", name: "Ada Rivera" },
};
