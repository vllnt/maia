import { EXECUTOR_IDS } from "@maiaos/protocol/executor";

import type { ConversationMessage, PreviewData } from "../../..";

import { recordOf } from "./record-of";

const said = (id: string, text: string): ConversationMessage => ({
  id,
  kind: "assistant",
  text,
});

const asked = (id: string, text: string): ConversationMessage => ({
  id,
  kind: "person",
  text,
});

/** The messages of the Sessions in no Project, by Session id. */
const LOOSE_TALK: readonly (readonly [
  string,
  readonly ConversationMessage[],
])[] = [
  [
    "labs-vendor-quotes",
    [
      asked("lq1", "compare the two hosting quotes in my inbox"),
      said(
        "lq2",
        "The first quote is 18% cheaper on the yearly plan; the second bills monthly with no commitment. Keep the yearly plan, or switch to monthly billing?",
      ),
    ],
  ],
  [
    "labs-offsite",
    [
      asked("lo1", "find three venues near the coast for 12 people"),
      said("lo2", "Looking at venues with rooms for 12 and a meeting space."),
    ],
  ],
  [
    "p-taxes",
    [
      asked("pt1", "list what I still need for the tax return"),
      said(
        "pt2",
        "You still need the bank interest statement and the receipt for the new laptop.",
      ),
    ],
  ],
];

