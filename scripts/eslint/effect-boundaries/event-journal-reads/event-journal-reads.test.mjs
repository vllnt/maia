import assert from "node:assert/strict";
import test from "node:test";

import { reportsOf } from "../testing/fixture.mjs";

import { eventJournalReads } from "./event-journal-reads.mjs";

const module = "services/node/src/session/storage/events.ts";

void test("accepts code that reads through the events module", () => {
  const text = `import { listAggregateEvents } from "../../events/index.js";
export const read = (database: Db) =>
  database.prepare("SELECT * FROM command_receipts").all();
`;
  assert.deepEqual(reportsOf(eventJournalReads, module, text), []);
});

void test("rejects a literal that names either journal table", () => {
  const text = `database.prepare("SELECT * FROM domain_events");
database.prepare(\`SELECT 1 FROM event_journal_meta\`);
database.prepare(\`SELECT 1 FROM domain_events WHERE id = \${id} AND a = 1\`);
`;
  assert.deepEqual(reportsOf(eventJournalReads, module, text), [
    "eventJournalTable@1",
    "eventJournalTable@2",
    "eventJournalTable@3",
  ]);
});

void test("matches the table names in any letter case", () => {
  const text = `database.prepare('SELECT * FROM "DOMAIN_EVENTS"');
database.prepare("SELECT * FROM Domain_Events");
database.prepare("SELECT * FROM EVENT_JOURNAL_META");
database.prepare("SELECT * FROM Event_Journal_Meta");
`;
  assert.deepEqual(reportsOf(eventJournalReads, module, text), [
    "eventJournalTable@1",
    "eventJournalTable@2",
    "eventJournalTable@3",
    "eventJournalTable@4",
  ]);
});

void test("does not match a longer name", () => {
  const text = `database.prepare("SELECT 1 FROM domain_events_archive");
`;
  assert.deepEqual(reportsOf(eventJournalReads, module, text), []);
});

void test("covers neither tests nor migrations", () => {
  const text = `database.prepare("SELECT * FROM domain_events");
`;
  assert.deepEqual(
    reportsOf(
      eventJournalReads,
      "services/node/src/session/storage/events.test.ts",
      text,
    ),
    [],
  );
  assert.deepEqual(
    reportsOf(
      eventJournalReads,
      "services/node/src/storage/migrations/v070-v079/v070-v072/v072.ts",
      text,
    ),
    [],
  );
});

void test("admits the allow-listed events module and rejects its copy", () => {
  const text = `database.prepare("SELECT * FROM domain_events");
`;
  assert.deepEqual(
    reportsOf(eventJournalReads, "services/node/src/events/list.ts", text),
    [],
  );
  assert.deepEqual(
    reportsOf(eventJournalReads, "services/node/src/events/other.ts", text),
    ["eventJournalTable@1"],
  );
});
