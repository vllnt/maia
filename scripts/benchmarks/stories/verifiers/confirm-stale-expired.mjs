import { allReceipts, expect, read, run, verify } from "../verify.mjs";

/**
 * Two confirmations the Node must refuse, on the two Projects the runner
 * made for the story, each followed by a control that shows the same steps
 * succeed once the cause has gone. Every step goes through the public CLI.
 *
 * 1. Stale revision: the verifier previews the archive of the first
 *    Project (`STALE`), renames it (`project rename --input-stdin --yes`),
 *    which moves its revision on, then pipes the preview to
 *    `project archive --confirm-stdin`. The Node refuses it: the preview
 *    names the revision before the rename. Right after, a fresh preview of
 *    the Project at its new revision under a new command ID (the control)
 *    reads the Node's clock: its issue time comes before the first
 *    preview's expiry, so the first preview had not expired at the
 *    refusal, and the rename's receipt dates from after that preview's
 *    issue. The control then archives the Project.
 * 2. Expired preview: the verifier previews the archive of the second
 *    Project (`EXPIRED`), waits until the preview's own expiry has passed
 *    plus `MARGIN_MS`, then pipes it to `project archive --confirm-stdin`.
 *    The Node refuses it: the preview expired. The verifier makes no other
 *    Project preview meanwhile, since a new one deletes the expired ones
 *    and would move the refusal to the missing-proof check; the Project
 *    keeps the preview's revision. A fresh preview under a new command ID
 *    (the control) reads the Node's clock: its issue time is at or after
 *    the first preview's expiry, so the Node itself had passed it at the
 *    refusal. The control, confirmed at once, archives the Project.
 *
 * The Node's refusal names no cause, so the verifier proves each cause by
 * state. Each refusal must be `storage_conflict` with `UNBOUND`, and leave
 * both Projects and the receipt list as they stood right before it, with
 * no receipt for the refused command. Each control must be a new delivery
 * of its own preview's command ID and digest, leave its Project archived
 * one revision on, and add one receipt, no more: a succeeded
 * `project.archive.confirm` that names it.
 *
 * The wait derives from the preview's recorded expiry and the verifier's
 * clock, on the Node's host, so a replay whose expiry has long passed
 * waits nothing.
 *
 * @typedef {Readonly<{ archivedAt?: string; id: string; name: string; revision: string }>} Project
 * @typedef {Readonly<{ actorId: string; commandId: string; expectedRevision: string; expiresAt: string; inputDigest: string; issuedAt: string; method: string; projectId: string; proof: string }>} Preview
 * @typedef {Readonly<{ commandId?: string; createdAt?: string; method: string; receiptId: string; state: string; target: Readonly<{ id: string; type: string }> }>} Receipt
 * @typedef {Readonly<{ actorId: string; commandId: string; delivery: string; inputDigest: string; project: Project; receipt: Receipt }>} Confirmed
 * @typedef {Readonly<{ receipts: ReadonlyArray<string>; states: ReadonlyMap<string, string> }>} Seen each Project's state, and the receipt IDs, sorted
 * @typedef {Readonly<{ actorId: string; commandId: string; what: string }>} Expected what a preview must name
 */

/** The Projects the runner made (`confirm-stale-expired.mjs`); the verifier finds them by name. */
const STALE = "Confirm stale revision";
const EXPIRED = "Confirm expired preview";
/** The name the rename gives the first Project. */
const RENAMED = "Confirm stale revision renamed";
const ARCHIVE = "project.archive.confirm";
const RENAME = "project.rename.confirm";
/** The Node's one refusal of a confirmation that no longer matches. */
const UNBOUND =
  "The Project command or confirmation no longer matches its authority.";
const COMMANDS = {
  expired: "confirm-expired-archive",
  expiredControl: "confirm-expired-archive-control",
  rename: "confirm-stale-rename",
  stale: "confirm-stale-archive",
  staleControl: "confirm-stale-archive-control",
};
/** How long past a preview's expiry the verifier sends it. */
const MARGIN_MS = 2000;
/** The longest the verifier waits: the Node's 30 s preview life, the margin and slack. */
const WAIT_LIMIT_MS = 40_000;

