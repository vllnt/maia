"use client";

import { useState } from "react";

import type { AccessRecords } from "../access";
import { ExportButton } from "../report";

import { EventsBlock } from "./events-block";
import { FilterBar } from "./filters";
import type { AuditEvent } from "./model";
import { ReceiptSheet } from "./receipt";
import {
  afterExport,
  emptyActionOf,
  eventRows,
  filterEvents,
  NO_FILTERS,
  pageOf,
  relaxed,
} from "./view";

import { Notice } from "..";

type Selected = { readonly event: AuditEvent; readonly open: boolean };

const SCOPE_NOTE =
  "You are an owner, so you read every event. Someone without the audit permission reads only the history of objects they can open.";

type AuditProps = {
  readonly events: readonly AuditEvent[];
  readonly records: AccessRecords;
};

/** The export of the matching events, which the log itself records. */
const AuditExport = ({
  events,
  matching,
  onExported,
  records: { members, now, projects, viewerId },
}: AuditProps & {
  readonly matching: readonly AuditEvent[];
  readonly onExported: (next: ReturnType<typeof afterExport>) => void;
}) => (
  <div className="flex justify-end">
    <ExportButton
      filename="audit-log.csv"
      onExport={() => {
        onExported(
          afterExport({
            actorId: viewerId,
            events,
            matching: matching.length,
            now,
          }),
        );
      }}
      rows={eventRows(matching, members, projects)}
    />
  </div>
);

/** Audit log of a Workspace: every operation with its actor, filters, an export and a receipt per row. */
export const AuditSection = ({ events: initial, records }: AuditProps) => {
  const { members, now, projects } = records;
  const [events, setEvents] = useState(initial);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [pages, setPages] = useState(1);
  const [selected, setSelected] = useState<Selected>();
  const [notice, setNotice] = useState<string>();
  const matching = filterEvents(events, filters, now);
  const { remaining, rows } = pageOf(matching, pages);
  const emptyAction = emptyActionOf(filters);
  return (
    <>
      <Notice>{SCOPE_NOTE}</Notice>
      <FilterBar
        events={events}
        filters={filters}
        members={members}
        onChange={(next) => {
          setFilters(next);
          setPages(1);
        }}
        projects={projects}
      />
      {notice === undefined ? null : <Notice live>{notice}</Notice>}
      <EventsBlock
        members={members}
        now={now}
        onEmptyAction={() => {
          setFilters(relaxed(filters));
        }}
        onLoadOlder={() => {
          setPages(pages + 1);
        }}
        onOpen={(event) => {
          setSelected({ event, open: true });
        }}
        remaining={remaining}
        rows={rows}
        total={matching.length}
        {...(emptyAction === undefined ? {} : { emptyAction })}
      />
      <AuditExport
        events={events}
        matching={matching}
        onExported={(next) => {
          setEvents(next.events);
          setNotice(next.notice);
        }}
        records={records}
      />
      {selected === undefined ? null : (
        <ReceiptSheet
          event={selected.event}
          members={members}
          onOpenChange={(open) => {
            setSelected({ ...selected, open });
          }}
          open={selected.open}
        />
      )}
    </>
  );
};
