import type { SkillsSyncShowResult } from "@maiaos/sdk";

import { Meta, type MetaItem } from "../../../screens/index.js";

import {
  type PinnedFile,
  shortCommit,
  shortDigest,
  type SkillRow,
  skillRows,
  standingText,
  STATE_TEXT,
} from "./drift.js";

const digestOrNone = (digest: string | undefined): string =>
  digest === undefined ? "None" : shortDigest(digest);

const PinnedFiles = ({ files }: { readonly files: readonly PinnedFile[] }) =>
  files.length === 0 ? null : (
    <details className="skill-files">
      <summary>
        {String(files.length)} pinned {files.length === 1 ? "file" : "files"}
      </summary>
      <ul>
        {files.map(({ digest, path }) => (
          <li key={path}>
            <code>{path}</code> <span>{shortDigest(digest)}</span>
          </li>
        ))}
      </ul>
    </details>
  );

const SkillItem = ({ row }: { readonly row: SkillRow }) => {
  const { detail, label } = STATE_TEXT[row.state];
  return (
    <li data-state={row.state}>
      <h3 className="skill-name">{row.name}</h3>
      <p>
        <strong className="skill-state">{label}.</strong> {detail}
      </p>
      <Meta
        items={[
          ["Pinned", digestOrNone(row.pinnedDigest)],
          ["On this Node", digestOrNone(row.localDigest)],
        ]}
      />
      <PinnedFiles files={row.files} />
    </li>
  );
};

const pinFacts = ({
  pin,
  revision,
}: SkillsSyncShowResult): readonly MetaItem[] =>
  pin === undefined
    ? []
    : [
        ["Set", shortDigest(pin.digest)],
        ["Source commit", shortCommit(pin.source.commit)],
        ["Revision", revision],
      ];

/**
 * A Workspace's pinned set as the Node reports it: the set, its source commit,
 * each skill with the files its pin holds, and how this Node's folder stands
 * against it. The screen words a tampered pin and every drifted skill, never
 * by color alone.
 */
export const SkillsView = ({
  shown,
}: {
  readonly shown: SkillsSyncShowResult;
}) => {
  const rows = skillRows(shown);
  const facts = pinFacts(shown);
  return (
    <section aria-labelledby="skills-set-title" className="skills-set">
      <h2 id="skills-set-title">Skills of {shown.workspace}</h2>
      {facts.length === 0 ? null : <Meta items={facts} />}
      {shown.tampered ? (
        <div className="notice" data-state="tampered" role="status">
          <p className="notice-title">The recorded pin does not hold</p>
          <p>
            It no longer matches its own digests, so this Node does not build on
            it. Every skill reads as added.
          </p>
        </div>
      ) : null}
      <p className="skills-standing" data-standing={shown.state}>
        {standingText(shown, rows)}
      </p>
      {rows.length === 0 ? null : (
        <ul aria-label="Skills" className="records skill-list">
          {rows.map((row) => (
            <SkillItem key={row.name} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
};