/** The manager conversation of each Project and the messages of each Session, by id. */
export const CONVERSATIONS: PreviewData["conversations"] = recordOf([
  ...LOOSE_TALK,
  [
    "pantry",
    [
      {
        id: "m1",
        kind: "person",
        text: "someone asked if they can switch between grams and ounces. check the setting and draft a reply in my voice, dont send",
      },
      {
        agentId: "manager-pantry",
        id: "m2",
        kind: "assistant",
        text: "I'll start a Session to check the setting and draft a reply. Nothing gets sent.",
      },
      {
        id: "m3",
        kind: "child-session",
        session: {
          executor: "gamma",
          executorId: EXECUTOR_IDS.maiaAgent,
          id: "pantry-units-reply",
          title: "Draft a reply about switching units",
        },
      },
      {
        authorId: "person-sam",
        id: "m3a",
        kind: "person",
        text: "Can you ask @Lea Martin for the tablet screenshots? #Write the store text for the tablet release needs them.",
      },
      {
        id: "m4",
        kind: "person",
        text: "write the store text for the tablet release in all our languages",
      },
      {
        agentId: "manager-pantry",
        id: "m5",
        kind: "assistant",
        text: "I'll start a Session for the store text in every language.",
      },
      {
        id: "m6",
        kind: "child-session",
        session: {
          executor: "alpha",
          executorId: EXECUTOR_IDS.claudeCode,
          id: "pantry-store-text",
          title: "Write the store text for the tablet release",
        },
      },
      {
        authorId: "person-noor",
        id: "m6a",
        kind: "person",
        text: "The budget check moved to ~Payroll: see #Run the November payroll check.",
      },
      {
        id: "m7",
        kind: "person",
        text: "a user says their list stops syncing on the train. look into it",
      },
      {
        agentId: "manager-pantry",
        id: "m8",
        kind: "assistant",
        text: "I'll start a Session to trace how the sync retries on a slow network.",
      },
      {
        id: "m9",
        kind: "child-session",
        session: {
          executor: "alpha",
          executorId: EXECUTOR_IDS.claudeCode,
          id: "pantry-sync",
          title: "Fix the sync retry on slow networks",
        },
      },
      {
        id: "m10",
        kind: "person",
        text: "someone wrote that barcodes for store brands never work. add a fallback when the lookup misses",
      },
      {
        agentId: "manager-pantry",
        id: "m11",
        kind: "assistant",
        text: "I'll start a Session for the lookup change and the barcode test suite.",
      },
      {
        id: "m12",
        kind: "child-session",
        session: {
          executor: "beta",
          executorId: EXECUTOR_IDS.codex,
          id: "pantry-barcode",
          title: "Add a barcode fallback when the lookup misses",
        },
      },
    ],
  ],
  [
    "agent-release-home",
    [
      asked("ar1", "Is tonight's build on track?"),
      said(
        "ar2",
        "Yes. The last 5 nightly builds passed, and the 1.8 pull request is the only open change. I will run the check again at 02:00.",
      ),
    ],
  ],
  [
    "agent-store-text-home",
    [
      asked("as1", "Keep the tablet text under 4000 characters."),
      said(
        "as2",
        "Done. The English text is 3,820 characters. I will check each translation against the limit.",
      ),
    ],
  ],
  [
    "agent-triage-home",
    [
      asked("at1", "What did people write about this week?"),
      said(
        "at2",
        "34 new messages. The two largest groups are syncing on slow networks (11) and barcodes for store brands (7). Both already have a Session, so I started none.",
      ),
    ],
  ],
  [
    "harbor",
    [
      asked("h1", "the feedback form says invalid token again. can you fix it"),
      said(
        "h2",
        "I'll start a Session to trace the token on the feedback form.",
      ),
      {
        id: "h3",
        kind: "child-session",
        session: {
          executor: "alpha",
          executorId: EXECUTOR_IDS.claudeCode,
          id: "harbor-token",
          title: "Fix the invalid token on feedback",
        },
      },
    ],
  ],
  [
    "harbor-token",
    [
      asked("ht1", "Fix the invalid token on feedback."),
      said(
        "ht2",
        "The feedback form sends an expired token after the app returns from the background. I am refreshing the token before each send.",
      ),
    ],
  ],
  [
    "pantry-barcode",
    [
      asked(
        "pb1",
        "Someone wrote that barcodes for store brands never work. Add a fallback when the lookup misses.",
      ),
      said(
        "pb2",
        "When the lookup finds nothing, the app now asks for the product name and saves the barcode with it, so the next scan works. The barcode test suite passes: 48 tests.",
      ),
    ],
  ],
  [
    "pantry-build",
    [
      asked("pu1", "Prepare the 1.8 build."),
      said(
        "pu2",
        "Pull request #212 is open: version 1.8 (80) with the changelog for 9 merged changes (saved lists, meal notes, faster search).",
      ),
    ],
  ],
  [
    "pantry-store-text",
    [
      asked(
        "ps1",
        "Write the store text for the tablet release in all our languages.",
      ),
      said(
        "ps2",
        "I wrote the English text and 6 of 9 translations: French, German, Spanish, Italian, Portuguese and Dutch.",
      ),
      said(
        "ps3",
        "The last three languages are next. I stopped here because the usage limit was reached.",
      ),
    ],
  ],
  [
    "pantry-sync",
    [
      asked(
        "py1",
        "A user says their list stops syncing on the train. Look into it.",
      ),
      said(
        "py2",
        "The retry gives up after 3 attempts, 2 seconds apart. On a slow network a request often needs longer, so the list does not sync again until the app restarts.",
      ),
      said(
        "py3",
        "I can fix it with a wait that grows between attempts. I need one limit from you before I change it.",
      ),
    ],
  ],
  [
    "pantry-units-reply",
    [
      asked(
        "pr1",
        "Check whether people can switch between grams and ounces, then draft a reply in my voice. Do not send it.",
      ),
      said(
        "pr2",
        "The setting is in Preferences, under Units. People can switch between grams and ounces at any time, and saved lists convert the next time they open.",
      ),
      said(
        "pr3",
        'Draft reply: "Yes, you can. Open Preferences, choose Units and pick ounces. Your saved lists convert the next time you open them." I did not send it.',
      ),
    ],
  ],
  [
    "sample-app",
    [
      asked("t1", "the current time line jumps back after midnight"),
      said("t2", "I'll start a Session for the time line."),
      {
        id: "t3",
        kind: "child-session",
        session: {
          executor: "gamma",
          executorId: EXECUTOR_IDS.maiaAgent,
          id: "sample-app-time-line",
          title: "Fix the current time line after midnight",
        },
      },
    ],
  ],
  [
    "sample-app-time-line",
    [
      asked("tt1", "Fix the current time line after midnight."),
      said(
        "tt2",
        "The line reads the date once at launch, so it stays on yesterday after midnight. I am moving the read to each minute tick.",
      ),
    ],
  ],
]);
