"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@vllnt/ui";

import {
  formatInstant,
  type RollbackFlow,
  type RollbackPreview,
} from "../../updater";

/** The preview a dialog shows, while the flow waits for the person or for the Node's receipt. */
export const previewOf = (flow: RollbackFlow): RollbackPreview | undefined =>
  flow.step === "review" || flow.step === "confirming"
    ? flow.preview
    : undefined;

/**
 * The confirmation of a rollback: the preview the Node gave, named in full
 * (the Node, the version the rollback leaves and when the confirmation
 * expires), then Cancel and the confirming button. The confirming press does
 * not close the dialog: it stays open, with both buttons off, until the Node
 * answers, and then the page shows the receipt or the Node's words.
 */
export const RollbackDialog = ({
  flow,
  onCancel,
  onConfirm,
}: {
  readonly flow: RollbackFlow;
  readonly onCancel: () => void;
  readonly onConfirm: (preview: RollbackPreview) => void;
}) => {
  const preview = previewOf(flow);
  const confirming = flow.step === "confirming";
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open && !confirming) onCancel();
      }}
      open={preview !== undefined}
    >
      {preview === undefined ? null : (
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Roll back {preview.node}?</AlertDialogTitle>
            <AlertDialogDescription>
              This asks the Node to roll {preview.node} back from {preview.from}
              . The Node records the request and the updater carries it out on
              its next run.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <DataList density="compact">
            <DataListItem>
              <DataListLabel>Node</DataListLabel>
              <DataListValue>{preview.node}</DataListValue>
            </DataListItem>
            <DataListItem>
              <DataListLabel>From version</DataListLabel>
              <DataListValue data-testid="rollback-from">
                {preview.from}
              </DataListValue>
            </DataListItem>
            <DataListItem>
              <DataListLabel>Confirm before</DataListLabel>
              <DataListValue data-testid="rollback-expiry">
                <time dateTime={preview.validUntil}>
                  {formatInstant(preview.validUntil)}
                </time>
              </DataListValue>
            </DataListItem>
          </DataList>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirming}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={confirming}
              onClick={(event) => {
                event.preventDefault();
                onConfirm(preview);
              }}
            >
              {confirming ? "Rolling back…" : `Roll back ${preview.node}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
};
