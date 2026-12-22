import type { TopBarData } from "../../topbar";

/*
 * Mock data for the top bar: a person, a Node and three executor meters.
 * The Inbox fills the notifications (`notificationsOf`). The names are
 * fiction.
 */

export const TOPBAR_MOCK: TopBarData = {
  node: { name: "studio-node", state: "connected" },
  notifications: [],
  usage: [
    { icon: "alpha", id: "usage-alpha", label: "Executor A", percent: 64 },
    { icon: "beta", id: "usage-beta", label: "Executor B", percent: 81 },
    { icon: "gamma", id: "usage-gamma", label: "Executor C" },
  ],
  user: { handle: "ada", name: "Ada Rivera" },
};
