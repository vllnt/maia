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
/// Matches protocol `MAX_TERMINAL_RESPONSE_BYTES` (768 KiB) so a dense
/// 500x300 4-byte Unicode grid (~602 KiB JSON) fits without truncation.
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum OscState {
    Ground,
    Esc,
    Code,
    Collect,
    Ignore,
    CollectEsc,
    IgnoreEsc,
}

struct TitleParser {
    state: OscState,
    code: String,
    pending: String,
    title: String,
}

impl TitleParser {
    fn new() -> Self {
        Self {
            state: OscState::Ground,
            code: String::new(),
            pending: String::new(),
            title: String::new(),
        }
    }

    fn feed(&mut self, text: &str) {
        for ch in text.chars() {
            self.step(ch);
        }
    }

    fn step(&mut self, ch: char) {
        match self.state {
            OscState::Ground => match ch {
                '\x1b' => self.state = OscState::Esc,
                '\u{009d}' => self.begin_osc(),
                _ => {}
            },
            OscState::Esc => match ch {
                ']' => self.begin_osc(),
                '\x1b' => {}
                _ => self.state = OscState::Ground,
            },
            OscState::Code => match ch {
                ';' if self.code == "0" || self.code == "2" => {
                    self.pending.clear();
                    self.state = OscState::Collect;
                }
                '0'..='9' if self.code.len() < 4 => self.code.push(ch),
                '\x07' | '\u{009c}' | '\x18' | '\x1a' => self.state = OscState::Ground,
                '\x1b' => self.state = OscState::IgnoreEsc,
                _ => self.state = OscState::Ignore,
            },
            OscState::Collect => match ch {
                '\x07' | '\u{009c}' => {
                    self.title.clone_from(&self.pending);
                    self.state = OscState::Ground;
                }
                '\x18' | '\x1a' => self.state = OscState::Ground,
                '\x1b' => self.state = OscState::CollectEsc,
                c if !c.is_control() && self.pending.len() + c.len_utf8() <= MAX_TITLE_BYTES => {
                    self.pending.push(c);
                }
                _ => {}
            },
            OscState::CollectEsc => match ch {
                '\\' => {
                    self.title.clone_from(&self.pending);
                    self.state = OscState::Ground;
                }
                ']' => self.begin_osc(),
                _ => self.state = OscState::Ground,
            },
            OscState::Ignore => match ch {
                '\x07' | '\u{009c}' | '\x18' | '\x1a' => self.state = OscState::Ground,
                '\x1b' => self.state = OscState::IgnoreEsc,
                _ => {}
            },
            OscState::IgnoreEsc => match ch {
                '\\' => self.state = OscState::Ground,
                ']' => self.begin_osc(),
                _ => self.state = OscState::Ground,
            },
        }
    }

    fn begin_osc(&mut self) {
        self.code.clear();
        self.pending.clear();
        self.state = OscState::Code;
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
            title: TitleParser::new(),
        })
    }

    fn feed_bytes(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let mut owned = Vec::new();
        let slice = if self.utf8_tail.is_empty() {
            bytes
        } else {
            owned.reserve(self.utf8_tail.len() + bytes.len());
            owned.extend_from_slice(&self.utf8_tail);
            owned.extend_from_slice(bytes);
            self.utf8_tail.clear();
            &owned
        };
        let mut rest = slice;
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

    fn resize(&mut self, cols: usize, rows: usize) -> Result<(), &'static str> {
        validate_size(cols, rows)?;
        self.vt.resize(cols, rows);
        Ok(())
    }

    fn snapshot(&self) -> ScreenSnapshot {
        let (cols, rows_count) = self.vt.size();
        let cursor = self.vt.cursor();
        let rows = self
            .vt
            .screen()
            .visible_lines()
            .map(|line| line.text().trim_end().to_owned())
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
    for (idx, chunk) in raw.chunks_exact(4).enumerate() {
        let last = (idx + 1) * 4 == raw.len();
        let a = val(chunk[0]).ok_or("invalid base64")?;
        let b = val(chunk[1]).ok_or("invalid base64")?;
        match (chunk[2], chunk[3]) {
            (b'=', b'=') if last => {
                if b & 0x0f != 0 {
                    return Err("invalid base64 padding");
                }
                out.push((a << 2) | (b >> 4));
            }
            (c2, b'=') if last => {
                let c = val(c2).ok_or("invalid base64")?;
                if c & 0x03 != 0 {
                    return Err("invalid base64 padding");
                }
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
            }
            (c2, c3) => {
                let c = val(c2).ok_or("invalid base64")?;
                let d = val(c3).ok_or("invalid base64")?;
                out.push((a << 2) | (b >> 4));
                out.push((b << 4) | (c >> 2));
                out.push((c << 6) | d);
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

    pub fn len(&self) -> usize {
        self.screens.len()
    }

    pub fn is_empty(&self) -> bool {
        self.screens.is_empty()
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
            Request::Feed { id, data_b64 } => {
                let Some(state) = self.screens.get_mut(&id) else {
                    return err_reply("not_found", "unknown screen id");
                };
                match decode_base64(&data_b64) {
                    Ok(bytes) => {
                        state.feed_bytes(&bytes);
                        Reply::OkEmpty { ok: true }
                    }
                    Err(msg) => err_reply("invalid_request", msg),
                }
            }
            Request::Resize { id, cols, rows } => {
                let Some(state) = self.screens.get_mut(&id) else {
                    return err_reply("not_found", "unknown screen id");
                };
                match state.resize(cols, rows) {
                    Ok(()) => Reply::OkEmpty { ok: true },
                    Err(msg) => err_reply("invalid_size", msg),
                }
            }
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
        Ok(_) => serde_json::to_string(&err_reply(
            "response_too_large",
            "screen snapshot exceeds 768 KiB limit",
        ))
        .unwrap_or_else(|_| r#"{"ok":false,"code":"response_too_large","error":"limit"}"#.into()),
        Err(_) => r#"{"ok":false,"code":"internal_error","error":"serialize failed"}"#.into(),
    }
}
