"use client";

import { useState } from "react";

import {
  PROJECT_PAGE_HOME_SLUG,
  type ProjectPageSummary,
} from "@maiaos/protocol";
import { cn } from "@vllnt/ui";

import { META_TEXT, PAD_X } from "../../dock";
import { SkeletonRows } from "../../onboarding";
import { ActionButton, Notice } from "../../settings";
import { PageForm } from "../model";
import {
  archivedPagesOf,
  dropOf,
  pageChoicesOf,
  type PagesRead,
  type PageWriter,
  slugFor,
  stepOf,
} from "../model";
import { usePageReader } from "../model";

import { OpenPage, ReadFailure, type RunChange } from "./open-page";
import type { HomeShared } from "./page";
import { PageTabs } from "./tabs";

/** The page the person archived last, so they can take it back. */
type Archived = {
  readonly pageId: string;
  /** The revision the archive made: Undo restores the one before it. */
  readonly revision: string;
  readonly slug: string;
  readonly title: string;
};

/** The revision before `revision`: what Undo and the archived list restore. */
const before = (revision: string) => String(BigInt(revision) - 1n);

/** A refusal or a lost answer, in the Node's words, with a way to dismiss it. */
const WriteNotice = ({ writer }: { readonly writer: PageWriter }) => {
  const { reset, state } = writer;
  return state.status === "failed" ? (
    <div className={cn(PAD_X, "space-y-2 pt-3")}>
      <Notice live>{state.text}</Notice>
      <ActionButton onClick={reset}>Dismiss</ActionButton>
    </div>
  ) : null;
};

const UndoBar = ({
  archived,
  onUndo,
}: {
  readonly archived: Archived;
  readonly onUndo: () => void;
}) => (
  <div
    className={cn(
      PAD_X,
      META_TEXT,
      "flex items-center justify-between gap-x-2 border-b border-[oklch(var(--shell-divider))] py-2",
    )}
    role="status"
  >
    <span className="min-w-0 truncate">{`Archived ${archived.title}.`}</span>
    <ActionButton onClick={onUndo}>Undo</ActionButton>
  </div>
);

/**
 * The pages the person saw first carry no dot; a page added later does
 * until the person opens it.
 */
const useSeen = (listed: PagesRead) => {
  const [seen, setSeen] = useState<ReadonlySet<string>>();
  if (listed.status === "ready" && seen === undefined)
    setSeen(new Set(listed.pages.map(({ id }) => id)));
  return {
    freshOf: (pages: readonly ProjectPageSummary[], openId: string) =>
      new Set(
        pages
          .filter(({ id }) => seen?.has(id) === false && id !== openId)
          .map(({ id }) => id),
      ),
    markSeen: (pageId: string) => {
      setSeen((known) => new Set([...(known ?? []), pageId]));
    },
  };
};

/** What the Home holds between renders: its forms, the page to undo, and the reads and writes it shares. */
const useHome = (projectId: string, onOpenSlug: (slug?: string) => void) => {
  const reader = usePageReader();
  const listed = reader.usePages(projectId);
  const writer = reader.useWriter(projectId);
  const [form, setForm] = useState<"create" | "rename">();
  const [archived, setArchived] = useState<Archived>();
  const seen = useSeen(listed);
  const all = listed.status === "ready" ? listed.pages : [];
  const run: RunChange = (change, after) => {
    writer.run(change, (changed) => {
      if (listed.status === "ready") listed.refresh?.();
      after?.(changed);
    });
  };
  const open = (page: ProjectPageSummary) => {
    seen.markSeen(page.id);
    setForm(undefined);
    setArchived(undefined);
    writer.reset();
    onOpenSlug(page.slug === PROJECT_PAGE_HOME_SLUG ? undefined : page.slug);
  };
  return {
    all,
    archived,
    form,
    listed,
    open,
    pages: pageChoicesOf(all),
    run,
    seen,
    setArchived,
    setForm,
    writer,
  };
};

type Home = ReturnType<typeof useHome>;

/** Archives a page and opens the Home, with Undo for it. */
const archiveOf =
  ({ run, setArchived }: Home, onOpenSlug: (slug?: string) => void) =>
  (page: ProjectPageSummary) => {
    const { id, revision, slug, title } = page;
    run({ kind: "archive", pageId: id, revision }, (changed) => {
      const made = changed.page?.revision ?? revision;
      setArchived({ pageId: id, revision: made, slug, title });
      onOpenSlug();
    });
  };

/** Brings an archived page back to its last revision before the archive, and opens it. */
const restoreOf =
  ({ open, run }: Home) =>
  (page: ProjectPageSummary) => {
    const { id, revision } = page;
    const change = { kind: "restore", pageId: id, revision } as const;
    run({ ...change, toRevision: before(revision) }, () => {
      open(page);
    });
  };

