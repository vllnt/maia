import {
  MAX_HELD_RECORDS,
  type RecordsState,
  type RecordsSurface,
  runtimeRequest,
} from "@maiaos/client-core/records";
import type { ReactNode } from "react";

import { useHost } from "../host/index.js";

import { FaultNotice, Loading, Reloaded, Truncated } from "./notice.js";

/** The state of a view that has records. */
export type AvailableRecords<TRecord> = Extract<
  RecordsState<TRecord>,
  { readonly capability: "available" }
>;

/** What the panel needs to show one view's state. */
export type RecordsPanelProps<TRecord> = {
  /** Renders the records of an available view, or its empty state. */
  readonly children: (state: AvailableRecords<TRecord>) => ReactNode;
  /** What the list holds, in plural: `agents`. */
  readonly label: string;
  readonly state: RecordsState<TRecord>;
  readonly surface: RecordsSurface;
};

/**
 * Maps every state of a records view to what the screen shows. An `available`
 * view alone reaches `children`, so a Node that lacks the read, a refused
 * read and a Node that does not answer never show records.
 */
export const RecordsPanel = <TRecord,>({
  children,
  label,
  state,
  surface,
}: RecordsPanelProps<TRecord>) => {
  const { references } = useHost();
  if (state.capability === "loading") return <Loading what={label} />;
  if (state.capability !== "available")
    return (
      <FaultNotice
        fault={state.capability}
        unavailable={runtimeRequest(surface, references[surface]).text}
      />
    );
  return (
    <div aria-busy={state.refreshing}>
      {state.reloaded === true && state.reloadReason !== undefined && (
        <Reloaded reason={state.reloadReason} />
      )}
      {state.truncated ? (
        <Truncated label={label} limit={MAX_HELD_RECORDS} />
      ) : null}
      {children(state)}
    </div>
  );
};
