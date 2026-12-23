//! Development-only timing probe for the SYNC-HIDDEN harness
//! (`apps/web/e2e/sync`). Compiled only with the `dev-sync-probe` feature,
//! which no release or `pnpm dev:desktop` build enables, and active only when
//! `MAIA_DESKTOP_SYNC_PROBE` names a socket path.
//!
//! It launches the app without taking focus (an app with the `Prohibited`
//! activation policy cannot be activated, so the launch activation is a no-op;
//! it then becomes a regular app), puts it in the state the harness names
//! (`MAIA_DESKTOP_SYNC_LAUNCH`: `hidden` or `minimized`), and answers the
//! harness on a Unix socket: `watch <json text>` stamps, inside the page, the
//! epoch milliseconds at which the page's text first holds that text,
//! `read` returns every stamp, `source` returns the stamping script and
//! `pick <json key>` picks a Node in the page's Node field. The
//! socket thread blocks in `accept`, so the probe adds no timer or wakeup to
//! the app while it waits.
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    sync::mpsc,
    time::Duration,
};

use tauri::{ActivationPolicy, AppHandle, Manager, RunEvent};

const READ_DEADLINE: Duration = Duration::from_secs(15);
const MAX_LINE_BYTES: usize = 4096;
/// How long a connection may stay silent before the probe drops it, so one
/// idle client cannot hold the single answering thread.
const IDLE_DEADLINE: Duration = Duration::from_secs(30);

/// Installs the page's stamp table once and adds one text to watch: a
/// MutationObserver callback, a microtask after the DOM changes and no timer,
/// stamps the first time `document.body.textContent` holds it. The harness
/// reads this script (`source`) and runs it in its browser page too.
const WATCH: &str = r#"((text) => {
  const probe = (window.__maiaSyncProbe ??= { seen: {}, watching: new Set() });
  probe.watching.add(text);
  const check = () => {
    if (probe.watching.size === 0) return;
    const body = document.body?.textContent ?? "";
    for (const wanted of probe.watching) {
      if (body.includes(wanted)) {
        probe.seen[wanted] = Date.now();
        probe.watching.delete(wanted);
      }
    }
  };
  probe.observer ??= new MutationObserver(check);
  probe.observer.observe(document, { characterData: true, childList: true, subtree: true });
  check();
})"#;

/// Picks the Node whose key the harness names in the page's Node field, as
/// a person does, and answers whether the field offered it. The page reads
/// its Node list only while shown, and the window never shows: until the
/// pick, the page's own code sees a shown page (the window stays hidden),
/// and 10 s after it, its real state again, before the run measures.
const PICK: &str = r#"((key) => {
  const visibility = () => document.dispatchEvent(new Event("visibilitychange"));
  const field = [...document.querySelectorAll("select")].find((select) =>
    [...select.options].some((option) => option.value === key));
  if (field === undefined) {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    visibility();
    return JSON.stringify(false);
  }
  field.value = key;
  field.dispatchEvent(new Event("change", { bubbles: true }));
  setTimeout(() => {
    delete document.visibilityState;
    visibility();
  }, 10000);
  return JSON.stringify(true);
})"#;

const READ: &str = "JSON.stringify(window.__maiaSyncProbe?.seen ?? {})";

/// What the page shows, for a run that names why a change never showed.
const TEXT: &str = r#"JSON.stringify({ path: location.pathname, text: (document.body?.innerText ?? "").slice(0, 3000), visibility: document.visibilityState })"#;

#[derive(Clone, Copy)]
enum Launch {
    Hidden,
    Minimized,
}

pub struct Probe {
    launch: Launch,
    socket: PathBuf,
}

impl Probe {
    /// The probe the environment asks for: `None` without a socket path.
    pub fn from_env() -> Option<Self> {
        let socket = PathBuf::from(env::var_os("MAIA_DESKTOP_SYNC_PROBE")?);
        let launch = match env::var("MAIA_DESKTOP_SYNC_LAUNCH").as_deref() {
            Ok("minimized") => Launch::Minimized,
            _ => Launch::Hidden,
        };
        socket.is_absolute().then_some(Self { launch, socket })
    }

    /// Before the event loop starts: an app that cannot be activated, so the
    /// launch never takes focus from the app in front.
    pub fn before_launch<R: tauri::Runtime>(&self, app: &mut tauri::App<R>) {
        app.set_activation_policy(ActivationPolicy::Prohibited);
    }

