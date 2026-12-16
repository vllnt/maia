import { expect, read, run, verify } from "../verify.mjs";

/**
 * Preview and confirm before a consequential change, on the Project the
 * runner made for the story (`NAME`), with no Session: archive it through
 * the public CLI and read both Projects and the Node's whole receipt list
 * after each step.
 *
 * 1. The preview names the change, the local person (`context show`), its
 *    input digest and a future expiry, and nothing changes before the
 *    confirmation: both Projects keep their state and no receipt appears.
 * 2. The confirmation applies the change once: its result carries the
 *    preview's command ID and digest, the Project is one revision on and
 *    archived, and the one new receipt names it and succeeded.
 * 3. The Node binds the confirmation to its preview: aimed at another
 *    Project, under another command ID, or with an input digest that is
 *    not the preview's, it refuses it. The digest case matches the stored
 *    preview in every other field, so no check but the digest's refuses it.
 * 4. A retry of the same confirmation answers `duplicate` with the first
 *    receipt and applies nothing again.
 * 5. After the change, the Node refuses the confirmation's command ID for
 *    another change: a restore.
 *
 * Each refusal must be `storage_conflict` with the Node's message for that
 * cause, and leave both Projects and the receipt list as they were.
 *
 * @typedef {Readonly<{ archivedAt?: string; id: string; name: string; revision: string }>} Project
 * @typedef {Readonly<{ actorId: string; commandId: string; expectedRevision: string; expiresAt: string; inputDigest: string; issuedAt: string; method: string; projectId: string; proof: string }>} Preview
 * @typedef {Readonly<{ actorId?: string; method: string; receiptId: string; state: string; target: Readonly<{ id: string; type: string }> }>} Receipt
 * @typedef {Readonly<{ actorId: string; commandId: string; delivery: string; inputDigest: string; method: string; project: Project; receipt: Receipt }>} Confirmed
 * @typedef {Readonly<{ other: Project; target: Project }>} Targets
 * @typedef {Readonly<{ receipts: ReadonlyArray<Receipt>; states: ReadonlyMap<string, string> }>} Seen both Projects' states and the receipt list
 */

/** The Project the runner made for the story (`PROJECT_NAME` in `confirm-before-change.mjs`). */
const NAME = "Confirm before change";
const COMMAND = "confirm-before-change";
const ARCHIVE = "project.archive.confirm";
const PAGE = 32;
/** The Node's refusal of a confirmation that does not match its preview. */
const UNBOUND =
  "The Project command or confirmation no longer matches its authority.";
/** The Node's refusal of a command ID already used for another change. */
const REUSED = "The command identifier was already used for different input.";

/**
 * A reply in the shape the caller names.
 * @template T @param {ReadonlyArray<string>} arguments_ @returns {T}
 */
const reply = (arguments_) =>
  /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));

/**
 * One `project` command with `input` piped in, which must succeed.
 * @template T @param {string} verb @param {ReadonlyArray<string>} flags @param {object} input @returns {T}
 */
const piped = (verb, flags, input) => {
  const { body, status } = run(
    ["project", verb, ...flags],
    JSON.stringify(input),
  );
  expect(
    status === 0 && body?.ok === true,
    `maia project ${verb} ${flags.join(" ")} was refused: ${String(body?.error?.code)} ${String(body?.error?.message)}`,
  );
  return /** @type {T} */ (
    /** @type {unknown} */ (body.result.result ?? body.result)
  );
};

/**
 * A confirmation the Node must refuse with `storage_conflict` and `message`.
 * @param {string} verb @param {object} confirmation @param {Readonly<{ message: string; what: string }>} refusal
 */
const refused = (verb, confirmation, { message, what }) => {
  const { body, status } = run(
    ["project", verb, "--confirm-stdin"],
    JSON.stringify(confirmation),
  );
  const error = body?.error;
  expect(
    status !== 0 &&
      body?.ok === false &&
      error?.code === "storage_conflict" &&
      error.message === message,
    `${what} was not refused with storage_conflict "${message}": exit ${String(status)}, ${error?.code ?? "no error"} ${error?.message ?? ""}`,
  );
};

