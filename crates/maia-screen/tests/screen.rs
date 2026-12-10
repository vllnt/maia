use maia_screen::{ScreenPool, MAX_REPLY_BYTES, MAX_REQUEST_BYTES, MAX_SCREENS, MAX_TITLE_BYTES};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::process::{Command, Stdio};

fn b64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(b2 & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn call(pool: &mut ScreenPool, value: Value) -> Value {
    let raw = pool.handle_line(value.to_string().as_bytes());
    serde_json::from_str(&raw).expect("valid json reply")
}

#[test]
fn alt_screen_dec_line_drawing_and_sgr_strip() {
    let mut pool = ScreenPool::new();
    assert_eq!(
        call(&mut pool, json!({"op":"open","id":"t1","cols":20,"rows":4}))["ok"],
        true
    );
    let seq = "\x1b[31;1mprimary\x1b[0m\r\n\x1b[?1049h\x1b[H\x1b(0lqqqk\x1b(B\r\n\x1b[?25lalt";
    assert_eq!(
        call(
            &mut pool,
            json!({"op":"feed","id":"t1","data_b64":b64(seq.as_bytes())})
        )["ok"],
        true
    );
    let snap = call(&mut pool, json!({"op":"snapshot","id":"t1"}));
    assert_eq!(snap["ok"], true);
    assert_eq!(snap["altScreen"], true);
    assert_eq!(snap["rows"][0], "┌───┐");
    assert_eq!(snap["rows"][1], "alt");
    assert_eq!(
        snap["cursor"],
        json!({"row": 1, "col": 3, "visible": false})
    );

    let leave = "\x1b[?25h\x1b[?1049l";
    assert_eq!(
        call(
            &mut pool,
            json!({"op":"feed","id":"t1","data_b64":b64(leave.as_bytes())})
        )["ok"],
        true
    );
    let snap2 = call(&mut pool, json!({"op":"snapshot","id":"t1"}));
    assert_eq!(snap2["altScreen"], false);
    assert_eq!(snap2["rows"][0], "primary");
    assert_eq!(snap2["cursor"]["visible"], true);
}

#[test]
fn osc_titles_bel_st_split_utf8_and_max_length() {
    let mut pool = ScreenPool::new();
    call(&mut pool, json!({"op":"open","id":"t1","cols":20,"rows":3}));

    // OSC 0 with BEL and split UTF-8 ("é" = [0xC3, 0xA9]) across feed chunks.
    let part1 = b"\x1b]0;caf\xc3";
    let part2 = b"\xa9\x07";
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(part1)}),
    );
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(part2)}),
    );
    assert_eq!(
        call(&mut pool, json!({"op":"snapshot","id":"t1"}))["title"],
        "café"
    );

    // OSC 2 with ST (\x1b\\) split across chunks.
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(b"\x1b]2;build ok\x1b")}),
    );
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(b"\\")}),
    );
    assert_eq!(
        call(&mut pool, json!({"op":"snapshot","id":"t1"}))["title"],
        "build ok"
    );

    // Unrelated OSC code (e.g. OSC 7) must not overwrite title.
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(b"\x1b]7;file:///tmp\x07")}),
    );
    assert_eq!(
        call(&mut pool, json!({"op":"snapshot","id":"t1"}))["title"],
        "build ok"
    );

    // Title exceeding 512 bytes truncates cleanly on a UTF-8 boundary.
    let long = "😀".repeat(200); // 800 bytes
    let osc = format!("\x1b]2;{long}\x07");
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(osc.as_bytes())}),
    );
    let title = call(&mut pool, json!({"op":"snapshot","id":"t1"}))["title"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(title.len() <= MAX_TITLE_BYTES);
    assert_eq!(title.len(), 512);
    assert!(title.chars().all(|c| c == '😀'));
}

#[test]
fn pending_wrap_cursor_clamps_to_last_column() {
    let mut pool = ScreenPool::new();
    call(&mut pool, json!({"op":"open","id":"t1","cols":4,"rows":2}));
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(b"abcd")}),
    );
    let snap = call(&mut pool, json!({"op":"snapshot","id":"t1"}));
    assert_eq!(snap["rows"][0], "abcd");
    assert_eq!(snap["cursor"]["row"], 0);
    assert_eq!(snap["cursor"]["col"], 3);
}

#[test]
fn resize_bounds_and_reflow() {
    let mut pool = ScreenPool::new();
    for (cols, rows) in [(1, 2), (2, 1), (501, 2), (2, 301)] {
        let res = call(
            &mut pool,
            json!({"op":"open","id":"bad","cols":cols,"rows":rows}),
        );
        assert_eq!(res["ok"], false);
        assert_eq!(res["code"], "invalid_size");
    }

    call(&mut pool, json!({"op":"open","id":"t1","cols":8,"rows":3}));
    call(
        &mut pool,
        json!({"op":"feed","id":"t1","data_b64":b64(b"1234567890")}),
    );
    let before = call(&mut pool, json!({"op":"snapshot","id":"t1"}));
    assert_eq!(before["rows"], json!(["12345678", "90", ""]));

    // Reject out-of-bounds resize without corrupting existing screen.
    let bad_resize = call(
        &mut pool,
        json!({"op":"resize","id":"t1","cols":501,"rows":3}),
    );
    assert_eq!(bad_resize["ok"], false);
    assert_eq!(bad_resize["code"], "invalid_size");
    assert_eq!(
        call(&mut pool, json!({"op":"snapshot","id":"t1"}))["cols"],
        8
    );

    // Valid resize reflows primary screen.
    assert_eq!(
        call(
            &mut pool,
            json!({"op":"resize","id":"t1","cols":12,"rows":2})
        )["ok"],
        true
    );
    let after = call(&mut pool, json!({"op":"snapshot","id":"t1"}));
    assert_eq!(after["cols"], 12);
    assert_eq!(after["rowsCount"], 2);
    assert_eq!(after["rows"], json!(["1234567890", ""]));
}

