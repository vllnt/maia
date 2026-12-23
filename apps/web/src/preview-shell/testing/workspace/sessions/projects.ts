import type { PreviewData, SessionRow } from "../../..";

import { machineIn } from "./machines";
import {
  asking,
  READY,
  row,
  STARTED_BY,
  startedBy,
  SYNC_OFFER,
  SYNC_QUESTION,
} from "./rows";

const PANTRY: readonly SessionRow[] = [
  {
    age: "19m",
    executor: "beta",
    id: "pantry-barcode",
    result: "",
    status: "idle",
    statusLine: READY,
    title: "Add a barcode fallback when the lookup misses",
    when: "19m ago",
  },
  asking(
    {
      age: "56m",
      executor: "alpha",
      id: "pantry-sync",
      result: "",
      status: "needs-you",
      statusLine: "Asked you a question",
      title: "Fix the sync retry on slow networks",
      when: "56m ago",
    },
    SYNC_QUESTION,
    SYNC_OFFER,
  ),
  {
    age: "1h",
    agent: STARTED_BY.storeText,
    executor: "alpha",
    id: "pantry-store-text",
    result: "",
    status: "running",
    statusLine: "Paused for usage limits",
    title: "Write the store text for the tablet release",
    when: "1h ago",
  },
  {
    age: "3h",
    agent: STARTED_BY.triage,
    executor: "gamma",
    id: "pantry-units-reply",
    result: "",
    status: "unread",
    statusLine: READY,
    title: "Draft a reply about switching units",
    when: "3h ago",
  },
  {
    age: "12h",
    agent: STARTED_BY.release,
    executor: "alpha",
    id: "pantry-build",
    result:
      "Pull request #212 open: version 1.8 (80) with the changelog for 9 merged changes (saved lists, meal notes, faster search).",
    status: "done",
    statusLine: "",
    title: "Prepare the 1.8 build",
    when: "12h ago",
  },
  {
    age: "3d",
    executor: "alpha",
    id: "pantry-cache-review",
    result:
      "Approved with one note. The fix writes the corrected totals before the next read, which keeps the list stable offline.",
    status: "done",
    statusLine: "",
    title: "Review the offline cache fix",
    when: "11/22/2026",
  },
  {
    age: "4d",
    executor: "alpha",
    id: "pantry-camera-tap",
    result:
      "Fixed: the capture button now uses its whole circle as the tap area on small screens.",
    status: "done",
    statusLine: "",
    title: "Fix the camera button tap area on small phones",
    when: "11/21/2026",
  },
];

/** Sessions in no Project: scratch work started from the Workspace. */
export const LABS_LOOSE: readonly SessionRow[] = [
  asking(
    row([
      "labs-vendor-quotes",
      "Compare the two hosting quotes",
      "needs-you",
      "12m",
    ]),
    "Keep the yearly plan, or switch to monthly billing?",
  ),
  row([
    "labs-offsite",
    "Plan the January team offsite",
    "running",
    "30m",
    "beta",
  ]),
  row(["labs-hiring-post", "Draft the job post for a designer", "done", "1d"]),
];

/** The four Projects of the Maia Labs sample Workspace. */
export const LABS_PROJECTS: PreviewData["projects"] = [
  {
    avatar: { initial: "P", tone: 1 },
    id: "pantry",
    machine: machineIn("studio-mac"),
    name: "Pantry",
    sessions: PANTRY,
    suggestions: [
      "Answer the sync question",
      "Resume the store text",
      "What shipped in 1.8?",
      "Start a Session for a bug",
    ],
    unread: 0,
  },
  {
    avatar: { initial: "H", tone: 2 },
    id: "harbor",
    machine: machineIn("build-linux-1"),
    managerUnread: true,
    name: "Harbor",
    sessions: [
      startedBy(
        row([
          "harbor-sandbox",
          "Verify the payments sandbox config",
          "unread",
          "20m",
        ]),
        STARTED_BY.release,
      ),
      asking(
        row(["harbor-deps", "Bump the purchases library", "needs-you", "40m"]),
        "The new major version drops the old receipt check. Should I move to the server-side check now, or pin the current version and open a follow-up?",
        {
          options: [
            {
              hint: "Needs a change on the server before the release.",
              id: "server-check",
              label: "Move to the server-side check now",
            },
            {
              hint: "Keeps the old check until the follow-up lands.",
              id: "pin-version",
              label: "Pin the current version and open a follow-up",
            },
          ],
          recommended: "pin-version",
        },
      ),
      row([
        "harbor-token",
        "Fix the invalid token on feedback",
        "failed",
        "1h",
      ]),
      row([
        "harbor-logging",
        "Stop logging the analytics events",
        "idle",
        "4h",
      ]),
      startedBy(
        row(["harbor-budget", "Review the budget view", "done", "1d", "beta"]),
        STARTED_BY.budget,
      ),
      row(["harbor-export", "Export reports as spreadsheets", "done", "2d"]),
    ],
    suggestions: [
      "Decide on the purchases library",
      "Why did the token fail?",
      "Review the budget view",
    ],
    unread: 0,
  },
  {
    avatar: { initial: "L", tone: 3 },
    id: "ledger",
    machine: machineIn("cloud-sandbox"),
    name: "Ledger",
    sessions: [],
    unread: 1,
  },
  {
    avatar: { initial: "S", tone: 4 },
    id: "sample-app",
    machine: machineIn("studio-mac"),
    name: "Sample app",
    sessions: [
      row([
        "sample-app-focus",
        "Add a focus timer to the day view",
        "unread",
        "10m",
      ]),
      asking(
        row([
          "sample-app-config",
          "Audit the subscription config",
          "needs-you",
          "30m",
        ]),
        "Two plans share one trial setting. Which one should keep the 14-day trial?",
        {
          options: [
            { id: "monthly", label: "The monthly plan" },
            { id: "yearly", label: "The yearly plan" },
          ],
          recommended: "yearly",
        },
      ),
      row([
        "sample-app-time-line",
        "Fix the current time line after midnight",
        "running",
        "1h",
        "gamma",
      ]),
      startedBy(
        row([
          "sample-app-changelog",
          "Draft the feedback changelog",
          "unread",
          "2h",
        ]),
        STARTED_BY.triage,
      ),
      row([
        "sample-app-webhook",
        "Investigate the notes webhook",
        "idle",
        "21h",
      ]),
      row([
        "sample-app-onboarding",
        "Shorten the onboarding steps",
        "done",
        "2d",
        "beta",
      ]),
    ],
    suggestions: [
      "Pick the plan for the 14-day trial",
      "Check the time line fix",
      "Plan the focus timer",
    ],
    unread: 0,
  },
];
