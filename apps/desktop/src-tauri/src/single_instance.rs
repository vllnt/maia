//! One running app per channel and profile. The first process holds an
//! exclusive lock in the channel's own data folder for its whole life; a
//! second launch of the same channel and profile asks the first to bring its
//! window forward, over a socket beside the lock, and exits. Another channel
//! has another folder, so Stable and Nightly run side by side. The system
//! drops the lock when the process ends, however it ends.

use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

/// What a waking launch writes; the first process ignores anything else.
const WAKE: &[u8] = b"focus\n";
const WAKE_TIMEOUT: Duration = Duration::from_secs(1);

/// The channel's data folder, where the system keeps this bundle
/// identifier's application data: `~/Library/Application Support/<id>` on
/// macOS, `$XDG_DATA_HOME/<id>` or `~/.local/share/<id>` elsewhere.
pub fn data_directory(
    identifier: &str,
    home: Option<OsString>,
    xdg_data_home: Option<OsString>,
) -> Option<PathBuf> {
    let absolute = |value: Option<OsString>| value.map(PathBuf::from).filter(|p| p.is_absolute());
    let base = if cfg!(target_os = "macos") {
        absolute(home)?.join("Library/Application Support")
    } else {
        absolute(xdg_data_home).or_else(|| absolute(home).map(|home| home.join(".local/share")))?
    };
    Some(base.join(identifier))
}

/// The lock and socket names of a profile: a short digest, so any valid
/// profile name keeps the socket path within the system's limit.
fn key(profile: &str) -> String {
    Sha256::digest(profile.as_bytes())[..4]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn socket_path(directory: &Path, profile: &str) -> PathBuf {
    directory.join(format!("instance-{}.sock", key(profile)))
}

/// What a launch found.
pub enum Claim {
    /// This process is the first: keep the instance for the process's life.
    First(Instance),
    /// Another process of this channel and profile runs.
    Running,
}

/// The held lock, and the socket a later launch wakes this process through
/// (none when it could not be bound: the lock still holds).
pub struct Instance {
    lock: File,
    socket: Option<std::os::unix::net::UnixListener>,
}

/// Takes the channel's lock for `profile`, or says another process holds it.
pub fn claim(directory: &Path, profile: &str) -> std::io::Result<Claim> {
    use std::os::unix::{fs::DirBuilderExt, io::AsRawFd};

    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(directory.join(format!("instance-{}.lock", key(profile))))?;
    // SAFETY: flock on a descriptor this function owns; it reads no memory.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        let error = std::io::Error::last_os_error();
        return match error.raw_os_error() {
            Some(code) if code == libc::EWOULDBLOCK => Ok(Claim::Running),
            _ => Err(error),
        };
    }
    // The lock is ours, so a socket left here belongs to a process that ended.
    let path = socket_path(directory, profile);
    let _ = fs::remove_file(&path);
    let socket = std::os::unix::net::UnixListener::bind(&path).ok();
    Ok(Claim::First(Instance { lock, socket }))
}

/// Asks the running process to bring its window forward; false when it
/// could not be reached (it still runs: this launch exits either way).
pub fn wake(directory: &Path, profile: &str) -> bool {
    std::os::unix::net::UnixStream::connect(socket_path(directory, profile))
        .and_then(|mut stream| {
            stream.set_write_timeout(Some(WAKE_TIMEOUT))?;
            stream.write_all(WAKE)
        })
        .is_ok()
}

impl Instance {
    /// Holds the lock until the process ends and calls `on_wake` for each
    /// later launch that asks, on a thread of its own.
    pub fn keep(self, on_wake: impl Fn() + Send + 'static) {
        let Instance { lock, socket } = self;
        let Some(socket) = socket else {
            // Closing the file would release the lock; it lives as long as the process.
            std::mem::forget(lock);
            return;
        };
        std::thread::spawn(move || {
            let _lock = lock;
            for stream in socket.incoming() {
                let Ok(mut stream) = stream else { continue };
                let _ = stream.set_read_timeout(Some(WAKE_TIMEOUT));
                let mut bytes = Vec::new();
                let read = (&mut stream)
                    .take(WAKE.len() as u64)
                    .read_to_end(&mut bytes);
                if read.is_ok() && bytes == WAKE {
                    on_wake();
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn scratch(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("maia-instance-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&directory);
        directory
    }

    #[test]
    fn a_second_launch_of_one_channel_and_profile_wakes_the_first() {
        let directory = scratch("same");
        let Claim::First(first) = claim(&directory, "nightly").unwrap() else {
            panic!("the first launch must win");
        };
        assert!(matches!(
            claim(&directory, "nightly").unwrap(),
            Claim::Running
        ));
        let (woken, heard) = mpsc::channel();
        first.keep(move || {
            let _ = woken.send(());
        });
        assert!(wake(&directory, "nightly"));
        heard
            .recv_timeout(Duration::from_secs(5))
            .expect("the first process hears the wake");
        assert!(matches!(
            claim(&directory, "nightly").unwrap(),
            Claim::Running
        ));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn other_channels_and_profiles_run_side_by_side() {
        let stable = scratch("stable");
        let nightly = scratch("nightly");
        let held: Vec<_> = [
            (&stable, "default"),
            (&nightly, "nightly"),
            (&nightly, "work"),
        ]
        .into_iter()
        .map(
            |(directory, profile)| match claim(directory, profile).unwrap() {
                Claim::First(instance) => instance,
                Claim::Running => panic!("{profile} must not wait on another channel"),
            },
        )
        .collect();
        assert_eq!(held.len(), 3);
        drop(held);
        let _ = fs::remove_dir_all(stable);
        let _ = fs::remove_dir_all(nightly);
    }

    #[test]
    fn an_ended_process_frees_its_channel() {
        let directory = scratch("ended");
        let Claim::First(first) = claim(&directory, "nightly").unwrap() else {
            panic!("first");
        };
        drop(first);
        assert!(matches!(
            claim(&directory, "nightly").unwrap(),
            Claim::First(_)
        ));
        let _ = fs::remove_dir_all(directory);
    }

    #[test]
    fn the_data_folder_is_the_identifiers_own() {
        let folder = data_directory(
            "dev.maia.desktop.nightly",
            Some("/Users/a".into()),
            Some("/x/data".into()),
        );
        let expected = if cfg!(target_os = "macos") {
            "/Users/a/Library/Application Support/dev.maia.desktop.nightly"
        } else {
            "/x/data/dev.maia.desktop.nightly"
        };
        assert_eq!(folder, Some(PathBuf::from(expected)));
        assert_eq!(data_directory("id", Some("relative".into()), None), None);
        assert_eq!(data_directory("id", None, None), None);
    }

    #[test]
    fn every_valid_profile_keeps_a_short_socket_name() {
        let long = "a".repeat(64);
        let name = socket_path(Path::new("/d"), &long);
        assert_eq!(
            name,
            PathBuf::from(format!("/d/instance-{}.sock", key(&long)))
        );
        assert_eq!(key(&long).len(), 8);
        assert_ne!(key("default"), key("nightly"));
    }
}
