"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { FileCode } from "lucide-react";
import Image from "next/image";

import { SandboxedFrame } from "../../../../html-preview";
import type { AttachedFile, AttachedFileRef, ReadAttachedFile } from "../../..";

const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]";

const FIGURE = "m-0 flex w-full flex-col items-end gap-y-1";

/** A drawing or page on a white canvas in either theme, as a page draws itself. */
const CANVAS =
  "block max-w-full rounded-lg border border-[oklch(var(--shell-composer-border))] bg-white";

/** The file a digest names, once the Node returned it; a new digest starts over. */
const useAttachedFile = (
  read: ReadAttachedFile,
  sha256: string,
): AttachedFile | undefined => {
  const [held, setHeld] = useState<{
    readonly file: AttachedFile;
    readonly sha256: string;
  }>();
  const ask = useEffectEvent((onFile: (file: AttachedFile) => void) => {
    read(sha256, onFile);
  });
  useEffect(() => {
    let current = true;
    ask((file) => {
      if (current) setHeld({ file, sha256 });
    });
    return () => {
      current = false;
    };
  }, [sha256]);
  return held?.sha256 === sha256 ? held.file : undefined;
};

const Caption = ({ name }: { readonly name: string }) => (
  <figcaption className={`${META} flex items-center gap-x-1`}>
    <FileCode aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
    {name}
  </figcaption>
);

/**
 * A file's face: a drawing as an image, which runs no script and loads
 * nothing, and a page in the preview frame with scripts off, never in the
 * app's own document.
 */
const Shown = ({
  file,
  name,
}: {
  readonly file: Extract<AttachedFile, { status: "ready" }>;
  readonly name: string;
}) =>
  file.mediaType === "image/svg+xml" ? (
    <Image
      alt={name}
      className={`${CANVAS} h-auto max-h-[480px] w-auto`}
      height={0}
      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(file.text)}`}
      unoptimized
      width={0}
    />
  ) : (
    <div className={`${CANVAS} w-full overflow-hidden`}>
      <SandboxedFrame
        html={file.text}
        left={
          <p className={`${META} p-2`}>The page tried to leave its preview.</p>
        }
        scripts={false}
        unavailable={
          <p className={`${META} p-2`}>This app shows no page previews.</p>
        }
      />
    </div>
  );

const AttachedFileView = ({
  file: { name, sha256 },
  read,
}: {
  readonly file: AttachedFileRef;
  readonly read: ReadAttachedFile;
}) => {
  const file = useAttachedFile(read, sha256);
  return (
    <figure className={FIGURE}>
      {file === undefined ? (
        <p className={META} role="status">
          Loading…
        </p>
      ) : file.status === "failed" ? (
        <p className={META}>{file.text}</p>
      ) : (
        <Shown file={file} name={name} />
      )}
      <Caption name={name} />
    </figure>
  );
};

/**
 * The pages and drawings a person's message carried, under it: each one
 * shown once the Node returns it, or its name alone where nothing reads it.
 */
export const AttachedFiles = ({
  files,
  read,
}: {
  readonly files?: readonly AttachedFileRef[];
  readonly read?: ReadAttachedFile;
}) =>
  files === undefined ? null : (
    <div className="flex w-full max-w-[var(--shell-bubble-max-w)] flex-col gap-y-2">
      {files.map((file) =>
        read === undefined ? (
          <figure className={FIGURE} key={file.sha256}>
            <Caption name={file.name} />
          </figure>
        ) : (
          <AttachedFileView file={file} key={file.sha256} read={read} />
        ),
      )}
    </div>
  );
