"use client";

import { cn } from "@vllnt/ui";
import { FileText, X } from "lucide-react";

import { asciiBar } from "../../ascii";
import { CliOnly } from "../../node-flow";

import type { KnowledgeFile } from "./model";
import { ICON_BUTTON, META, NAME, Section } from "./parts";
import {
  knowledgeBytesOf,
  MAX_KNOWLEDGE_BYTES,
  MAX_KNOWLEDGE_FILES,
  sizeOf,
} from "./rules";

/** The set's use: an ASCII meter, the file count and the bytes against 16 MB. */
const Usage = ({ files }: { readonly files: readonly KnowledgeFile[] }) => {
  const bytes = knowledgeBytesOf(files);
  return (
    <p className={cn(META, "flex items-center gap-x-2 tabular-nums")}>
      <span aria-hidden="true" className="font-mono">
        {asciiBar(bytes / MAX_KNOWLEDGE_BYTES, 10)}
      </span>
      {`${String(files.length)} of ${String(MAX_KNOWLEDGE_FILES)} files · ${sizeOf(bytes)} of ${sizeOf(MAX_KNOWLEDGE_BYTES)}`}
    </p>
  );
};

/** A file row; Remove asks the Node for a preview, and its dialog asks before the file leaves the set. */
const FileRow = ({
  file,
  onRemove,
}: {
  readonly file: KnowledgeFile;
  readonly onRemove: (path: string) => void;
}) => (
  <li className="group flex h-9 items-center [@media(pointer:coarse)]:min-h-11 gap-x-2 rounded-[var(--shell-rail-row-radius)] px-1 hover:bg-[oklch(var(--shell-row-hover))]">
    <FileText
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
      strokeWidth={1.5}
    />
    <span className={cn(NAME, "min-w-0 flex-1")} title={file.path}>
      {file.path}
    </span>
    <span className={cn(META, "shrink-0 tabular-nums")}>
      {sizeOf(file.bytes)}
    </span>
    <button
      aria-label={`Remove ${file.path}…`}
      className={ICON_BUTTON}
      onClick={() => {
        onRemove(file.path);
      }}
      type="button"
    >
      <X aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
    </button>
  </li>
);

/**
 * The Project's knowledge files as the Node lists them: each path with its
 * size and a remove button, and the set's use. Adding files is not in the
 * browser yet, so the section names the CLI line that does it.
 */
export const KnowledgeSection = ({
  files,
  onRemove,
  projectId,
}: {
  readonly files: readonly KnowledgeFile[];
  readonly onRemove: (path: string) => void;
  readonly projectId: string;
}) => {
  return (
    <Section id="project-knowledge" title="Knowledge files">
      <Usage files={files} />
      {files.length === 0 ? (
        <p className={META}>No knowledge files yet.</p>
      ) : (
        <ul className="flex flex-col">
          {files.map((file) => (
            <FileRow file={file} key={file.path} onRemove={onRemove} />
          ))}
        </ul>
      )}
      <CliOnly
        command={`maia project knowledge add ${projectId} <path>…`}
        missing="Adding files is not in the browser yet."
      />
    </Section>
  );
};
