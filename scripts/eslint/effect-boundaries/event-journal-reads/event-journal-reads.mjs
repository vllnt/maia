import ts from "typescript";

import { fileKey } from "../../source-organization/index.mjs";
import { effectLink, isAllowedCapability } from "../policy/index.mjs";
import {
  isApplicationSource,
  nodesOf,
  reportAt,
  syntaxRule,
} from "../syntax/index.mjs";

/**
 * @typedef {import("../syntax/syntax-rule.mjs").SyntaxInput} SyntaxInput
 * @typedef {import("../syntax/syntax-rule.mjs").Report} Report
 */

/** The journal's two tables, named in SQL. */
const journalTable = /\b(?:domain_events|event_journal_meta)\b/iu;

/** Schema history keeps the tables' DDL and backfills, so migrations are not reads. @param {string} file */
const isSchemaHistory = (file) =>
  file.includes("/storage/migrations/") ||
  file.endsWith("/storage/schema/migrations.ts");

/** @param {ts.Node} node */
const isSqlText = (node) =>
  (ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)) &&
  journalTable.test(node.text);

/** @param {SyntaxInput} input @returns {ReadonlyArray<Report>} */
const inspect = ({ tree }) =>
  nodesOf(tree)
    .filter(isSqlText)
    .map((literal) => reportAt(tree, literal, "eventJournalTable"));

export const eventJournalReads = syntaxRule({
  applies: (source) =>
    isApplicationSource(source) && !isSchemaHistory(fileKey(source)),
  description:
    "Only the events module reads the event journal. The rule reads syntax: it sees a string or template literal that names `domain_events` or `event_journal_meta` in any letter case. It misses a table name built from parts or held in a variable. Migrations, tests and test support are out of scope.",
  exempts: (file, messageId) =>
    isAllowedCapability(file, `event-journal-reads/${messageId}`),
  inspect,
  messages: {
    eventJournalTable: `Read events through the events module (listAggregateEvents, listObservationRecords, readEventJournalSnapshot or the journal reader); only it may name the journal tables (${effectLink("journal")}).`,
  },
  name: "event-journal-reads",
});