/**
 * A reply in the shape the caller names.
 * @template T @param {ReadonlyArray<string>} arguments_ @returns {T}
 */
const reply = (arguments_) =>
  /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));

/**
 * One `project` command with `input` piped in, which must succeed; `what`
 * names it in the failure.
 * @template T @param {ReadonlyArray<string>} command the verb and its flags
 * @param {object} input @param {string} what
 * @returns {T}
 */
const piped = (command, input, what) => {
  const { body, status } = run(["project", ...command], JSON.stringify(input));
  expect(
    status === 0 && body?.ok,
    `${what} was refused: exit ${String(status)}, ${String(body?.error?.code)} ${String(body?.error?.message)}`,
  );
  return /** @type {T} */ (
    /** @type {unknown} */ (body.result.result ?? body.result)
  );
};

/**
 * A confirmation the Node must refuse with `storage_conflict` and `UNBOUND`.
 * @param {Preview} preview @param {string} what
 */
const refused = (preview, what) => {
  const { body, status } = run(
    ["project", "archive", "--confirm-stdin"],
    JSON.stringify(preview),
  );
  expect(body !== undefined, `${what} gave no answer: exit ${String(status)}`);
  expect(
    status !== 0 && !body.ok,
    `${what} was served: exit ${String(status)}, ok ${String(body.ok)}`,
  );
  const code = body.error?.code;
  expect(
    code === "storage_conflict",
    `${what} was refused with ${String(code)}, not storage_conflict`,
  );
  const message = body.error?.message;
  expect(
    message === UNBOUND,
    `${what} was refused with "${String(message)}", not "${UNBOUND}"`,
  );
};

/** A Project as `project show` gives it. @param {string} id @returns {Project} */
const shown = (id) => {
  /** @type {{ project: Project }} */
  const { project } = reply(["project", "show", id]);
  return project;
};

/** Every receipt the Node holds (`allReceipts`), with its command ID and time. */
const receiptList = () =>
  /** @type {ReadonlyArray<Receipt>} */ (
    /** @type {unknown} */ (allReceipts())
  );

/** A Project's revision, name and archived state. @param {Project} project */
const stateOf = ({ archivedAt, name, revision }) =>
  `revision ${revision}, named "${name}", ${archivedAt === undefined ? "active" : "archived"}`;

/** The receipt IDs, sorted. @param {ReadonlyArray<Receipt>} receipts */
const idsOf = (receipts) =>
  receipts.map(({ receiptId }) => receiptId).toSorted();

/** Each Project's state and the receipt list now. @param {ReadonlyArray<Project>} projects @returns {Seen} */
const seen = (projects) => ({
  receipts: idsOf(receiptList()),
  states: new Map(projects.map(({ id }) => [id, stateOf(shown(id))])),
});

/** Each Project holds the state `states` holds. @param {Seen["states"]} states @param {string} when */
const sameStates = (states, when) => {
  states.forEach((state, id) => {
    const now = stateOf(shown(id));
    expect(now === state, `${when}, ${id} is at ${now}, not ${state}`);
  });
};

/**
 * After a refusal, both Projects hold the states `expected` holds and the
 * receipt list matches the one it holds, with no receipt for the refused
 * command.
 * @param {Seen} expected @param {Readonly<{ command: string; when: string }>} refusal
 * @returns {ReadonlyArray<Receipt>} the receipt list now
 */
const unchanged = ({ receipts, states }, { command, when }) => {
  sameStates(states, when);
  const now = receiptList();
  expect(
    !now.some(({ commandId }) => commandId === command),
    `${when}, the Node holds a receipt for the refused command ${command}`,
  );
  expect(
    idsOf(now).join(",") === receipts.join(","),
    `${when}, the Node holds ${String(now.length)} receipts, not the ${String(receipts.length)} it held`,
  );
  return now;
};

/** The Projects the runner made, by name. */
const projects = () => {
  /** @type {{ items: ReadonlyArray<Project> }} */
  const { items } = reply(["project", "list", "--limit", "100"]);
  const named = (/** @type {string} */ name) => {
    const found = items.filter((project) => project.name === name);
    expect(
      found.length === 1,
      `${String(found.length)} projects named ${name}`,
    );
    return /** @type {Project} */ (found[0]);
  };
  return { expired: named(EXPIRED), stale: named(STALE) };
};

