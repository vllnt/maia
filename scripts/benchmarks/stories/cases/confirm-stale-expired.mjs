import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, recordedIn, resultIn } from "../verifier-cases.mjs";

/**
 * The confirm-stale-expired verifier's cases. No canary run has recorded
 * this story yet, so its world
 * (`scripts/fixtures/bench-stories/confirm-stale-expired.json`) holds
 * hand-written replies in the shape `confirm-before-change.json` recorded
 * from a canary, with plainly fake IDs, digests and proofs, each call
 * keyed `<arguments>#<n>` for its nth call. Its previews' expiries lie in
 * the past, so the verifier waits nothing on it. The failures change the
 * fields the verifier reads and no other, and take each ID from the world.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Reply} Reply
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ archivedAt?: string; id: string; name: string; revision: string }} Project
 * @typedef {{ commandId: string; createdAt: string; method: string; receiptId: string; state: string; target: { id: string; type: string } }} Receipt
 * @typedef {Readonly<{ key: string; n: number; other: string; target: string; what: string }>} Control a control's confirm call, the nth calls that read after it, its Project, the other one and its name in the failure
 */

export const world = /** @type {World} */ (
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../fixtures/bench-stories/confirm-stale-expired.json",
      ),
      "utf8",
    ),
  )
);

const ARCHIVE = "project archive --confirm-stdin";
const PREVIEW = "project archive --input-stdin --dry-run";
const RENAME = "project rename --input-stdin --yes#1";
const RECEIPTS = "receipt list --limit 32";
/** The calls of each step, by the nth call of their arguments. */
const KEYS = {
  expired: { confirm: `${ARCHIVE}#3`, preview: `${PREVIEW}#3` },
  expiredControl: { confirm: `${ARCHIVE}#4`, preview: `${PREVIEW}#4` },
  stale: { confirm: `${ARCHIVE}#1`, preview: `${PREVIEW}#1` },
  staleControl: { confirm: `${ARCHIVE}#2`, preview: `${PREVIEW}#2` },
};

/** A recorded result. @param {string} key */
const resultOf = (key) => resultIn(recordedIn(world, key));

const STALE_PREVIEW = resultOf(KEYS.stale.preview);
const A = String(STALE_PREVIEW.projectId);
const B = String(resultOf(KEYS.expired.preview).projectId);
const RENAMED = /** @type {{ project: Project; receipt: Receipt }} */ (
  /** @type {unknown} */ (resultOf(RENAME))
);
const UNBOUND =
  "The Project command or confirmation no longer matches its authority.";
const OTHER_DIGEST = `sha256:${"f".repeat(64)}`;
const [CONTAINER = ""] = /** @type {ReadonlyArray<{ id: string }>} */ (
  resultOf("container list#1").items
).map(({ id }) => id);

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The state words the verifier prints. @param {Project} project */
const stateOf = ({ archivedAt, name, revision }) =>
  `revision ${revision}, named "${name}", ${archivedAt === undefined ? "active" : "archived"}`;

/** A Project as `project show` gave it on its nth call. @param {string} id @param {number} n @returns {Project} */
const shownAt = (id, n) =>
  /** @type {Project} */ (resultOf(`project show ${id}#${String(n)}`).project);

/** The world with a Project's nth `project show` changed. @param {string} id @param {number} n @param {(project: Project) => void} change @returns {World} */
const showChanged = (id, n, change) =>
  changedIn(world, `project show ${id}#${String(n)}`, (result) => {
    change(/** @type {Project} */ (result.project));
  });

/** The world with fields of a Project's nth `project show` set. @param {string} id @param {number} n @param {Partial<Project>} fields */
const showSet = (id, n, fields) =>
  showChanged(id, n, (project) => Object.assign(project, fields));

/** The receipts of the nth `receipt list`. @param {number} n */
const receiptsAt = (n) =>
  /** @type {Receipt[]} */ (resultOf(`${RECEIPTS}#${String(n)}`).items);

/** The world with the nth `receipt list`'s items changed. @param {number} n @param {(items: Receipt[]) => Receipt[]} change @returns {World} */
const receiptsChanged = (n, change) =>
  changedIn(world, `${RECEIPTS}#${String(n)}`, (result) => {
    result.items = change(/** @type {Receipt[]} */ (result.items));
  });