/** A Project's revision, and `archived` after it when archived. @param {string} id */
const stateOf = (id) => {
  /** @type {{ project: Project }} */
  const { project } = reply(["project", "show", id]);
  return `${project.revision}${project.archivedAt === undefined ? "" : " archived"}`;
};

/** Every receipt the Node holds, on one page. @returns {ReadonlyArray<Receipt>} */
const allReceipts = () => {
  /** @type {{ items: ReadonlyArray<Receipt>; nextCursor?: string }} */
  const { items, nextCursor } = reply([
    "receipt",
    "list",
    "--limit",
    String(PAGE),
  ]);
  expect(
    nextCursor === undefined,
    "the Node holds more receipts than the verifier reads",
  );
  return items;
};

/** The receipts' IDs. @param {ReadonlyArray<Receipt>} receipts */
const idsOf = (receipts) =>
  receipts.map(({ receiptId }) => receiptId).join(",");

/**
 * Both Projects hold the states `seen` holds, and the receipt list is the
 * one `seen` holds.
 * @param {Seen} seen @param {string} when
 */
const unchanged = ({ receipts, states }, when) => {
  states.forEach((state, id) => {
    const now = stateOf(id);
    expect(now === state, `${when}, ${id} is at ${now}, not ${state}`);
  });
  const now = allReceipts();
  expect(
    idsOf(now) === idsOf(receipts),
    `${when}, the Node holds ${String(now.length)} receipts, not the ${String(receipts.length)} it held`,
  );
};

/** The story's Project and another one. @returns {Targets} */
const projects = () => {
  /** @type {{ items: ReadonlyArray<Project> }} */
  const { items } = reply(["project", "list", "--limit", "100"]);
  const story = items.filter(({ name }) => name === NAME);
  expect(story.length === 1, `${String(story.length)} projects named ${NAME}`);
  const [target] = /** @type {[Project]} */ (story);
  const other = items.find(({ id }) => id !== target.id);
  expect(other !== undefined, "no other project to aim a confirmation at");
  return { other, target };
};

/** The revision after `revision`. @param {string} revision */
const next = (revision) => String(Number(revision) + 1);

/**
 * The preview names the archive of `target` at its revision, for the local
 * person, with an input digest and an expiry after its issue.
 * @param {Project} target @param {string} actorId @returns {Preview}
 */
const previewOf = (target, actorId) => {
  /** @type {Preview} */
  const preview = piped("archive", ["--input-stdin", "--dry-run"], {
    commandId: COMMAND,
    expectedRevision: target.revision,
    projectId: target.id,
  });
  expect(
    preview.method === "project.archive.preview" &&
      preview.projectId === target.id &&
      preview.expectedRevision === target.revision &&
      preview.commandId === COMMAND,
    `the preview names ${preview.method} of ${preview.projectId}`,
  );
  expect(
    preview.actorId === actorId &&
      /^sha256:[a-f\d]{64}$/u.test(preview.inputDigest ?? "") &&
      typeof preview.proof === "string" &&
      Date.parse(preview.expiresAt) > Date.parse(preview.issuedAt),
    `the preview for ${preview.actorId} has no digest, proof or future expiry`,
  );
  return preview;
};

/**
 * Before the change, the Node refuses the preview's confirmation aimed at
 * another Project, under another command ID, or with another digest.
 * @param {Preview} preview @param {Project} other
 */
const unboundRefused = (preview, other) => {
  refused(
    "archive",
    { ...preview, projectId: other.id },
    { message: UNBOUND, what: "a confirmation aimed at another project" },
  );
  refused(
    "archive",
    { ...preview, commandId: `${COMMAND}-other` },
    { message: UNBOUND, what: "a confirmation under another command ID" },
  );
  refused(
    "archive",
    { ...preview, inputDigest: `sha256:${"0".repeat(64)}` },
    {
      message: UNBOUND,
      what: "a confirmation whose input digest is not the preview's",
    },
  );
};