    /// At each run event: once the app is ready, a regular app in the state
    /// asked for, and the socket open.
    pub fn on_event(&self, app: &AppHandle, event: &RunEvent) {
        if !matches!(event, RunEvent::Ready) {
            return;
        }
        let _ = app.set_activation_policy(ActivationPolicy::Regular);
        match self.launch {
            Launch::Hidden => {
                let _ = app.hide();
            }
            // A window never ordered in cannot be miniaturized: it is shown,
            // without activating the app (it cannot be the active app yet),
            // and miniaturized at once.
            Launch::Minimized => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.minimize();
                }
            }
        }
        let _ = std::fs::remove_file(&self.socket);
        let listener = match UnixListener::bind(&self.socket) {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("maia-desktop: sync probe socket refused: {error}");
                return;
            }
        };
        let handle = app.clone();
        std::thread::spawn(move || {
            // A failed accept ends the probe rather than spin on it.
            for stream in listener.incoming() {
                let Ok(stream) = stream else { return };
                let _ = stream.set_read_timeout(Some(IDLE_DEADLINE));
                answer(&handle, stream);
            }
        });
    }
}

/// One harness connection: one command per line, one answer line each.
fn answer(app: &AppHandle, stream: UnixStream) {
    let Ok(mut out) = stream.try_clone() else {
        return;
    };
    let mut lines = BufReader::new(stream).take(MAX_LINE_BYTES as u64 * 64);
    let mut line = String::new();
    while lines.read_line(&mut line).unwrap_or(0) > 0 {
        let reply = command(app, line.trim_end());
        if writeln!(out, "{reply}").is_err() {
            return;
        }
        line.clear();
    }
}

fn command(app: &AppHandle, line: &str) -> String {
    let Some(window) = app.get_webview_window("main") else {
        return r#"{"error":"no_window"}"#.into();
    };
    if line.len() > MAX_LINE_BYTES {
        return r#"{"error":"too_long"}"#.into();
    }
    if let Some(text) = line.strip_prefix("watch ") {
        let Ok(text) = serde_json::from_str::<String>(text) else {
            return r#"{"error":"bad_text"}"#.into();
        };
        let script = format!("{WATCH}({})", serde_json::Value::String(text));
        return match window.eval(script) {
            Ok(()) => r#"{"ok":true}"#.into(),
            Err(_) => r#"{"error":"eval_failed"}"#.into(),
        };
    }
    if let Some(path) = line.strip_prefix("go ") {
        let Ok(path) = serde_json::from_str::<String>(path) else {
            return r#"{"error":"bad_path"}"#.into();
        };
        let script = format!("location.assign({})", serde_json::Value::String(path));
        return match window.eval(script) {
            Ok(()) => r#"{"ok":true}"#.into(),
            Err(_) => r#"{"error":"eval_failed"}"#.into(),
        };
    }
    if let Some(key) = line.strip_prefix("pick ") {
        let Ok(key) = serde_json::from_str::<String>(key) else {
            return r#"{"error":"bad_key"}"#.into();
        };
        let script = format!("{PICK}({})", serde_json::Value::String(key));
        return evaluated(&window, &script);
    }
    match line {
        "source" => serde_json::Value::String(WATCH.into()).to_string(),
        "read" => evaluated(&window, READ),
        "text" => evaluated(&window, TEXT),
        "state" => serde_json::json!({
            "minimized": window.is_minimized().unwrap_or(false),
            "visible": window.is_visible().unwrap_or(false),
        })
        .to_string(),
        _ => r#"{"error":"unknown_command"}"#.into(),
    }
}

/// The JSON string a page script returns, or an error line.
fn evaluated<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, script: &str) -> String {
    let (sender, receiver) = mpsc::channel();
    let sent = window.eval_with_callback(script, move |result| {
        let _ = sender.send(result);
    });
    if sent.is_err() {
        return r#"{"error":"eval_failed"}"#.into();
    }
    receiver
        .recv_timeout(READ_DEADLINE)
        .ok()
        .and_then(|result| serde_json::from_str::<String>(&result).ok())
        .unwrap_or_else(|| r#"{"error":"no_answer"}"#.into())
}