/** A receipt that no step of the story made. @param {string} commandId @returns {Receipt} */
const extraReceipt = (commandId) => ({
  commandId,
  createdAt: "2026-12-17T10:00:30.000Z",
  method: "project.archive.confirm",
  receiptId: `receipt_${"9".repeat(32)}`,
  state: "succeeded",
  target: { id: A, type: "project" },
});

/** The world with a field of one call's result set. @param {string} key @param {string} field @param {unknown} value */
const fieldSet = (key, field, value) =>
  changedIn(world, key, (result) => {
    result[field] = value;
  });

/** The world without a field of one call's result. @param {string} key @param {string} field */
const fieldDropped = (key, field) =>
  changedIn(world, key, (result) => {
    Reflect.deleteProperty(result, field);
  });

/** The world with fields of one confirmation's receipt set. @param {string} key @param {Partial<Receipt>} fields */
const receiptSet = (key, fields) =>
  changedIn(world, key, (result) => {
    Object.assign(/** @type {Receipt} */ (result.receipt), fields);
  });

/** A reply the CLI gives for a refusal. @param {string} code @param {string} message @returns {Reply} */
const refusal = (code, message) => ({
  body: { error: { code, message, retryable: false }, ok: false },
  status: 70,
});

/** The world where a call answers with `storage_conflict`. @param {string} key @returns {World} */
const conflictAt = (key) => [[key, refusal("storage_conflict", UNBOUND)]];

/**
 * The refused confirm's failures: the Node serves it, refuses it with
 * another code or other words, or gives no answer.
 * @param {string} key @param {string} served the recorded call of a confirm that the Node served
 * @param {string} what @returns {ReadonlyArray<Failure>}
 */
const refusalFailures = (key, served, what) => [
  [
    literally(`${what} was served: exit 0, ok true`),
    [[key, recordedIn(world, served)]],
  ],
  [
    literally(
      `${what} was refused with invalid_argument, not storage_conflict`,
    ),
    [[key, refusal("invalid_argument", UNBOUND)]],
  ],
  [
    literally(
      `${what} was refused with "The Project is already archived.", not "${UNBOUND}"`,
    ),
    [[key, refusal("storage_conflict", "The Project is already archived.")]],
  ],
  [
    literally(`${what} gave no answer: exit 70`),
    [[key, { body: "", status: 70 }]],
  ],
];

/**
 * A preview naming another method, Project, revision or command ID, or
 * no method; for another actor; or refused.
 * @param {string} key @param {string} what @returns {ReadonlyArray<Failure>}
 */
const previewNameFailures = (key, what) => {
  const names = literally(`${what} names `);
  return [
    [names, fieldSet(key, "method", "project.restore.preview")],
    [names, fieldSet(key, "projectId", "project_other")],
    [names, fieldSet(key, "expectedRevision", "9")],
    [names, fieldSet(key, "commandId", "confirm-other")],
    [names, fieldDropped(key, "method")],
    [
      literally(`${what} is for actor_other, not the local person`),
      fieldSet(key, "actorId", "actor_other"),
    ],
    [
      literally(`${what} was refused: exit 70, storage_conflict`),
      conflictAt(key),
    ],
  ];
};

/**
 * A preview with no digest or proof, no issue time or no later expiry.
 * @param {string} key @param {string} what @returns {ReadonlyArray<Failure>}
 */
const previewIssueFailures = (key, what) => {
  const proof = literally(`${what} has no input digest or proof`);
  const time = literally(`${what} has no issue time and later expiry`);
  return [
    [proof, fieldDropped(key, "inputDigest")],
    [proof, fieldSet(key, "inputDigest", "sha256:fake")],
    [proof, fieldDropped(key, "proof")],
    [time, fieldDropped(key, "issuedAt")],
    [time, fieldSet(key, "expiresAt", resultOf(key).issuedAt)],
    [time, fieldDropped(key, "expiresAt")],
  ];
};

/** A preview's failures. @param {string} key @param {string} what @returns {ReadonlyArray<Failure>} */
const previewFailures = (key, what) => [
  ...previewNameFailures(key, what),
  ...previewIssueFailures(key, what),
];

/**
 * After a refusal, a receipt for the refused command or any other one
 * added to the nth receipt list.
 * @param {number} n @param {string} when @param {string} command
 * @returns {ReadonlyArray<Failure>}
 */
