import type { ScreenEntry } from "../../screens/index.js";

import { InboxScreen } from "./list.js";

/** The Inbox: the requests that wait on a person, and the answer to each. */
export const screens: readonly ScreenEntry[] = [
  { id: "inbox", label: "Inbox", screen: InboxScreen },
];
