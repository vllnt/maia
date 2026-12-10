use avt::{ScreenKind, Terminal};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const MAX_SCREENS: usize = 16;
pub const MIN_COLS: usize = 2;
pub const MAX_COLS: usize = 500;
pub const MIN_ROWS: usize = 2;
pub const MAX_ROWS: usize = 300;
/// Retained primary-screen lines for resize reflow; visible-viewport snapshots
/// need far less history than the 10,000-line full-multiplexer benchmark (TM0).
pub const SCROLLBACK_LIMIT: usize = 1_000;
pub const MAX_TITLE_BYTES: usize = 512;
pub const MAX_REQUEST_BYTES: usize = 512 * 1024;
/// Matches protocol `MAX_TERMINAL_RESPONSE_BYTES` (768 KiB) for dense 500x300 grids.
pub const MAX_REPLY_BYTES: usize = 768 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Open {
        id: String,
        cols: usize,
        rows: usize,
    },
    Feed {
        id: String,
        #[serde(rename = "dataBase64", alias = "data_b64")]
        data_b64: String,
    },
    Resize {
        id: String,
        cols: usize,
        rows: usize,
    },
    Snapshot {
        id: String,
    },
    Evict {
        id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorSnapshot {
    pub row: usize,
    /// Clamped to `cols - 1` when auto-wrap is pending (`avt` reports `cols`).
    pub col: usize,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenSnapshot {
    pub rows: Vec<String>,
    pub cursor: CursorSnapshot,
    pub alt_screen: bool,
    pub title: String,
    pub cols: usize,
    pub rows_count: usize,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Reply {
    OkEmpty {
        ok: bool,
    },
    OkSnapshot {
        ok: bool,
        #[serde(flatten)]
        snapshot: ScreenSnapshot,
    },
    Err {
        ok: bool,
        code: &'static str,
        error: String,
    },
}

#[derive(Clone, Copy, Default)]
enum OscState {
    #[default]
    Ground,
    Esc,
    Code,
    Collect,
    Ignore,
    CollectEsc,
    IgnoreEsc,
}

#[derive(Default)]
struct TitleParser {
    state: OscState,
    code: String,
    pending: String,
    title: String,
}

impl TitleParser {
    fn feed(&mut self, text: &str) {
        for ch in text.chars() {
            match (self.state, ch) {
                (OscState::Ground, '\x1b') => self.state = OscState::Esc,
                (OscState::Ground, '\u{009d}')
                | (OscState::Esc | OscState::CollectEsc | OscState::IgnoreEsc, ']') => {
                    self.code.clear();
                    self.pending.clear();
                    self.state = OscState::Code;
                }
                (OscState::Esc, '\x1b') => {}
                (OscState::Code, ';') if self.code == "0" || self.code == "2" => {
                    self.pending.clear();
                    self.state = OscState::Collect;
                }
                (OscState::Code, '0'..='9') if self.code.len() < 4 => self.code.push(ch),
                (OscState::Code | OscState::Ignore, '\x1b') => self.state = OscState::IgnoreEsc,
                (OscState::Code, '\x07' | '\u{009c}' | '\x18' | '\x1a')
                | (OscState::Ignore, '\x07' | '\u{009c}' | '\x18' | '\x1a')
                | (OscState::Collect, '\x18' | '\x1a')
                | (OscState::Esc | OscState::IgnoreEsc, _) => self.state = OscState::Ground,
                (OscState::Code, _) => self.state = OscState::Ignore,
                (OscState::Collect, '\x07' | '\u{009c}') | (OscState::CollectEsc, '\\') => {
                    self.title.clone_from(&self.pending);
                    self.state = OscState::Ground;
                }
                (OscState::Collect, '\x1b') => self.state = OscState::CollectEsc,
                (OscState::Collect, c)
                    if !c.is_control() && self.pending.len() + c.len_utf8() <= MAX_TITLE_BYTES =>
                {
                    self.pending.push(c);
                }
                (OscState::CollectEsc, _) => self.state = OscState::Ground,
                _ => {}
            }
        }
    }
}

struct ScreenState {
    vt: Terminal,
    utf8_tail: Vec<u8>,
    title: TitleParser,
}

impl ScreenState {
    fn open(cols: usize, rows: usize) -> Result<Self, &'static str> {
        validate_size(cols, rows)?;
        let vt = Terminal::with_scrollback(cols, rows, Some(SCROLLBACK_LIMIT))
            .map_err(|_| "terminal size rejected")?;
        Ok(Self {
            vt,
            utf8_tail: Vec::new(),
            title: TitleParser::default(),
        })
    }

    fn feed_bytes(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let owned;
        let mut rest = if self.utf8_tail.is_empty() {
            bytes
        } else {
            owned = [self.utf8_tail.as_slice(), bytes].concat();
            self.utf8_tail.clear();
            &owned
        };
        while !rest.is_empty() {
            match std::str::from_utf8(rest) {
                Ok(text) => {
                    self.feed_str(text);
                    break;
                }
                Err(err) => {
                    let valid = err.valid_up_to();
                    if valid > 0 {
                        if let Ok(text) = std::str::from_utf8(&rest[..valid]) {
                            self.feed_str(text);
                        }
                    }
                    match err.error_len() {
                        Some(bad) => {
                            self.feed_str("\u{fffd}");
                            rest = &rest[valid + bad..];
                        }
                        None => {
                            self.utf8_tail.extend_from_slice(&rest[valid..]);
                            break;
                        }
                    }
                }
            }
        }
    }

    fn feed_str(&mut self, text: &str) {
        self.title.feed(text);
        self.vt.feed(text);
    }

    fn snapshot(&self) -> ScreenSnapshot {
        let (cols, rows_count) = self.vt.size();
        let cursor = self.vt.cursor();
        let rows = self
            .vt
            .screen()
            .visible_lines()
            .map(|l| l.text().trim_end().to_owned())
            .collect();
        ScreenSnapshot {
            rows,
            cursor: CursorSnapshot {
                row: cursor.row.min(rows_count.saturating_sub(1)),
                col: cursor.col.min(cols.saturating_sub(1)),
                visible: cursor.visible,
            },
            alt_screen: self.vt.active_screen_kind() == ScreenKind::Alternate,
            title: self.title.title.clone(),
            cols,
            rows_count,
        }
    }
}

fn validate_size(cols: usize, rows: usize) -> Result<(), &'static str> {
    if !(MIN_COLS..=MAX_COLS).contains(&cols) || !(MIN_ROWS..=MAX_ROWS).contains(&rows) {
        return Err("dimensions must be 2..=500 cols by 2..=300 rows");
    }
    Ok(())
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, &'static str> {
    let raw = input.as_bytes();
    if !raw.len().is_multiple_of(4) {
        return Err("invalid base64 length");
    }
    let val = |b: u8| match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    };
    let mut out = Vec::with_capacity((raw.len() / 4) * 3);
    for (idx, c) in raw.chunks_exact(4).enumerate() {
        let last = (idx + 1) * 4 == raw.len();
        let (a, b) = (
            val(c[0]).ok_or("invalid base64")?,
            val(c[1]).ok_or("invalid base64")?,
        );
        match (c[2], c[3]) {
            (b'=', b'=') if last => {
                if b & 0x0f != 0 {
                    return Err("invalid base64 padding");
                }
                out.push((a << 2) | (b >> 4));
            }
            (c2, b'=') if last => {
                let v2 = val(c2).ok_or("invalid base64")?;
                if v2 & 0x03 != 0 {
                    return Err("invalid base64 padding");
                }
                out.extend_from_slice(&[(a << 2) | (b >> 4), (b << 4) | (v2 >> 2)]);
            }
            (c2, c3) => {
                let (v2, v3) = (
                    val(c2).ok_or("invalid base64")?,
                    val(c3).ok_or("invalid base64")?,
                );
                out.extend_from_slice(&[(a << 2) | (b >> 4), (b << 4) | (v2 >> 2), (v2 << 6) | v3]);
            }
        }
    }
    Ok(out)
}