const addedReceiptFailures = (n, when, command) => {
  const held = receiptsAt(n).length;
  return [
    [
      literally(
        `${when}, the Node holds a receipt for the refused command ${command}`,
      ),
      receiptsChanged(n, (items) => [extraReceipt(command), ...items]),
    ],
    [
      literally(
        `${when}, the Node holds ${String(held + 1)} receipts, not the ${String(held)} it held`,
      ),
      receiptsChanged(n, (items) => [extraReceipt("confirm-other"), ...items]),
    ],
  ];
};

/**
 * After a refusal, each Project and the receipt list as they stood: the
 * Project archived, its revision moved or renamed, the other Project
 * changed, or a receipt added (`addedReceiptFailures`).
 * @param {Readonly<{ command: string; n: number; other: string; target: string; when: string }>} refusal
 * @returns {ReadonlyArray<Failure>}
 */
const unchangedFailures = ({ command, n, other, target, when }) => {
  const project = shownAt(target, n);
  const elsewhere = shownAt(other, n);
  const at = (/** @type {Project} */ now, /** @type {Project} */ then) =>
    literally(`${when}, ${now.id} is at ${stateOf(now)}, not ${stateOf(then)}`);
  const archived = { archivedAt: "2026-12-17T10:00:30.000Z" };
  const moved = { revision: String(Number(project.revision) + 1) };
  const renamed = { name: "Renamed elsewhere" };
  return [
    [
      at({ ...project, ...archived, ...moved }, project),
      showSet(target, n, { ...archived, ...moved }),
    ],
    [at({ ...project, ...moved }, project), showSet(target, n, moved)],
    [at({ ...project, ...renamed }, project), showSet(target, n, renamed)],
    [at({ ...elsewhere, ...renamed }, elsewhere), showSet(other, n, renamed)],
    ...addedReceiptFailures(n, when, command),
  ];
};

/** The rename's own failures: refused, no answer, the revision or name left, a replay, or its receipt wrong. @type {ReadonlyArray<Failure>} */
const renameFailures = [
  [
    literally(`the rename of ${A} was refused: exit 70, storage_conflict`),
    conflictAt(RENAME),
  ],
  [
    literally("the rename answered no project or receipt"),
    fieldDropped(RENAME, "receipt"),
  ],
  [
    literally("the rename answered no project or receipt"),
    fieldDropped(RENAME, "project"),
  ],
  [
    literally(
      `the rename left ${A} at revision ${String(STALE_PREVIEW.expectedRevision)},`,
    ),
    changedIn(world, RENAME, (result) => {
      /** @type {Project} */ (result.project).revision = String(
        STALE_PREVIEW.expectedRevision,
      );
    }),
  ],
  [
    literally(
      `the rename left ${A} at revision ${RENAMED.project.revision}, named "${shownAt(A, 1).name}"`,
    ),
    changedIn(world, RENAME, (result) => {
      /** @type {Project} */ (result.project).name = shownAt(A, 1).name;
    }),
  ],
  [
    literally(`the rename left ${A}`),
    fieldSet(RENAME, "delivery", "duplicate"),
  ],
  [
    literally("the rename's receipt is failed"),
    receiptSet(RENAME, { state: "failed" }),
  ],
  [
    literally("the rename's receipt is succeeded project.archive.confirm"),
    receiptSet(RENAME, { method: "project.archive.confirm" }),
  ],
  [
    literally(
      "the rename's receipt is succeeded project.rename.confirm of project_other",
    ),
    receiptSet(RENAME, { target: { id: "project_other", type: "project" } }),
  ],
  [
    literally("the rename's receipt is succeeded project.rename.confirm"),
    receiptSet(RENAME, { commandId: "confirm-other" }),
  ],
];

/** Case 1's cause: the rename's receipt held and dated after the preview, which had not expired at the refusal. @type {ReadonlyArray<Failure>} */
const staleCauseFailures = [
  [
    literally(
      `after the stale preview's confirm, the Node holds ${String(receiptsAt(2).length - 1)} receipts, not the ${String(receiptsAt(2).length)} it held`,
    ),
    receiptsChanged(2, (items) =>
      items.filter(({ receiptId }) => receiptId !== RENAMED.receipt.receiptId),
    ),
  ],
  [
    literally(`the Node holds no succeeded rename receipt for ${A}`),
    receiptsChanged(2, (items) =>
      items.map((item) =>
        item.receiptId === RENAMED.receipt.receiptId
          ? { ...item, state: "failed" }
          : item,
      ),
    ),
  ],
  [
    literally(
      `the rename's receipt is from ${String(STALE_PREVIEW.issuedAt)}, not after the stale preview's issue`,
    ),
    receiptSet(RENAME, { createdAt: String(STALE_PREVIEW.issuedAt) }),
  ],
  [
    literally("the rename's receipt is from undefined"),
    changedIn(world, RENAME, (result) => {
      Reflect.deleteProperty(
        /** @type {Receipt} */ (result.receipt),
        "createdAt",
      );
    }),
  ],
  [
    literally("not before the stale preview's expiry"),
    fieldSet(
      KEYS.stale.preview,
      "expiresAt",
      new Date(Date.parse(String(STALE_PREVIEW.issuedAt)) + 1500).toISOString(),
    ),
  ],
];

