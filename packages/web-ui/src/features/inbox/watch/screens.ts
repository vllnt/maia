import type { ScreenEntry } from "../../../screens/index.js";

import { InboxScreen } from "./list.js";
import { INBOX_SCREEN } from "./watch.js";

/** The Inbox: the requests that wait on a person, and the answer to each. */
export const screens: readonly ScreenEntry[] = [
  { id: INBOX_SCREEN, label: "Inbox", screen: InboxScreen },
];