/** The page tabs, or why Maia has no list of the Project's pages. */
const Tabs = ({
  home,
  openId,
}: {
  readonly home: Home;
  readonly openId: string;
}) => {
  const { all, listed, open, pages, run, seen, setForm, writer } = home;
  if (listed.status === "failed")
    return (
      <ReadFailure
        text={`Maia could not list the Project's pages. ${listed.text}`}
        {...(listed.retry === undefined ? {} : { retry: listed.retry })}
      />
    );
  if (listed.status !== "ready") return null;
  const move = (
    pageId: string,
    place?: { after: string } | { before: string },
  ) => {
    if (place !== undefined) run({ kind: "move", pageId, place });
  };
  return (
    <PageTabs
      archived={archivedPagesOf(all)}
      fresh={seen.freshOf(pages, openId)}
      offered={writer.offered}
      onAdd={() => {
        writer.reset();
        setForm("create");
      }}
      onDrop={(pageId, targetId) => {
        move(pageId, dropOf(pages, pageId, targetId));
      }}
      onOpen={open}
      onRestore={restoreOf(home)}
      onStep={(pageId, direction) => {
        move(pageId, stepOf(pages, pageId, direction));
      }}
      open={openId}
      pages={pages}
    />
  );
};

/** The new page form: its slug comes from its title, and the new page opens once made. */
const CreatePage = ({
  home,
  onOpenSlug,
}: {
  readonly home: Home;
  readonly onOpenSlug: (slug?: string) => void;
}) => {
  const { all, run, seen, setForm, writer } = home;
  const taken = all.map(({ slug }) => slug);
  return (
    <PageForm
      busy={writer.state.status === "running"}
      label="New page"
      onCancel={() => {
        writer.reset();
        setForm(undefined);
      }}
      onSave={({ purpose, title }) => {
        const slug = slugFor(title, taken);
        run({ kind: "create", purpose, slug, title }, ({ page }) => {
          if (page !== undefined) {
            seen.markSeen(page.id);
            onOpenSlug(page.slug);
          }
          setForm(undefined);
        });
      }}
      saveLabel="Add page"
    />
  );
};

export type ProjectHomeProps = HomeShared & {
  /** Opens a page by its slug, or the Home without one: the frame keeps it in the address (`?page=`). */
  readonly onOpenSlug: (slug?: string) => void;
  /** The open page's slug, from the address; absent or unknown opens the Home. */
  readonly openSlug?: string;
  readonly projectId: string;
};

/** One Project's Home: its forms, Undo and the pages seen so far belong to that Project alone. */
const HomeOf = ({
  onOpenSlug,
  openSlug,
  projectId,
  ...shared
}: ProjectHomeProps) => {
  const home = useHome(projectId, onOpenSlug);
  const { archived, form, listed, pages, run, setArchived, setForm, writer } =
    home;
  const target =
    openSlug === PROJECT_PAGE_HOME_SLUG
      ? undefined
      : pages.find(({ slug }) => slug === openSlug);
  const homeId = pages.find(({ slug }) => slug === PROJECT_PAGE_HOME_SLUG)?.id;
  const undo = (page: Archived) => {
    const change = { kind: "restore", pageId: page.pageId } as const;
    const restore = {
      revision: page.revision,
      toRevision: before(page.revision),
    };
    run({ ...change, ...restore }, () => {
      setArchived(undefined);
      onOpenSlug(page.slug);
    });
  };
  return (
    <div className="h-full min-h-0 overflow-y-auto overscroll-contain pb-3">
      <Tabs home={home} openId={target?.id ?? homeId ?? projectId} />
      {archived === undefined ? null : (
        <UndoBar
          archived={archived}
          onUndo={() => {
            undo(archived);
          }}
        />
      )}
      {form === "rename" ? null : <WriteNotice writer={writer} />}
      {form === "create" ? (
        <CreatePage home={home} onOpenSlug={onOpenSlug} />
      ) : null}
      {openSlug !== undefined && listed.status === "loading" ? (
        <SkeletonRows />
      ) : (
        <OpenPage
          key={target?.id ?? "home"}
          onArchive={archiveOf(home, onOpenSlug)}
          pages={pages}
          projectId={projectId}
          renaming={form === "rename"}
          run={run}
          setRenaming={(renaming) => {
            setForm(renaming ? "rename" : undefined);
          }}
          writer={writer}
          {...(target === undefined ? { shared } : { pageId: target.id })}
        />
      )}
    </div>
  );
};

/**
 * A Project's Home tab: its own row of page tabs (the Home first, then the
 * pages people and agents added, in order), then the open page. The Home
 * shows its blocks with the panel's Session list and goals line in place of
 * its Sessions and goals blocks. A person adds a page with `+`, renames,
 * moves and archives it from its header (with Undo), drags or Alt+Arrow
 * moves its tab, and restores an older revision from its History. Every
 * read follows the Node's changes, so a page an agent adds appears at once,
 * with a dot until opened. Another Project gets a Home of its own: nothing
 * the person did on one Project's Home shows on the next.
 */
export const ProjectHome = (props: ProjectHomeProps) => (
  <HomeOf key={props.projectId} {...props} />
);