/** The container that lists the Project, which its rename names. @param {string} projectId */
const containerOf = (projectId) => {
  /** @type {{ items: ReadonlyArray<{ id: string }> }} */
  const { items } = reply(["container", "list"]);
  const found = items.find(({ id }) =>
    /** @type {{ projects: ReadonlyArray<{ id: string }> }} */ (
      reply(["container", "show", id, "--limit", "100"])
    ).projects.some((project) => project.id === projectId),
  );
  expect(found !== undefined, `no container lists ${projectId}`);
  return found.id;
};

/** The revision after `revision`. @param {string} revision */
const next = (revision) => String(Number(revision) + 1);

/**
 * The preview has an input digest, a proof, and an expiry after its issue.
 * @param {Preview} preview @param {string} what
 */
const issued = (preview, what) => {
  expect(
    /^sha256:[a-f\d]{64}$/u.test(preview.inputDigest ?? "") &&
      typeof preview.proof === "string" &&
      preview.proof !== "",
    `${what} has no input digest or proof`,
  );
  expect(
    Number.isFinite(Date.parse(preview.issuedAt)) &&
      Date.parse(preview.expiresAt) > Date.parse(preview.issuedAt),
    `${what} has no issue time and later expiry: ${preview.issuedAt} to ${preview.expiresAt}`,
  );
};

/**
 * The preview of the archive of `target` at its revision under `commandId`,
 * for the local person (`issued`).
 * @param {Project} target @param {Expected} expected
 * @returns {Preview}
 */
const previewOf = (target, { actorId, commandId, what }) => {
  /** @type {Preview} */
  const preview = piped(
    ["archive", "--input-stdin", "--dry-run"],
    { commandId, expectedRevision: target.revision, projectId: target.id },
    what,
  );
  expect(
    preview.method === "project.archive.preview" &&
      preview.projectId === target.id &&
      preview.expectedRevision === target.revision &&
      preview.commandId === commandId,
    `${what} names ${preview.method} of ${preview.projectId} at revision ${preview.expectedRevision} under ${preview.commandId}, not the archive of ${target.id} at ${target.revision} under ${commandId}`,
  );
  expect(
    preview.actorId === actorId,
    `${what} is for ${preview.actorId}, not the local person ${actorId}`,
  );
  issued(preview, what);
  return preview;
};

/**
 * A confirmation answered with its Project and receipt.
 * @param {Partial<Confirmed>} confirmed @param {string} what
 */
const answered = ({ project, receipt }, what) => {
  expect(
    project?.id !== undefined && receipt?.target !== undefined,
    `${what} answered no project or receipt`,
  );
};

/**
 * The rename moved the Project one revision on under its new name, as a
 * new delivery with a succeeded receipt that names it.
 * @param {Project} target @param {string} containerId @returns {Confirmed}
 */
const renamed = (target, containerId) => {
  /** @type {Confirmed} */
  const confirmed = piped(
    ["rename", "--input-stdin", "--yes"],
    {
      commandId: COMMANDS.rename,
      containerId,
      expectedRevision: target.revision,
      name: RENAMED,
      projectId: target.id,
    },
    `the rename of ${target.id}`,
  );
  answered(confirmed, "the rename");
  const { delivery, project, receipt } = confirmed;
  expect(
    delivery === "new" &&
      project.revision === next(target.revision) &&
      project.name === RENAMED,
    `the rename left ${target.id} at revision ${project.revision}, named "${project.name}" (${delivery}), not a new delivery at ${next(target.revision)}, named "${RENAMED}"`,
  );
  expect(
    receipt.method === RENAME &&
      receipt.state === "succeeded" &&
      receipt.target.id === target.id &&
      receipt.commandId === COMMANDS.rename,
    `the rename's receipt is ${receipt.state} ${receipt.method} of ${receipt.target.id} under ${String(receipt.commandId)}`,
  );
  return confirmed;
};

