"use client";

import { Download } from "lucide-react";

import { csvText } from "./csv";

import { ActionButton } from "..";

/** The browser's save dialog for a text file; the one place this page touches the DOM to export. */
const download = (filename: string, text: string): void => {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/csv;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
};

/** Saves rows as a CSV file, then tells the page, which may record the export. */
export const ExportButton = ({
  filename,
  onExport,
  rows,
}: {
  readonly filename: string;
  readonly onExport?: () => void;
  readonly rows: readonly (readonly string[])[];
}) => (
  <ActionButton
    onClick={() => {
      download(filename, csvText(rows));
      onExport?.();
    }}
  >
    <Download aria-hidden="true" className="size-3.5" />
    Export CSV
  </ActionButton>
);
