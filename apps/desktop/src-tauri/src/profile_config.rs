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

use std::fs;
use std::io::{self, Write};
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
/// launch directory.
pub(crate) fn ensure_channel_profile(
    home: &Path,
    channel_profile: &str,
    served: Option<&str>,
    listed: bool,
) -> io::Result<ProfileFile> {
    if !home.is_absolute()
        || !listed
        || channel_profile == "default"
        || served != Some(channel_profile)
    {
        return Ok(ProfileFile::NotManaged);
    }
    let profiles = home.join("profiles");
    let folder = profiles.join(channel_profile);
    let path = folder.join("config.toml");
    // A linked folder would put the file outside the home: refused, even
    // when a file is already there.
    for part in [&profiles, &folder] {
        if fs::symlink_metadata(part).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{} is a symbolic link", part.display()),
            ));
        }
    }
    // A link or anything else at the name counts as there: never replaced.
    if fs::symlink_metadata(&path).is_ok() {
        return Ok(ProfileFile::Kept(path));
    }
    private_folder(&folder)?;
    let (text, copied) = match fs::read(home.join("config.toml")) {
        Ok(text) => (text, true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (Vec::new(), false),
        Err(error) => return Err(error),
    };
    let draft = folder.join(format!(
        ".config.toml.{}.{}.draft",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos())
    ));
    write_private(&draft, &text)?;
    // Linking fails when the name was taken meanwhile, so a file another
    // process wrote first is kept, never overwritten.
    let linked = fs::hard_link(&draft, &path);
    let _ = fs::remove_file(&draft);
    match linked {
        Ok(()) => Ok(ProfileFile::Created { path, copied }),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(ProfileFile::Kept(path)),
        Err(error) => Err(error),
    }
}

fn private_folder(folder: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(folder)
}

fn write_private(path: &Path, text: &[u8]) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    // Only a draft this call created is removed: a name taken before the
    // open belongs to someone else.
    file.write_all(text)
        .and_then(|()| file.sync_all())
        .inspect_err(|_| {
            let _ = fs::remove_file(path);
        })
}

#[cfg(test)]
mod tests {
    use super::*;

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
    }
}
