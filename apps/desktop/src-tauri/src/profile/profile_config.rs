//! Gives the channel's own named profile its `config.toml` before Desktop
//! runs any Node command. A named profile reads
//! `<MAIA_HOME>/profiles/<name>/config.toml`; without one it still falls
//! back to the home's `config.toml`, which a later release stops. Nightly
//! and Dev read their home's file today, so the new file starts as a copy
//! of it, which keeps their
//! effective settings (`runtime.root` among them); a fresh install gets an
//! empty file, the defaults. The file is created private to the user and
//! only while absent: an existing one, valid or not, stays as it is, for
//! the Node to read or to report.

use std::ffi::{CString, OsStr};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};

/// What `ensure_channel_profile` did.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum ProfileFile {
    /// The profile is not a listed channel's own named profile: Stable's
    /// `default` reads the home's file, and a profile `MAIA_PROFILE` chose,
    /// or an unlisted build's (a worktree's `pnpm dev:desktop`), is the
    /// user's own to set up.
    NotManaged,
    /// The file was there already and stays untouched.
    Kept(PathBuf),
    /// The file was created, as a copy of the home's (`copied`) or empty.
    Created { path: PathBuf, copied: bool },
}

/// Creates `<home>/profiles/<channel_profile>/config.toml` when Desktop is a
/// listed channel (`listed`), the profile it serves (`served`) is that
/// channel's own named profile, and the file does not exist yet. A home
/// that is not absolute names none, so nothing is written under the
/// launch directory. Every step below the home goes through folder handles
/// opened without following a link, so a `profiles` or profile folder that
/// is a link is refused, and a link put in its place later receives
/// nothing. Right before the draft, both folders must still be at their
/// names, so one moved after the checks is refused; one moved after that
/// is not detected, and the file follows it.
pub(crate) fn ensure_channel_profile(
    home: &Path,
    channel_profile: &str,
    served: Option<&str>,
    listed: bool,
) -> io::Result<ProfileFile> {
    if !home.is_absolute()
        || !listed
        || channel_profile == "default"
        || channel_profile.contains('/')
        || served != Some(channel_profile)
    {
        return Ok(ProfileFile::NotManaged);
    }
    let path = home
        .join("profiles")
        .join(channel_profile)
        .join("config.toml");
    let home_folder = open_folder(home)?;
    let profiles = child_folder(&home_folder, OsStr::new("profiles"), home)?;
    let folder = child_folder(
        &profiles,
        OsStr::new(channel_profile),
        &home.join("profiles"),
    )?;
    // A link or anything else at the name counts as there: never replaced.
    if is_present(&folder, OsStr::new("config.toml"))? {
        return Ok(ProfileFile::Kept(path));
    }
    let (text, copied) = match read_home_file(&home_folder, home)? {
        Some(text) => (text, true),
        None => (Vec::new(), false),
    };
    #[cfg(test)]
    if let Some(change) = MEANWHILE.with(std::cell::Cell::take) {
        change(home);
    }
    // A checked folder moved since, out of the home or not, is refused; one
    // moved after this point is not detected.
    still_there(&home_folder, OsStr::new("profiles"), &profiles, home)?;
    still_there(
        &profiles,
        OsStr::new(channel_profile),
        &folder,
        &home.join("profiles"),
    )?;
    let draft = CString::new(format!(
        ".config.toml.{}.{}.draft",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos())
    ))
    .map_err(invalid)?;
    write_private(&folder, &draft, &text)?;
    // Linking fails when the name was taken meanwhile, so a file another
    // process wrote first is kept, never overwritten.
    let name = c"config.toml";
    // SAFETY: both names are NUL-terminated and the handle is open.
    let linked = done(unsafe {
        libc::linkat(
            folder.as_raw_fd(),
            draft.as_ptr(),
            folder.as_raw_fd(),
            name.as_ptr(),
            0,
        )
    });
    let _ = remove(&folder, &draft);
    match linked {
        Ok(()) => Ok(ProfileFile::Created { path, copied }),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(ProfileFile::Kept(path)),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
thread_local! {
    /// Runs between the checks and the draft, so a test can change the
    /// folders meanwhile.
    static MEANWHILE: std::cell::Cell<Option<fn(&Path)>> = const { std::cell::Cell::new(None) };
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, error.to_string())
}