/**
 * The control's answer: a new delivery of its preview's command ID and
 * digest for its actor, with the Project archived one revision on.
 * @param {Confirmed} confirmed @param {Preview} preview @param {Readonly<{ target: Project; what: string }>} context
 * @returns {string} the state the Project must hold
 */
const appliedOnce = (confirmed, preview, { target, what }) => {
  answered(confirmed, what);
  const { actorId, commandId, delivery, inputDigest, project } = confirmed;
  expect(delivery === "new", `${what} was delivered ${delivery}, not new`);
  expect(
    commandId === preview.commandId &&
      inputDigest === preview.inputDigest &&
      actorId === preview.actorId,
    `${what} applied ${commandId} ${inputDigest} for ${actorId}, not its preview's ${preview.commandId} ${preview.inputDigest}`,
  );
  const archived = stateOf({
    ...target,
    archivedAt: "archived",
    revision: next(preview.expectedRevision),
  });
  expect(
    stateOf(project) === archived,
    `${what} answered ${target.id} at ${stateOf(project)}, not ${archived}`,
  );
  return archived;
};

/**
 * The receipt list gained one receipt, no more: the control's own, a
 * succeeded `project.archive.confirm` of the Project under its preview's
 * command ID.
 * @param {Confirmed} confirmed @param {Preview} preview @param {Readonly<{ before: Seen; target: Project; what: string }>} context
 * @returns {ReadonlyArray<string>} the receipt IDs now
 */
const oneReceiptAdded = (confirmed, preview, { before, target, what }) => {
  const receipts = receiptList();
  const added = receipts.filter(
    ({ receiptId }) => !before.receipts.includes(receiptId),
  );
  const [receipt] = added;
  expect(
    receipts.length === before.receipts.length + 1 && added.length === 1,
    `${what} added ${String(added.length)} receipts, not one`,
  );
  expect(
    receipt?.method === ARCHIVE &&
      receipt.state === "succeeded" &&
      receipt.target.id === target.id &&
      receipt.commandId === preview.commandId &&
      receipt.receiptId === confirmed.receipt.receiptId,
    `${what}'s receipt is ${String(receipt?.state)} ${String(receipt?.method)} of ${String(receipt?.target.id)} under ${String(receipt?.commandId)}, not a succeeded ${ARCHIVE} of ${target.id} under ${preview.commandId}`,
  );
  return idsOf(receipts);
};

/**
 * The control: a fresh preview's confirmation applied once
 * (`appliedOnce`), the other Project kept its state, and the receipt list
 * gained the control's receipt alone (`oneReceiptAdded`).
 * @param {Preview} preview @param {Readonly<{ before: Seen; target: Project; what: string }>} context
 * @returns {Seen} what the Node holds after it
 */
const controlled = (preview, context) => {
  const { before, target, what } = context;
  /** @type {Confirmed} */
  const confirmed = piped(["archive", "--confirm-stdin"], preview, what);
  const archived = appliedOnce(confirmed, preview, context);
  const states = new Map([...before.states, [target.id, archived]]);
  sameStates(states, `after ${what}`);
  return {
    receipts: oneReceiptAdded(confirmed, preview, context),
    states,
  };
};

/**
 * Case 1's cause: the Node still holds the rename's succeeded receipt,
 * which dates from after the stale preview's issue, and the Node's clock
 * right after the refusal (the control preview's issue) read before the
 * stale preview's expiry.
 * @param {ReadonlyArray<Receipt>} now @param {Readonly<{ control: Preview; preview: Preview; rename: Confirmed; stale: Project }>} steps
 */
const staleCause = (now, { control, preview, rename, stale }) => {
  expect(
    now.some(
      ({ method, receiptId, state }) =>
        receiptId === rename.receipt.receiptId &&
        method === RENAME &&
        state === "succeeded",
    ),
    `the Node holds no succeeded rename receipt for ${stale.id}`,
  );
  expect(
    Date.parse(rename.receipt.createdAt ?? "") > Date.parse(preview.issuedAt),
    `the rename's receipt is from ${String(rename.receipt.createdAt)}, not after the stale preview's issue at ${preview.issuedAt}`,
  );
  expect(
    Date.parse(control.issuedAt) < Date.parse(preview.expiresAt),
    `the Node's clock read ${control.issuedAt} right after the refusal, not before the stale preview's expiry at ${preview.expiresAt}`,
  );
};