#[derive(Default)]
pub struct ScreenPool {
    screens: HashMap<String, ScreenState>,
}

impl ScreenPool {
    pub fn new() -> Self {
        Self::default()
    }

    fn dispatch(&mut self, req: Request) -> Reply {
        match req {
            Request::Open { id, cols, rows } => {
                if !self.screens.contains_key(&id) && self.screens.len() >= MAX_SCREENS {
                    return err_reply("pool_full", "screen pool capacity reached");
                }
                match ScreenState::open(cols, rows) {
                    Ok(state) => {
                        self.screens.insert(id, state);
                        Reply::OkEmpty { ok: true }
                    }
                    Err(msg) => err_reply("invalid_size", msg),
                }
            }
            Request::Feed { id, data_b64 } => match self.screens.get_mut(&id) {
                None => err_reply("not_found", "unknown screen id"),
                Some(state) => match decode_base64(&data_b64) {
                    Ok(bytes) => {
                        state.feed_bytes(&bytes);
                        Reply::OkEmpty { ok: true }
                    }
                    Err(msg) => err_reply("invalid_request", msg),
                },
            },
            Request::Resize { id, cols, rows } => match self.screens.get_mut(&id) {
                None => err_reply("not_found", "unknown screen id"),
                Some(state) => match validate_size(cols, rows) {
                    Ok(()) => {
                        state.vt.resize(cols, rows);
                        Reply::OkEmpty { ok: true }
                    }
                    Err(msg) => err_reply("invalid_size", msg),
                },
            },
            Request::Snapshot { id } => match self.screens.get(&id) {
                Some(state) => Reply::OkSnapshot {
                    ok: true,
                    snapshot: state.snapshot(),
                },
                None => err_reply("not_found", "unknown screen id"),
            },
            Request::Evict { id } => {
                self.screens.remove(&id);
                Reply::OkEmpty { ok: true }
            }
        }
    }

    pub fn handle_line(&mut self, line: &[u8]) -> String {
        if line.len() > MAX_REQUEST_BYTES {
            return serialize_bounded(&err_reply("invalid_request", "request exceeds 512 KiB"));
        }
        let reply = match serde_json::from_slice::<Request>(line) {
            Ok(req) => self.dispatch(req),
            Err(err) => err_reply("invalid_request", &err.to_string()),
        };
        serialize_bounded(&reply)
    }
}

fn err_reply(code: &'static str, msg: &str) -> Reply {
    Reply::Err {
        ok: false,
        code,
        error: msg.to_owned(),
    }
}

fn serialize_bounded(reply: &Reply) -> String {
    match serde_json::to_string(reply) {
        Ok(json) if json.len() <= MAX_REPLY_BYTES => json,
        Ok(_) => r#"{"ok":false,"code":"response_too_large","error":"screen snapshot exceeds 768 KiB limit"}"#.into(),
        Err(_) => r#"{"ok":false,"code":"internal_error","error":"serialize failed"}"#.into(),
    }
}
