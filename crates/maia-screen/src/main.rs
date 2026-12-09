use maia_screen::{ScreenPool, MAX_REQUEST_BYTES};
use std::io::{self, BufRead, BufReader, Write};
use std::process::ExitCode;

enum LineRead {
    Eof,
    Line,
    TooLarge,
}

fn read_bounded_line(reader: &mut impl BufRead, out: &mut Vec<u8>) -> io::Result<LineRead> {
    out.clear();
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(if out.is_empty() {
                LineRead::Eof
            } else {
                LineRead::Line
            });
        }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            if out.len() + pos > MAX_REQUEST_BYTES {
                reader.consume(pos + 1);
                return Ok(LineRead::TooLarge);
            }
            out.extend_from_slice(&buf[..pos]);
            reader.consume(pos + 1);
            if out.last() == Some(&b'\r') {
                out.pop();
            }
            return Ok(LineRead::Line);
        }
        let len = buf.len();
        if out.len() + len > MAX_REQUEST_BYTES {
            reader.consume(len);
            return Ok(LineRead::TooLarge);
        }
        out.extend_from_slice(buf);
        reader.consume(len);
    }
}

fn write_reply(stdout: &mut impl Write, json: &str) -> io::Result<()> {
    stdout.write_all(json.as_bytes())?;
    stdout.write_all(b"\n")?;
    stdout.flush()
}

fn main() -> ExitCode {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    let mut pool = ScreenPool::new();
    let mut line = Vec::new();
    loop {
        match read_bounded_line(&mut reader, &mut line) {
            Ok(LineRead::Eof) => return ExitCode::SUCCESS,
            Ok(LineRead::TooLarge) => {
                let _ = write_reply(
                    &mut writer,
                    r#"{"ok":false,"code":"invalid_request","error":"request exceeds 512 KiB"}"#,
                );
                return ExitCode::FAILURE;
            }
            Ok(LineRead::Line) => {
                if line.is_empty() {
                    continue;
                }
                let reply = pool.handle_line(&line);
                if write_reply(&mut writer, &reply).is_err() {
                    return ExitCode::FAILURE;
                }
            }
            Err(_) => return ExitCode::FAILURE,
        }
    }
}