/**
 * Both Projects stand at the state the listing gave before the story.
 * @param {Seen} before @param {ReadonlyArray<Project>} listed
 */
const asListed = (before, listed) => {
  listed.forEach((project) => {
    const state = before.states.get(project.id);
    expect(
      state === stateOf(project),
      `${project.id} is at ${String(state)} before the story, not ${stateOf(project)} as listed`,
    );
  });
};

/**
 * The stale preview, the rename that moves the revision on, the refused
 * confirm, and right after it the control's preview of the renamed
 * Project.
 * @param {string} actorId @param {Project} stale
 */
const staleRefused = (actorId, stale) => {
  const containerId = containerOf(stale.id);
  const preview = previewOf(stale, {
    actorId,
    commandId: COMMANDS.stale,
    what: "the stale preview",
  });
  const rename = renamed(stale, containerId);
  refused(preview, "the stale preview's confirm");
  const moved = { ...stale, name: RENAMED, revision: next(stale.revision) };
  const control = previewOf(moved, {
    actorId,
    commandId: COMMANDS.staleControl,
    what: "the stale case's control preview",
  });
  return { control, moved, preview, rename };
};

/**
 * Case 1: the stale preview, refused after the rename moved the revision
 * on while the preview had not expired (`staleCause`); then its control.
 * @param {string} actorId @param {Readonly<{ expired: Project; stale: Project }>} targets
 * @returns {Seen} what the Node holds after the control
 */
const staleRevision = (actorId, { expired, stale }) => {
  const before = seen([stale, expired]);
  asListed(before, [stale, expired]);
  const { control, moved, preview, rename } = staleRefused(actorId, stale);
  const after = {
    receipts: [...before.receipts, rename.receipt.receiptId].toSorted(),
    states: new Map([...before.states, [stale.id, stateOf(moved)]]),
  };
  const now = unchanged(after, {
    command: COMMANDS.stale,
    when: "after the stale preview's confirm",
  });
  staleCause(now, { control, preview, rename, stale });
  return controlled(control, {
    before: after,
    target: moved,
    what: "the stale case's control confirm",
  });
};

/** Blocks the verifier for `ms`. @param {number} ms */
const pause = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Waits until the preview's own expiry has passed plus `MARGIN_MS`; a
 * replayed preview whose expiry has long passed waits nothing.
 * @param {Preview} preview @param {string} what
 */
const pastExpiry = ({ expiresAt }, what) => {
  const wait = Date.parse(expiresAt) + MARGIN_MS - Date.now();
  expect(
    wait <= WAIT_LIMIT_MS,
    `${what} would go out before its expiry at ${expiresAt}, more than ${String(WAIT_LIMIT_MS / 1000)} s away`,
  );
  if (wait > 0) pause(wait);
};

/**
 * Case 2: the expired preview, refused once its expiry passed while the
 * Project kept its revision; then its control.
 * @param {string} actorId @param {Project} expired @param {Seen} before
 */
const expiredPreview = (actorId, expired, before) => {
  const what = "the expired preview";
  const preview = previewOf(expired, {
    actorId,
    commandId: COMMANDS.expired,
    what,
  });
  pastExpiry(preview, `${what}'s confirm`);
  refused(preview, `${what}'s confirm`);
  unchanged(before, {
    command: COMMANDS.expired,
    when: `after ${what}'s confirm`,
  });
  const control = previewOf(expired, {
    actorId,
    commandId: COMMANDS.expiredControl,
    what: "the expired case's control preview",
  });
  expect(
    Date.parse(control.issuedAt) >= Date.parse(preview.expiresAt),
    `the Node's clock read ${control.issuedAt} right after ${what}'s confirm, not at or after its expiry at ${preview.expiresAt}`,
  );
  controlled(control, {
    before,
    target: expired,
    what: "the expired case's control confirm",
  });
};

verify(import.meta.url, () => {
  /** @type {{ actorId: string }} */
  const { actorId } = reply(["context", "show"]);
  const targets = projects();
  const before = staleRevision(actorId, targets);
  expiredPreview(actorId, targets.expired, before);
});