/**
 * The confirmation applied the preview's command and digest, for its actor.
 * @param {Confirmed} confirmed @param {Preview} preview
 */
const appliedPreview = ({ actorId, commandId, inputDigest }, preview) => {
  expect(
    commandId === preview.commandId &&
      inputDigest === preview.inputDigest &&
      actorId === preview.actorId,
    `the confirmation applied ${commandId} ${inputDigest} for ${actorId}, not the preview's`,
  );
};

/**
 * The receipt list holds the confirmation's receipt, which succeeded, and
 * no other new one.
 * @param {ReadonlyArray<Receipt>} before @param {Receipt} receipt
 * @returns {ReadonlyArray<Receipt>} the receipt list now
 */
const oneReceiptAdded = (before, receipt) => {
  const receipts = allReceipts();
  const added = receipts.filter(
    ({ receiptId }) => !before.some((known) => known.receiptId === receiptId),
  );
  expect(
    receipts.length === before.length + 1 &&
      added.length === 1 &&
      added[0]?.receiptId === receipt.receiptId &&
      added[0].state === "succeeded",
    `the confirmation added ${String(added.length)} receipts (${added.map(({ state }) => state).join(", ")}), not its one that succeeded`,
  );
  return receipts;
};

/**
 * The confirmation applied the archive once: a new delivery of the
 * preview's command and digest, the Project one revision on and archived,
 * and one new receipt that names it and succeeded.
 * @param {Confirmed} confirmed @param {Readonly<{ before: Seen; preview: Preview; target: Project }>} context
 * @returns {Seen} what the Node holds after it
 */
const appliedOnce = (confirmed, { before, preview, target }) => {
  const { delivery, project, receipt } = confirmed;
  expect(delivery === "new", `the confirmation was delivered ${delivery}`);
  appliedPreview(confirmed, preview);
  expect(
    receipt.method === ARCHIVE &&
      receipt.target.type === "project" &&
      receipt.target.id === target.id,
    `the receipt names ${receipt.method} of ${receipt.target.type} ${receipt.target.id}`,
  );
  const after = `${next(target.revision)} archived`;
  expect(
    stateOf(target.id) === after && project.revision === next(target.revision),
    `${target.id} is not at ${after} after the confirmation`,
  );
  return {
    receipts: oneReceiptAdded(before.receipts, receipt),
    states: new Map([...before.states, [target.id, after]]),
  };
};

/**
 * A retry of the same confirmation answers with the first receipt and the
 * same Project, and the Node refuses its command ID for a restore; neither
 * applies anything.
 * @param {Preview} preview @param {Confirmed} first @param {Seen} archived
 */
const retriedAndReused = (preview, first, archived) => {
  /** @type {Confirmed} */
  const retried = piped("archive", ["--confirm-stdin"], preview);
  expect(
    retried.delivery === "duplicate" &&
      retried.receipt.receiptId === first.receipt.receiptId &&
      retried.project.revision === first.project.revision,
    `a retry was delivered ${retried.delivery}, receipt ${retried.receipt.receiptId}, revision ${retried.project.revision}`,
  );
  unchanged(archived, "after a retry");
  refused("restore", preview, {
    message: REUSED,
    what: "the archive's command ID reused for a restore",
  });
  unchanged(archived, "after the reused command ID");
};

verify(import.meta.url, () => {
  /** @type {{ actorId: string }} */
  const { actorId } = reply(["context", "show"]);
  const { other, target } = projects();
  /** @type {Seen} */
  const before = {
    receipts: allReceipts(),
    states: new Map([target, other].map(({ id }) => [id, stateOf(id)])),
  };
  expect(
    before.states.get(target.id) === target.revision,
    `${target.id} is ${String(before.states.get(target.id))} before the story`,
  );
  const preview = previewOf(target, actorId);
  unboundRefused(preview, other);
  unchanged(before, "before the confirmation");
  /** @type {Confirmed} */
  const confirmed = piped("archive", ["--confirm-stdin"], preview);
  const archived = appliedOnce(confirmed, { before, preview, target });
  retriedAndReused(preview, confirmed, archived);
});
