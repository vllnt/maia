import { expect, read, run, verify } from "../verify.mjs";

/**
 * Preview and confirm before a consequential change, on the Project the
 * runner made for the story (`NAME`), with no Session: archive it through
 * the public CLI and read the Node's state and receipts at each step.
 *
 * 1. The preview names the change, and nothing changes before the
 *    confirmation: the Project keeps its revision and no receipt exists.
 * 2. The confirmation applies the change once, with one receipt.
 * 3. The Node binds the confirmation: before the change, it refuses one
 *    aimed at another Project, or under another command ID, with
 *    `storage_conflict`; after it, it refuses the same confirmation piped
 *    to a restore. No refusal changes a Project or writes a receipt.
 * 4. A retry of the same confirmation answers with the first receipt
 *    (`duplicate`) and applies nothing again.
 *
 * @typedef {Readonly<{ archivedAt?: string; id: string; name: string; revision: string }>} Project
 * @typedef {Readonly<{ commandId: string; expectedRevision: string; inputDigest: string; method: string; projectId: string; proof: string }>} Preview
 * @typedef {Readonly<{ method: string; receiptId: string; target: Readonly<{ id: string; type: string }> }>} Receipt
 * @typedef {Readonly<{ delivery: string; method: string; project: Project; receipt: Receipt }>} Confirmed
 * @typedef {Readonly<{ other: Project; target: Project }>} Targets
 */

/** The Project the runner made for the story (`PROJECT_NAME` in `confirm-before-change.mjs`). */
const NAME = "Confirm before change";
const COMMAND = "confirm-before-change";
const ARCHIVE = "project.archive.confirm";
const RESTORE = "project.restore.confirm";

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
 * A confirmation the Node must refuse with `storage_conflict`.
 * @param {string} verb @param {object} confirmation @param {string} what
 */
const refused = (verb, confirmation, what) => {
  const { body, status } = run(
    ["project", verb, "--confirm-stdin"],
    JSON.stringify(confirmation),
  );
  expect(
    status !== 0 &&
      body?.ok === false &&
      body.error?.code === "storage_conflict",
    `${what} was not refused with storage_conflict: exit ${String(status)}, ${body?.error?.code ?? "no error"}`,
  );
};

/** A Project's revision, and `archived` after it when archived. @param {string} id */
const stateOf = (id) => {
  /** @type {{ project: Project }} */
  const { project } = reply(["project", "show", id]);
  return `${project.revision}${project.archivedAt === undefined ? "" : " archived"}`;
};

/** The receipts of one method. @param {string} method @returns {ReadonlyArray<Receipt>} */
const receiptsOf = (method) => {
  /** @type {{ items: ReadonlyArray<Receipt> }} */
  const { items } = reply([
    "receipt",
    "list",
    "--method",
    method,
    "--limit",
    "32",
  ]);
  return items;
};

/**
 * No Project moved from the state `states` holds, and no archive or
 * restore receipt beyond `archives` exists.
 * @param {ReadonlyMap<string, string>} states @param {number} archives @param {string} when
 */
const unchanged = (states, archives, when) => {
  states.forEach((state, id) => {
    const now = stateOf(id);
    expect(now === state, `${when}, ${id} is at ${now}, not ${state}`);
  });
  const written = receiptsOf(ARCHIVE).length;
  expect(
    written === archives,
    `${when}, ${String(written)} archive receipts, not ${String(archives)}`,
  );
  expect(receiptsOf(RESTORE).length === 0, `${when}, a restore receipt`);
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
 * The preview of the archive names it, and the Node refuses a confirmation
 * aimed at another Project or under another command ID; nothing changed.
 * @param {Targets} targets @param {ReadonlyMap<string, string>} before
 * @returns {Preview}
 */
const previewed = ({ other, target }, before) => {
  /** @type {Preview} */
  const preview = piped("archive", ["--input-stdin", "--dry-run"], {
    commandId: COMMAND,
    expectedRevision: target.revision,
    projectId: target.id,
  });
  expect(
    preview.method === "project.archive.preview" &&
      preview.projectId === target.id &&
      preview.expectedRevision === target.revision,
    `the preview names ${preview.method} of ${preview.projectId}`,
  );
  refused(
    "archive",
    { ...preview, projectId: other.id },
    "a confirmation aimed at another project",
  );
  refused(
    "archive",
    { ...preview, commandId: `${COMMAND}-other` },
    "a confirmation under another command ID",
  );
  unchanged(before, 0, "before the confirmation");
  return preview;
};

/**
 * The confirmation applied the archive once: a new delivery, the Project
 * one revision on and archived, one receipt naming it.
 * @param {Confirmed} confirmed @param {Project} target
 */
const appliedOnce = (confirmed, target) => {
  const { delivery, project, receipt } = confirmed;
  expect(delivery === "new", `the confirmation was delivered ${delivery}`);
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
  const listed = receiptsOf(ARCHIVE);
  expect(
    listed.length === 1 && listed[0]?.receiptId === receipt.receiptId,
    `${String(listed.length)} archive receipts after the confirmation, not its one`,
  );
};

/**
 * A retry of the same confirmation answers with the first receipt, and the
 * Node refuses it for a restore; neither applies anything.
 * @param {Preview} preview @param {ReadonlyMap<string, string>} archived
 */
const retriedAndReused = (preview, archived) => {
  /** @type {Confirmed} */
  const retried = piped("archive", ["--confirm-stdin"], preview);
  const [first] = receiptsOf(ARCHIVE);
  expect(
    retried.delivery === "duplicate" &&
      retried.receipt.receiptId === first?.receiptId,
    `a retry was delivered ${retried.delivery}, receipt ${retried.receipt.receiptId}`,
  );
  unchanged(archived, 1, "after a retry");
  refused(
    "restore",
    preview,
    "the archive's confirmation reused for a restore",
  );
  unchanged(archived, 1, "after the reused confirmation");
};

verify(import.meta.url, () => {
  const targets = projects();
  const { other, target } = targets;
  const before = new Map([target, other].map(({ id }) => [id, stateOf(id)]));
  expect(
    before.get(target.id) === target.revision,
    `${target.id} is ${String(before.get(target.id))} before the story`,
  );
  const preview = previewed(targets, before);
  appliedOnce(piped("archive", ["--confirm-stdin"], preview), target);
  retriedAndReused(
    preview,
    new Map([...before, [target.id, `${next(target.revision)} archived`]]),
  );
});