/** Case 2's cause: the confirm goes out after the preview's expiry, with the Project at the preview's revision. @type {ReadonlyArray<Failure>} */
const expiredCauseFailures = [
  [
    literally(
      "the expired preview's confirm would go out before its expiry at 2099-01-01T00:00:00.000Z",
    ),
    fieldSet(KEYS.expired.preview, "expiresAt", "2099-01-01T00:00:00.000Z"),
  ],
  [
    literally(
      `the expired preview names project.archive.preview of ${B} at revision 2`,
    ),
    fieldSet(KEYS.expired.preview, "expectedRevision", "2"),
  ],
  [
    literally(
      "the Node's clock read 2026-12-17T10:00:30.000Z right after the expired preview's confirm, not at or after its expiry",
    ),
    fieldSet(
      KEYS.expiredControl.preview,
      "issuedAt",
      "2026-12-17T10:00:30.000Z",
    ),
  ],
];

/** The preview a control confirms. @param {Control} control */
const previewOfControl = ({ key }) => resultOf(key.replace(ARCHIVE, PREVIEW));

/**
 * A control refused, replayed or with no delivery, or of another command
 * ID, digest or actor.
 * @param {Control} control @returns {ReadonlyArray<Failure>}
 */
const controlDeliveryFailures = (control) => {
  const { key, what } = control;
  const { commandId } = previewOfControl(control);
  const applied = (/** @type {string} */ text) =>
    literally(`${what} applied ${text}`);
  return [
    [
      literally(`${what} was refused: exit 70, storage_conflict`),
      conflictAt(key),
    ],
    [
      literally(`${what} was delivered duplicate, not new`),
      fieldSet(key, "delivery", "duplicate"),
    ],
    [
      literally(`${what} was delivered undefined, not new`),
      fieldDropped(key, "delivery"),
    ],
    [applied("confirm-other "), fieldSet(key, "commandId", "confirm-other")],
    [
      applied(`${String(commandId)} ${OTHER_DIGEST}`),
      fieldSet(key, "inputDigest", OTHER_DIGEST),
    ],
    [
      applied(`${String(commandId)} undefined`),
      fieldDropped(key, "inputDigest"),
    ],
    [applied(""), fieldSet(key, "actorId", "actor_other")],
  ];
};

/**
 * A control's answer with no Project or receipt, or the Project not
 * archived or its revision not moved.
 * @param {Control} control @returns {ReadonlyArray<Failure>}
 */
const controlAnswerFailures = (control) => {
  const { key, target, what } = control;
  const { project } = /** @type {{ project: Project }} */ (
    /** @type {unknown} */ (resultOf(key))
  );
  const active = { ...project };
  Reflect.deleteProperty(active, "archivedAt");
  const before = {
    ...project,
    revision: String(previewOfControl(control).expectedRevision),
  };
  const answered = literally(`${what} answered no project or receipt`);
  const at = (/** @type {Project} */ now) =>
    literally(
      `${what} answered ${target} at ${stateOf(now)}, not ${stateOf(project)}`,
    );
  return [
    [answered, fieldDropped(key, "project")],
    [answered, fieldDropped(key, "receipt")],
    [at(active), fieldSet(key, "project", active)],
    [at(before), fieldSet(key, "project", before)],
  ];
};

/**
 * What the Node holds after a control: the Project not archived or its
 * revision not moved, the other Project changed, or zero or two receipts
 * added.
 * @param {Control} control @returns {ReadonlyArray<Failure>}
 */
