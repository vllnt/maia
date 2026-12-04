/**
 * Project Pages (PROJECT-PAGES P3): `project_pages` holds each Page's
 * identity, order and the revision it stands at; `project_page_revisions`
 * keeps every revision whole, never updated or deleted, with who made it. Every Project
 * that exists gets its Home at revision 1, written by the Node, in the same
 * layout a new Project starts with (`project-page/home.ts`; a test keeps the
 * two equal).
 */
export const migrationOneHundredTwentyFourSql = `
CREATE TABLE project_pages (
  page_id TEXT PRIMARY KEY NOT NULL CHECK (length(page_id) BETWEEN 1 AND 128),
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
  slug TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 48),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 128),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  state TEXT NOT NULL CHECK (state IN ('active', 'archived')),
  block_revisions_json TEXT NOT NULL CHECK (json_valid(block_revisions_json)),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, slug),
  CHECK (slug <> 'home' OR state = 'active')
) STRICT;

CREATE TABLE project_page_revisions (
  page_id TEXT NOT NULL REFERENCES project_pages(page_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  operation TEXT NOT NULL CHECK (operation IN (
    'project.create', 'project.page.archive', 'project.page.create',
    'project.page.patch', 'project.page.restore'
  )),
  command_id TEXT,
  actor_json TEXT NOT NULL CHECK (json_valid(actor_json)),
  block_ids_json TEXT NOT NULL CHECK (json_valid(block_ids_json)),
  diff_summary TEXT NOT NULL CHECK (length(diff_summary) BETWEEN 1 AND 1024),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (page_id, revision)
) STRICT;

CREATE TRIGGER project_page_revisions_no_update
BEFORE UPDATE ON project_page_revisions
BEGIN
  SELECT RAISE(ABORT, 'project page revisions are append-only');
END;

CREATE TRIGGER project_page_revisions_no_delete
BEFORE DELETE ON project_page_revisions
BEGIN
  SELECT RAISE(ABORT, 'project page revisions are append-only');
END;

INSERT INTO project_pages(page_id, project_id, slug, position, revision,
  state, block_revisions_json, created_at)
SELECT 'page_home_' || project_id, project_id, 'home', 0, 1, 'active',
  '{"blk_about":"1","blk_inbox":"1","blk_sessions":"1","blk_goal":"1","blk_routines":"1","blk_pull_requests":"1"}',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM projects ORDER BY project_id;

INSERT INTO project_page_revisions(page_id, revision, operation, command_id,
  actor_json, block_ids_json, diff_summary, snapshot_json, recorded_at)
SELECT page_id, 1, 'project.create', NULL,
  '{"principal":{"id":"node","kind":"node"}}',
  '["blk_about","blk_inbox","blk_sessions","blk_goal","blk_routines","blk_pull_requests"]',
  'created with 6 blocks',
  '{"blocks":[{"body":{"text":"Say in a few sentences what this Project is for and what done looks like."},"id":"blk_about","keeper":"node","purpose":"What this Project is for.","revision":"1","type":"markdown"},{"body":{"operation":"inbox.list","view":"inbox"},"id":"blk_inbox","keeper":"node","purpose":"What waits for an answer from a person.","revision":"1","type":"live"},{"body":{"operation":"session.list","view":"sessions"},"id":"blk_sessions","keeper":"node","purpose":"The Sessions at work in this Project.","revision":"1","type":"live"},{"body":{"operation":"goal.show","view":"goal"},"id":"blk_goal","keeper":"node","purpose":"The goal and how close it is to done.","revision":"1","type":"live"},{"body":{"operation":"routine.list","view":"routines"},"id":"blk_routines","keeper":"node","purpose":"What runs on a schedule, its next run and last result.","revision":"1","type":"live"},{"body":{"operation":"pr.status","view":"pull-requests"},"id":"blk_pull_requests","keeper":"node","purpose":"Open pull requests and their checks.","revision":"1","type":"live"}],"purpose":"The Project at a glance: what it is for and what happens now.","state":"active","structureRevision":"1","title":"Home"}',
  created_at
FROM project_pages ORDER BY page_id;

INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
SELECT 'project_page', page_id, 1 FROM project_pages ORDER BY page_id;
`;
