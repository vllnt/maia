import { expect, read, verify } from "../verify.mjs";

/**
 * The audit trail of a first hour of changes, read back from the Node's own
 * records: each change has one receipt and no more (`receipt.list`), naming
 * its operation, actor and target (`receipt.get`); the target holds the
 * state the last receipt left; the events run in order with no gap in their
 * sequences (`events.read`, `session.events.list`); and every receipt
 * comes from the Node's setup or the story's changes, none from a read.
 *
 * The Project's receipts point at journal positions that `events.read`
 * does not show: its public events cover Sessions alone. Their order is
 * checked against the other receipts instead.
 *
 * @typedef {Readonly<{ id: string; type: string }>} Target
 * @typedef {Readonly<{ commandId: string; createdAt: string; method: string; receiptId: string; target: Target }>} Listed
 * @typedef {Listed & Readonly<{ actorId?: unknown; aggregateRevision: string; eventCursor: string }>} Receipt
 * @typedef {Readonly<{ kind: string; seq: string; subject: Readonly<{ id: string; seq: string; type: string }> }>} JournalEvent
 * @typedef {Readonly<{ commandId?: string; eventType: string; globalCursor: string; sessionCursor: string }>} SessionEvent
 */

/**
 * The receipts a set-up Node may hold after the story: `maia setup --yes`
 * (and `integration.apply.<harness>`), the changes, and the start, first
 * message and worktree of the new Session. A read is never among them.
 */
const EXPLAINED = new Set([
  "connection.create",
  "connection.grant.set.confirm",
  "execution.worktree.create",
  "project.archive.confirm",
  "project.create.confirm",
  "project.register",
  "project.restore.confirm",
  "session.create",
  "session.start",
  "session.stop",
  "turn.send",
]);

const PAGE = 32;
const JOURNAL_PAGE = 100;

/**
 * A reply in the shape the caller names.
 * @template T @param {ReadonlyArray<string>} arguments_ @returns {T}
 */
const reply = (arguments_) =>
  /** @type {T} */ (/** @type {unknown} */ (read(...arguments_)));

/**
 * Every receipt: a fresh Node's fit one page, so a second page fails.
 * @returns {ReadonlyArray<Listed>}
 */
const allReceipts = () => {
  /** @type {{ items: ReadonlyArray<Listed>; nextCursor?: string }} */
  const listed = reply(["receipt", "list", "--limit", String(PAGE)]);
  expect(
    listed.nextCursor === undefined,
    "the Node holds more receipts than the verifier reads",
  );
  return listed.items;
};

/**
 * The one receipt of a change, as `receipt.get` shows it: its operation,
 * actor and target, the same target the list named.
 * @param {ReadonlyArray<Listed>} receipts @param {readonly [string, string]} change
 * @returns {Receipt}
 */
const receiptOf = (receipts, [method, type]) => {
  const matching = receipts.filter((receipt) => receipt.method === method);
  expect(
    matching.length === 1,
    `${String(matching.length)} ${method} receipts, not one`,
  );
  const [listed] = /** @type {[Listed]} */ (matching);
  /** @type {{ receipt: Receipt }} */
  const { receipt } = reply(["receipt", "show", listed.commandId]);
  expect(
    receipt.method === method,
    `${listed.commandId} names ${receipt.method}`,
  );
  expect(
    typeof receipt.actorId === "string" && receipt.actorId !== "",
    `the ${method} receipt names no actor`,
  );
  expect(
    receipt.target.type === type &&
      receipt.target.id === listed.target.id &&
      receipt.target.type === listed.target.type,
    `the ${method} receipt targets ${receipt.target.type} ${receipt.target.id}, not the ${type} its list entry names`,
  );
  return receipt;
};

/** The revision after a receipt's. @param {Receipt} receipt */
const next = ({ aggregateRevision }) => String(Number(aggregateRevision) + 1);

/**
 * One Project's create, archive and restore receipts name it at revisions
 * one after another, and it now holds the restore's revision, unarchived.
 * @param {readonly [Receipt, Receipt, Receipt]} receipts
 */
const projectTrail = ([created, archived, restored]) => {
  const ids = new Set([created, archived, restored].map((r) => r.target.id));
  expect(ids.size === 1, "the project receipts name different targets");
  expect(
    archived.aggregateRevision === next(created) &&
      restored.aggregateRevision === next(archived),
    "the project receipts are not one revision apart",
  );
  /** @type {{ project: { archivedAt?: string; revision: string } }} */
  const { project } = reply(["project", "show", created.target.id]);
  expect(project.archivedAt === undefined, `${created.target.id} is archived`);
  expect(
    project.revision === restored.aggregateRevision,
    `${created.target.id} is at revision ${project.revision}, not the restore's ${restored.aggregateRevision}`,
  );
};

/**
 * Every event of a Session, on one page.
 * @param {string} id @returns {ReadonlyArray<SessionEvent>}
 */
const sessionEventsOf = (id) => {
  /** @type {{ headSessionCursor: string; items: ReadonlyArray<SessionEvent> }} */
  const listed = reply([
    "session",
    "events",
    "list",
    "--session",
    id,
    "--limit",
    String(PAGE),
  ]);
  expect(
    (listed.items.at(-1)?.sessionCursor ?? "0") === listed.headSessionCursor,
    `${id}'s event list ends before its head ${listed.headSessionCursor}`,
  );
  return listed.items;
};

/**
 * Cursors that run 1, 2, 3 and so on, with no gap.
 * @param {ReadonlyArray<string>} cursors @param {string} what
 */
const noGap = (cursors, what) => {
  const gap = cursors.findIndex(
    (cursor, index) => Number(cursor) !== index + 1,
  );
  expect(
    gap === -1,
    `${what} has a gap: ${cursors[gap - 1] ?? "the start"} then ${cursors[gap] ?? ""}`,
  );
};