#[test]
fn scrollback_cap_and_pool_capacity() {
    let mut pool = ScreenPool::new();
    for i in 0..MAX_SCREENS {
        let res = call(
            &mut pool,
            json!({"op":"open","id":format!("t{i}"),"cols":10,"rows":2}),
        );
        assert_eq!(res["ok"], true);
    }
    let full = call(
        &mut pool,
        json!({"op":"open","id":"overflow","cols":10,"rows":2}),
    );
    assert_eq!(full["ok"], false);
    assert_eq!(full["code"], "pool_full");

    // Reopening an existing id replaces it even when pool is full.
    assert_eq!(
        call(&mut pool, json!({"op":"open","id":"t0","cols":10,"rows":2}))["ok"],
        true
    );

    // Feed 1,500 lines and verify visible lines keep the latest tail cleanly.
    let mut text = String::new();
    for i in 1..=1500 {
        text.push_str(&format!("line-{i}\r\n"));
    }
    call(
        &mut pool,
        json!({"op":"feed","id":"t0","data_b64":b64(text.as_bytes())}),
    );
    let snap = call(&mut pool, json!({"op":"snapshot","id":"t0"}));
    assert_eq!(snap["rows"], json!(["line-1500", ""]));

    // Evicting frees a slot for a new terminal.
    assert_eq!(call(&mut pool, json!({"op":"evict","id":"t0"}))["ok"], true);
    assert_eq!(
        call(
            &mut pool,
            json!({"op":"open","id":"overflow","cols":10,"rows":2})
        )["ok"],
        true
    );
}

#[test]
fn dense_max_size_unicode_grid_fits_reply_budget() {
    let mut pool = ScreenPool::new();
    assert_eq!(
        call(
            &mut pool,
            json!({"op":"open","id":"big","cols":500,"rows":300})
        )["ok"],
        true
    );
    // U+10348 (4 UTF-8 bytes, display width 1) across all 500x300 = 150,000 cells.
    let row = "𐍈".repeat(500);
    let chunk = row.as_bytes();
    for _ in 0..300 {
        assert_eq!(
            call(
                &mut pool,
                json!({"op":"feed","id":"big","data_b64":b64(chunk)})
            )["ok"],
            true
        );
    }
    let raw = pool.handle_line(br#"{"op":"snapshot","id":"big"}"#);
    assert!(
        raw.len() <= MAX_REPLY_BYTES,
        "reply {} > {}",
        raw.len(),
        MAX_REPLY_BYTES
    );
    assert!(
        raw.len() > 600_000,
        "expected >600k JSON for 500x300 4-byte grid, got {}",
        raw.len()
    );
    let snap: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(snap["ok"], true);
    assert_eq!(snap["cols"], 500);
    assert_eq!(snap["rowsCount"], 300);
    let rows = snap["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 300);
    assert_eq!(rows[0].as_str().unwrap().chars().count(), 500);
    assert_eq!(snap["cursor"]["row"], 299);
    assert_eq!(snap["cursor"]["col"], 499);
}

#[test]
fn binary_exits_cleanly_on_eof_and_fails_closed_on_oversized_line() {
    let bin = env!("CARGO_BIN_EXE_maia-screen");

    // Normal request sequence + EOF -> exit 0.
    let mut child = Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn maia-screen");
    {
        let mut stdin = child.stdin.take().unwrap();
        writeln!(stdin, r#"{{"op":"open","id":"t1","cols":10,"rows":2}}"#).unwrap();
        writeln!(
            stdin,
            r#"{{"op":"feed","id":"t1","data_b64":"{}"}}"#,
            b64(b"hello")
        )
        .unwrap();
        writeln!(stdin, r#"{{"op":"snapshot","id":"t1"}}"#).unwrap();
    }
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let lines: Vec<Value> = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[2]["rows"][0], "hello");

    // Request line > 512 KiB -> fail closed with error JSON and non-zero exit.
    let mut child = Command::new(bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn maia-screen");
    {
        let mut stdin = child.stdin.take().unwrap();
        let big = vec![b'a'; MAX_REQUEST_BYTES + 128];
        let _ = stdin.write_all(&big);
        let _ = stdin.write_all(b"\n");
    }
    let mut stdout_buf = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut stdout_buf)
        .unwrap();
    let status = child.wait().unwrap();
    assert!(!status.success());
    let reply: Value = serde_json::from_str(stdout_buf.trim()).unwrap();
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["code"], "invalid_request");
}