const controlStateFailures = (control) => {
  const { n, other, target, what } = control;
  const after = (/** @type {string} */ id) =>
    literally(`after ${what}, ${id} is at `);
  const revision = String(previewOfControl(control).expectedRevision);
  return [
    [
      after(target),
      showChanged(target, n, (project) => {
        Reflect.deleteProperty(project, "archivedAt");
      }),
    ],
    [after(target), showSet(target, n, { revision })],
    [after(other), showSet(other, n, { name: "Renamed elsewhere" })],
    [
      literally(`${what} added 0 receipts, not one`),
      [
        [
          `${RECEIPTS}#${String(n)}`,
          recordedIn(world, `${RECEIPTS}#${String(n - 1)}`),
        ],
      ],
    ],
    [
      literally(`${what} added 2 receipts, not one`),
      receiptsChanged(n, (items) => [extraReceipt("confirm-other"), ...items]),
    ],
  ];
};

/**
 * The control's receipt in the list failed, or of another method,
 * Project, command or receipt ID.
 * @param {Control} control @returns {ReadonlyArray<Failure>}
 */
const controlReceiptFailures = (control) => {
  const { n, other, what } = control;
  const { commandId: command } = previewOfControl(control);
  const mine = receiptsAt(n).find(({ commandId }) => commandId === command);
  const its = literally(`${what}'s receipt is `);
  const mineSet = (/** @type {Partial<Receipt>} */ fields) =>
    receiptsChanged(n, (items) =>
      items.map((item) =>
        item.receiptId === mine?.receiptId ? { ...item, ...fields } : item,
      ),
    );
  return [
    [its, mineSet({ state: "failed" })],
    [its, mineSet({ method: "project.restore.confirm" })],
    [its, mineSet({ target: { id: other, type: "project" } })],
    [its, mineSet({ commandId: "confirm-other" })],
    [its, mineSet({ receiptId: `receipt_${"8".repeat(32)}` })],
  ];
};

/** A control's failures. @param {Control} control @returns {ReadonlyArray<Failure>} */
const controlFailures = (control) => [
  ...controlDeliveryFailures(control),
  ...controlAnswerFailures(control),
  ...controlStateFailures(control),
  ...controlReceiptFailures(control),
];

/** Before the story: the runner's Projects, each once, at the state listed, in a container. @type {ReadonlyArray<Failure>} */
const storyFailures = [
  [
    literally("0 projects named Confirm stale revision"),
    changedIn(world, "project list --limit 100#1", (result) => {
      result.items = /** @type {Project[]} */ (result.items).filter(
        ({ id }) => id !== A,
      );
    }),
  ],
  [
    literally("2 projects named Confirm expired preview"),
    changedIn(world, "project list --limit 100#1", (result) => {
      const items = /** @type {Project[]} */ (result.items);
      result.items = [
        ...items,
        ...items
          .filter(({ id }) => id === B)
          .map((project) => ({ ...copied(project), id: "project_other" })),
      ];
    }),
  ],
  [
    literally(
      `${B} is at revision 2, named "Confirm expired preview", active before the story`,
    ),
    showSet(B, 1, { revision: "2" }),
  ],
  [
    literally(`no container lists ${A}`),
    changedIn(world, `container show ${CONTAINER} --limit 100#1`, (result) => {
      result.projects = [];
    }),
  ],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...storyFailures,
  ...previewFailures(KEYS.stale.preview, "the stale preview"),
  ...refusalFailures(
    KEYS.stale.confirm,
    KEYS.staleControl.confirm,
    "the stale preview's confirm",
  ),
  ...renameFailures,
  ...staleCauseFailures,
  ...unchangedFailures({
    command: "confirm-stale-archive",
    n: 2,
    other: B,
    target: A,
    when: "after the stale preview's confirm",
  }),
  ...previewFailures(
    KEYS.staleControl.preview,
    "the stale case's control preview",
  ),
  ...controlFailures({
    key: KEYS.staleControl.confirm,
    n: 3,
    other: B,
    target: A,
    what: "the stale case's control confirm",
  }),
  ...previewFailures(KEYS.expired.preview, "the expired preview"),
  ...refusalFailures(
    KEYS.expired.confirm,
    KEYS.expiredControl.confirm,
    "the expired preview's confirm",
  ),
  ...expiredCauseFailures,
  ...unchangedFailures({
    command: "confirm-expired-archive",
    n: 4,
    other: A,
    target: B,
    when: "after the expired preview's confirm",
  }),
  ...previewFailures(
    KEYS.expiredControl.preview,
    "the expired case's control preview",
  ),
  ...controlFailures({
    key: KEYS.expiredControl.confirm,
    n: 5,
    other: A,
    target: B,
    what: "the expired case's control confirm",
  }),
];