/** @param {ReadonlyArray<string>} cursors @param {string} what */
const rising = (cursors, what) => {
  expect(
    cursors.every(
      (cursor, index) =>
        index === 0 || Number(cursor) > Number(cursors[index - 1]),
    ),
    `${what} is out of order`,
  );
};

/**
 * A Session's events run with no gap, and each receipt points at the event
 * its command wrote.
 * @param {string} id @param {ReadonlyArray<readonly [Receipt, string]>} written
 */
const sessionEvents = (id, written) => {
  const events = sessionEventsOf(id);
  noGap(
    events.map(({ sessionCursor }) => sessionCursor),
    `${id}'s event list`,
  );
  rising(
    events.map(({ globalCursor }) => globalCursor),
    `${id}'s event list`,
  );
  written.forEach(([{ commandId, eventCursor }, type]) => {
    expect(
      events.some(
        (event) =>
          event.eventType === type &&
          event.commandId === commandId &&
          event.globalCursor === eventCursor,
      ),
      `no ${type} event of ${commandId} at the receipt's cursor ${eventCursor}`,
    );
  });
};

/**
 * A Session's create and stop receipts name it, the Node holds it stopped
 * at the stop's revision, and its events agree.
 * @param {readonly [Receipt, Receipt]} receipts @returns {string} the Session
 */
const sessionTrail = ([created, stopped]) => {
  const { id } = created.target;
  expect(
    stopped.target.id === id,
    "the session receipts name different targets",
  );
  /** @type {{ session: { revision: string; state: string } }} */
  const { session } = reply(["session", "show", id]);
  expect(session.state === "stopped", `${id} is ${session.state}`);
  expect(
    session.revision === stopped.aggregateRevision,
    `${id} is at revision ${session.revision}, not the stop's ${stopped.aggregateRevision}`,
  );
  sessionEvents(id, [
    [created, "session.created"],
    [stopped, "session.stopped"],
  ]);
  return id;
};

/**
 * The Node's journal from its first event, on one page.
 * @returns {ReadonlyArray<JournalEvent>}
 */
const journal = () => {
  /** @type {{ events: ReadonlyArray<JournalEvent>; oldest: string }} */
  const read_ = reply(["events", "read", "--limit", String(JOURNAL_PAGE)]);
  expect(read_.oldest === "1", `the journal starts at ${read_.oldest}, not 1`);
  expect(
    read_.events.length < JOURNAL_PAGE,
    "the journal holds more events than the verifier reads",
  );
  return read_.events;
};

/**
 * The journal runs in order, each subject's sequence has no gap, and the
 * Session's activity is in it.
 * @param {string} session
 */
const journalTrail = (session) => {
  const events = journal();
  rising(
    events.map(({ seq }) => seq),
    "the journal",
  );
  /** @type {Map<string, string[]>} */
  const subjects = new Map();
  events.forEach(({ subject }) => {
    const key = `${subject.type} ${subject.id}`;
    subjects.set(key, [...(subjects.get(key) ?? []), subject.seq]);
  });
  subjects.forEach((seqs, key) => {
    noGap(seqs, `the journal of ${key}`);
  });
  expect(
    subjects.has(`session-activity ${session}`),
    `the journal holds no activity of ${session}`,
  );
};

/** The receipts' IDs in list order. @param {ReadonlyArray<Listed>} receipts */
const idsOf = (receipts) =>
  receipts.map(({ receiptId }) => receiptId).join(",");

/**
 * The local person, the actor the CLI acts for (`context.show`), made
 * every change, and the receipts point at journal positions in the order
 * the story made the changes.
 * @param {ReadonlyArray<Receipt>} receipts in the story's order
 */
const localPersonInOrder = (receipts) => {
  const actors = [...new Set(receipts.map(({ actorId }) => actorId))];
  expect(actors.length === 1, "the receipts name different actors");
  /** @type {{ actorId: string }} */
  const { actorId } = reply(["context", "show"]);
  expect(
    actorId.startsWith("actor_") && actors[0] === actorId,
    `the receipts name ${String(actors[0])}, not the local person's ${actorId}`,
  );
  rising(
    receipts.map(({ eventCursor }) => eventCursor),
    "the receipts' event cursors",
  );
};

/**
 * Setup or a change explains every receipt, and the reads since `before`
 * added none.
 * @param {ReadonlyArray<Listed>} before
 */
const readsWroteNothing = (before) => {
  const unexplained = before.filter(
    ({ method }) =>
      !EXPLAINED.has(method) && !method.startsWith("integration.apply."),
  );
  expect(
    unexplained.length === 0,
    `a receipt no change of the story explains: ${unexplained.map(({ method }) => method).join(", ")}`,
  );
  const after = allReceipts();
  expect(
    idsOf(after) === idsOf(before),
    `the reads changed the receipts: ${String(before.length)} before, ${String(after.length)} after`,
  );
};

verify(import.meta.url, () => {
  const before = allReceipts();
  const [created, sessionCreated, sessionStopped, archived, restored] = [
    receiptOf(before, ["project.create.confirm", "project"]),
    receiptOf(before, ["session.create", "session"]),
    receiptOf(before, ["session.stop", "session"]),
    receiptOf(before, ["project.archive.confirm", "project"]),
    receiptOf(before, ["project.restore.confirm", "project"]),
  ];
  localPersonInOrder([
    created,
    sessionCreated,
    sessionStopped,
    archived,
    restored,
  ]);
  projectTrail([created, archived, restored]);
  journalTrail(sessionTrail([sessionCreated, sessionStopped]));
  readsWroteNothing(before);
});