fn c_name(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(invalid)
}

fn done(result: libc::c_int) -> io::Result<()> {
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn owned(descriptor: libc::c_int) -> io::Result<OwnedFd> {
    if descriptor < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a descriptor the call just opened, owned by nobody else.
    Ok(unsafe { OwnedFd::from_raw_fd(descriptor) })
}

/// The home folder, through any link: the home itself may be an alias. A
/// first launch runs before the Node made it, so it is created private to
/// the user when absent.
fn open_folder(home: &Path) -> io::Result<OwnedFd> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(home)?;
    let name = c_name(home.as_os_str())?;
    // SAFETY: a NUL-terminated path.
    owned(unsafe {
        libc::open(
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
        )
    })
}

/// The folder `name` in `parent`, created private to the user when absent,
/// and refused when it is a link. `shown` is the parent's path, for the
/// message.
fn child_folder(parent: &OwnedFd, name: &OsStr, shown: &Path) -> io::Result<OwnedFd> {
    let c = c_name(name)?;
    // SAFETY: a NUL-terminated name in an open folder.
    let made = done(unsafe { libc::mkdirat(parent.as_raw_fd(), c.as_ptr(), 0o700) });
    if let Err(error) = made {
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    // SAFETY: a NUL-terminated name in an open folder.
    owned(unsafe {
        libc::openat(
            parent.as_raw_fd(),
            c.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    })
    .map_err(|error| {
        if error.raw_os_error() == Some(libc::ELOOP) {
            invalid(format!("{} is a symbolic link", shown.join(name).display()))
        } else {
            error
        }
    })
}

/// Refuses unless `name` in `parent` is, without following a link, still
/// the folder `held` was opened on. `shown` is the parent's path, for the
/// message.
fn still_there(parent: &OwnedFd, name: &OsStr, held: &OwnedFd, shown: &Path) -> io::Result<()> {
    let c = c_name(name)?;
    // SAFETY: zeroed is a valid `stat`.
    let (mut now, mut open) = unsafe {
        (
            std::mem::zeroed::<libc::stat>(),
            std::mem::zeroed::<libc::stat>(),
        )
    };
    // SAFETY: a NUL-terminated name in an open folder, and an open handle.
    done(unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            c.as_ptr(),
            &mut now,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    })?;
    // SAFETY: an open handle.
    done(unsafe { libc::fstat(held.as_raw_fd(), &mut open) })?;
    if (now.st_dev, now.st_ino) == (open.st_dev, open.st_ino) {
        Ok(())
    } else {
        Err(invalid(format!(
            "{} moved while its config.toml was made",
            shown.join(name).display()
        )))
    }
}

/// Whether anything, a link included, is at `name` in `folder`.
fn is_present(folder: &OwnedFd, name: &OsStr) -> io::Result<bool> {
    let c = c_name(name)?;
    // SAFETY: zeroed is a valid `stat`, and the name is NUL-terminated.
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    let result = done(unsafe {
        libc::fstatat(
            folder.as_raw_fd(),
            c.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    });
    match result {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// The bytes of the home's `config.toml`, or nothing when the home has
/// none. It opens the file without blocking and reads it only when the
/// open file is a regular file, so a FIFO or a device is refused at once;
/// a link to a missing file is refused, never read as no file.
fn read_home_file(home_folder: &OwnedFd, home: &Path) -> io::Result<Option<Vec<u8>>> {
    let name = OsStr::new("config.toml");
    if !is_present(home_folder, name)? {
        return Ok(None);
    }
    let shown = home.join(name);
    let c = c_name(name)?;
    // SAFETY: a NUL-terminated name in an open folder.
    let descriptor = owned(unsafe {
        libc::openat(
            home_folder.as_raw_fd(),
            c.as_ptr(),
            libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    })
    .map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            invalid(format!("{} links to a missing file", shown.display()))
        } else {
            error
        }
    })?;
    let mut file = File::from(descriptor);
    if !file.metadata()?.is_file() {
        return Err(invalid(format!(
            "{} is not a regular file",
            shown.display()
        )));
    }
    let mut text = Vec::new();
    file.read_to_end(&mut text)?;
    Ok(Some(text))
}

/// Writes `text` to the new file `name` in `folder`, private to the user.
/// Only a draft this call created is removed: a name taken before the open
/// belongs to someone else.
fn write_private(folder: &OwnedFd, name: &CString, text: &[u8]) -> io::Result<()> {
    // SAFETY: a NUL-terminated name in an open folder.
    let descriptor = owned(unsafe {
        libc::openat(
            folder.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600 as libc::c_uint,
        )
    })?;
    let mut file = File::from(descriptor);
    file.write_all(text)
        .and_then(|()| file.sync_all())
        .inspect_err(|_| {
            let _ = remove(folder, name);
        })
}

fn remove(folder: &OwnedFd, name: &CString) -> io::Result<()> {
    // SAFETY: a NUL-terminated name in an open folder.
    done(unsafe { libc::unlinkat(folder.as_raw_fd(), name.as_ptr(), 0) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A folder this call created, so a test removes only what it owns.
    fn scratch(name: &str) -> PathBuf {
        (0u32..)
            .map(|n| {
                std::env::temp_dir().join(format!(
                    "maia-profile-config-{}-{n}-{name}",
                    std::process::id()
                ))
            })
            .find(|root| match fs::create_dir(root) {
                Ok(()) => true,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
                Err(error) => panic!("{error}"),
            })
            .unwrap()
    }

    fn own(home: &Path, profile: &str) -> PathBuf {
        home.join("profiles").join(profile).join("config.toml")
    }

    #[test]
    fn an_upgraded_channel_keeps_its_settings_in_a_private_copy() {
        let home = scratch("upgrade");
        let shared = "[runtime]\nroot = \"/srv/maia-nightly\"\n";
        fs::write(home.join("config.toml"), shared).unwrap();
        let done = ensure_channel_profile(&home, "nightly", Some("nightly"), true).unwrap();
        assert_eq!(
            done,
            ProfileFile::Created {
                path: own(&home, "nightly"),
                copied: true
            }
        );
        assert_eq!(fs::read_to_string(own(&home, "nightly")).unwrap(), shared);
        assert_eq!(
            fs::read_to_string(home.join("config.toml")).unwrap(),
            shared
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&own(&home, "nightly")), 0o600);
            assert_eq!(mode(&home.join("profiles").join("nightly")), 0o700);
        }
        let left: Vec<_> = fs::read_dir(home.join("profiles").join("nightly"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(
            left,
            vec![std::ffi::OsString::from("config.toml")],
            "no draft stays"
        );
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_fresh_channel_gets_an_empty_file() {
        let home = scratch("fresh");
        let done = ensure_channel_profile(&home, "dev", Some("dev"), true).unwrap();
        assert_eq!(
            done,
            ProfileFile::Created {
                path: own(&home, "dev"),
                copied: false
            }
        );
        assert_eq!(fs::read_to_string(own(&home, "dev")).unwrap(), "");
        let _ = fs::remove_dir_all(&home);
        // A first launch runs before the Node made the home: it makes it.
        let root = scratch("fresh-home");
        let home = root.join("home");
        let done = ensure_channel_profile(&home, "dev", Some("dev"), true).unwrap();
        assert!(matches!(done, ProfileFile::Created { copied: false, .. }));
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&home).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "the home is private to the user");
        // A home linked to a missing folder is refused, and nothing is made.
        std::os::unix::fs::symlink("gone", root.join("alias")).unwrap();
        assert!(ensure_channel_profile(&root.join("alias"), "dev", Some("dev"), true).is_err());
        assert!(!root.join("gone").exists());
        let _ = fs::remove_dir_all(&root);
        // Only an absent home file means a fresh install: a FIFO there is
        // refused at once, not waited on, and so is a link to a missing file.
        let home = scratch("fresh-fifo");
        let fifo = c_name(home.join("config.toml").as_os_str()).unwrap();
        // SAFETY: a NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let (sent, result) = std::sync::mpsc::channel();
        let call = home.clone();
        std::thread::spawn(move || {
            let _ = sent.send(ensure_channel_profile(&call, "dev", Some("dev"), true).is_err());
        });
        let refused = result.recv_timeout(std::time::Duration::from_secs(5));
        assert_eq!(refused, Ok(true), "a FIFO is refused without waiting");
        assert!(!own(&home, "dev").exists());
        let _ = fs::remove_dir_all(&home);
        let home = scratch("fresh-dangling");
        std::os::unix::fs::symlink("missing.toml", home.join("config.toml")).unwrap();
        assert!(ensure_channel_profile(&home, "dev", Some("dev"), true).is_err());
        assert!(!own(&home, "dev").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn an_existing_file_stays_untouched_even_when_invalid() {
        let home = scratch("kept");
        fs::write(home.join("config.toml"), "[log]\nlevel = \"warn\"\n").unwrap();
        fs::create_dir_all(home.join("profiles").join("nightly")).unwrap();
        fs::write(own(&home, "nightly"), "not toml [").unwrap();
        let done = ensure_channel_profile(&home, "nightly", Some("nightly"), true).unwrap();
        assert_eq!(done, ProfileFile::Kept(own(&home, "nightly")));
        assert_eq!(
            fs::read_to_string(own(&home, "nightly")).unwrap(),
            "not toml ["
        );
        // A draft name someone else took is refused and keeps its bytes.
        fs::write(home.join("taken"), "theirs").unwrap();
        let taken = write_private(
            &open_folder(&home).unwrap(),
            &CString::new("taken").unwrap(),
            b"ours",
        );
        assert_eq!(taken.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(home.join("taken")).unwrap(), "theirs");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn stable_and_a_chosen_profile_are_not_provisioned() {
        let home = scratch("unmanaged");
        fs::write(home.join("config.toml"), "").unwrap();
        assert_eq!(
            ensure_channel_profile(&home, "default", Some("default"), true).unwrap(),
            ProfileFile::NotManaged
        );
        assert_eq!(
            ensure_channel_profile(&home, "nightly", Some("work"), true).unwrap(),
            ProfileFile::NotManaged,
            "MAIA_PROFILE chose another profile: the user's own"
        );
        assert_eq!(
            ensure_channel_profile(&home, "nightly", None, true).unwrap(),
            ProfileFile::NotManaged
        );
        assert!(!home.join("profiles").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn an_unlisted_build_is_not_provisioned_even_on_its_own_profile() {
        let home = scratch("unlisted");
        fs::write(home.join("config.toml"), "").unwrap();
        assert_eq!(
            ensure_channel_profile(&home, "dev-alpha-0a1b2c", Some("dev-alpha-0a1b2c"), false)
                .unwrap(),
            ProfileFile::NotManaged,
            "a worktree build serves MAIA_PROFILE as its channel profile"
        );
        assert!(!home.join("profiles").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_relative_or_empty_home_is_not_provisioned() {
        // Nothing is removed outside the folder this test created: the
        // empty home is the working directory, and a folder already at the
        // profile's name, here with a file in it, stays as it is.
        let profile = "relative-home-test";
        let target = scratch("relative-home");
        fs::create_dir_all(target.join("profiles").join(profile)).unwrap();
        fs::write(target.join("profiles").join(profile).join("keep"), "").unwrap();
        let relative = PathBuf::from("../".repeat(64)).join(target.strip_prefix("/").unwrap());
        assert!(relative.is_relative());
        for home in [PathBuf::new(), relative] {
            let file = own(&home, profile);
            let there = fs::symlink_metadata(&file).is_ok();
            let result = ensure_channel_profile(&home, profile, Some(profile), true);
            assert_eq!(result.unwrap(), ProfileFile::NotManaged, "home {home:?}");
            assert!(there || !file.exists(), "home {home:?} wrote {file:?}");
        }
        assert!(target.join("profiles").join(profile).join("keep").exists());
        let _ = fs::remove_dir_all(&target);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_profile_folder_is_refused() {
        let home = scratch("linked");
        let elsewhere = scratch("linked-elsewhere");
        let refused =
            |home: &Path| ensure_channel_profile(home, "nightly", Some("nightly"), true).is_err();
        fs::write(home.join("config.toml"), "[log]\nlevel = \"warn\"\n").unwrap();
        fs::create_dir(home.join("profiles")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join("profiles").join("nightly")).unwrap();
        assert!(refused(&home));
        assert_eq!(
            fs::read_dir(&elsewhere).unwrap().count(),
            0,
            "nothing written through a link"
        );
        // A file already behind the link is refused too, and keeps its bytes.
        fs::write(elsewhere.join("config.toml"), "kept\n").unwrap();
        assert!(refused(&home));
        assert_eq!(
            fs::read_to_string(elsewhere.join("config.toml")).unwrap(),
            "kept\n"
        );
        fs::remove_file(home.join("profiles").join("nightly")).unwrap();
        fs::remove_dir(home.join("profiles")).unwrap();
        fs::remove_file(elsewhere.join("config.toml")).unwrap();
        std::os::unix::fs::symlink(&elsewhere, home.join("profiles")).unwrap();
        assert!(refused(&home));
        assert_eq!(
            fs::read_dir(&elsewhere).unwrap().count(),
            0,
            "nothing written through a link"
        );
        fs::create_dir(elsewhere.join("nightly")).unwrap();
        fs::write(elsewhere.join("nightly").join("config.toml"), "kept\n").unwrap();
        assert!(refused(&home));
        assert_eq!(
            fs::read_to_string(elsewhere.join("nightly").join("config.toml")).unwrap(),
            "kept\n"
        );
        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&elsewhere);
        // A checked folder moved away after the checks, a link in its place:
        // refused, and nothing is written where either now is.
        for swap in [swap_profile_folder as fn(&Path), swap_profiles_folder] {
            let home = scratch("swapped");
            fs::create_dir(elsewhere_of(&home)).unwrap();
            fs::write(home.join("config.toml"), "[log]\nlevel = \"warn\"\n").unwrap();
            MEANWHILE.with(|change| change.set(Some(swap)));
            assert!(ensure_channel_profile(&home, "nightly", Some("nightly"), true).is_err());
            for folder in [elsewhere_of(&home), moved_of(&home)] {
                let left: Vec<_> = walk(&folder);
                assert_eq!(left, Vec::<PathBuf>::new(), "nothing written in {folder:?}");
            }
            let _ = fs::remove_dir_all(elsewhere_of(&home));
            let _ = fs::remove_dir_all(moved_of(&home));
            let _ = fs::remove_dir_all(&home);
        }
    }

    /// The files under `folder`, at any depth.
    fn walk(folder: &Path) -> Vec<PathBuf> {
        fs::read_dir(folder)
            .unwrap()
            .flat_map(|entry| {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path)
                } else {
                    vec![path]
                }
            })
            .collect()
    }

    /// Where a swap moves the checked folder, beside the home.
    fn moved_of(home: &Path) -> PathBuf {
        PathBuf::from(format!("{}-moved", home.display()))
    }

    /// The folder a swap points the profile folder at, beside the home.
    fn elsewhere_of(home: &Path) -> PathBuf {
        PathBuf::from(format!("{}-elsewhere", home.display()))
    }

    /// Moves the checked profile folder out of the home and puts a link in
    /// its place.
    fn swap_profile_folder(home: &Path) {
        let folder = home.join("profiles").join("nightly");
        fs::rename(&folder, moved_of(home)).unwrap();
        std::os::unix::fs::symlink(elsewhere_of(home), &folder).unwrap();
    }

    /// Moves the checked `profiles` folder out of the home and puts a link
    /// in its place.
    fn swap_profiles_folder(home: &Path) {
        let folder = home.join("profiles");
        fs::rename(&folder, moved_of(home)).unwrap();
        std::os::unix::fs::symlink(elsewhere_of(home), &folder).unwrap();
    }
}
