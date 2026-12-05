/**
 * Session search (THREAD-SEARCH). Two full-text indexes over text the Node
 * already holds, so a search by title or by message needs no new copy of it
 * and no service: `session_title_index` over `sessions.title`, and
 * `session_turn_index` over the `input_text` each turn received and the
 * `response_text` that answered it. Both read their text from the table they
 * index (`content =`), keyed by its `sequence`, and triggers keep them in
 * step with every insert, delete and change of an indexed column, including a
 * turn's `sequence`, which the queue changes when it puts a turn first. The
 * `unicode61` tokenizer folds case and accents and lets a query match the
 * start of its last word. The 2, 3 and 4 character prefix indexes answer the
 * first letters a person types without merging every word they start: on
 * 34 MB of turns a search for `te` took 290 ms without them and 25 ms with
 * them, for about twice the index size. A Session with no title is a row
 * with no word, so the index and its table always hold the same rows. The `rebuild` commands
 * index what a Node holds today. A later migration that rebuilds `sessions`
 * or `session_turns` drops these triggers with the table, so it must create
 * them again.
 */
export const migrationOneHundredTwentyNineSql = `
CREATE VIRTUAL TABLE session_title_index USING fts5(
  title,
  content = 'sessions',
  content_rowid = 'sequence',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);

CREATE VIRTUAL TABLE session_turn_index USING fts5(
  input_text,
  response_text,
  content = 'session_turns',
  content_rowid = 'sequence',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3 4'
);

CREATE TRIGGER session_title_indexed AFTER INSERT ON sessions
BEGIN
  INSERT INTO session_title_index(rowid, title) VALUES (new.sequence, new.title);
END;

CREATE TRIGGER session_title_unindexed AFTER DELETE ON sessions
BEGIN
  INSERT INTO session_title_index(session_title_index, rowid, title)
  VALUES ('delete', old.sequence, old.title);
END;

CREATE TRIGGER session_title_reindexed AFTER UPDATE OF title ON sessions
BEGIN
  INSERT INTO session_title_index(session_title_index, rowid, title)
  VALUES ('delete', old.sequence, old.title);
  INSERT INTO session_title_index(rowid, title) VALUES (new.sequence, new.title);
END;

CREATE TRIGGER session_turn_indexed AFTER INSERT ON session_turns
BEGIN
  INSERT INTO session_turn_index(rowid, input_text, response_text)
  VALUES (new.sequence, new.input_text, new.response_text);
END;

CREATE TRIGGER session_turn_unindexed AFTER DELETE ON session_turns
BEGIN
  INSERT INTO session_turn_index(session_turn_index, rowid, input_text, response_text)
  VALUES ('delete', old.sequence, old.input_text, old.response_text);
END;

CREATE TRIGGER session_turn_reindexed
AFTER UPDATE OF sequence, input_text, response_text ON session_turns
BEGIN
  INSERT INTO session_turn_index(session_turn_index, rowid, input_text, response_text)
  VALUES ('delete', old.sequence, old.input_text, old.response_text);
  INSERT INTO session_turn_index(rowid, input_text, response_text)
  VALUES (new.sequence, new.input_text, new.response_text);
END;

INSERT INTO session_title_index(session_title_index) VALUES ('rebuild');
INSERT INTO session_turn_index(session_turn_index) VALUES ('rebuild');
`;
