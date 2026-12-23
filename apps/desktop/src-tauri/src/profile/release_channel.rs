//! The release channel this app was built as: Stable, Nightly or Dev. One
//! file, `channels.json`, names each channel's app name, bundle identifier,
//! icons, profile and Maia home; the build writes the first three into the
//! bundle, and the shell reads the rest here by the identifier it was built
//! with. A channel only picks defaults: `MAIA_PROFILE` and `MAIA_HOME` still
//! win, so two channels reach two Nodes unless a person points them at one.
//!
//! An identifier the table does not list (a worktree's `pnpm dev:desktop`, a
//! hand-made build) has no defaults: it runs only on the `MAIA_PROFILE` and
//! `MAIA_HOME` it is given, never a listed channel's, and refuses to start
//! otherwise. It never falls back to Stable, whose profile and home hold the
//! person's own data.

use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

const CHANNELS: &str = include_str!("../../channels.json");
const CHANNELS_SCHEMA: &str = "maia.desktop-channels/v1";

/// What the page may show: Stable shows nothing, the others a badge.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelName {
    Stable,
    Nightly,
    Dev,
}

/// The parts of one channel the shell uses at run time.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub struct Channel {
    pub channel: ChannelName,
    pub identifier: String,
    /// The profile the app serves when `MAIA_PROFILE` is unset.
    pub profile: String,
    /// The Maia home, relative to the user's home, when `MAIA_HOME` is unset.
    /// Empty for an unlisted identifier, which runs on its `MAIA_HOME` alone.
    pub home: String,
}

#[derive(Deserialize)]
struct Table {
    schema: String,
    channels: Vec<Channel>,
}

fn table() -> Vec<Channel> {
    let table: Table = serde_json::from_str(CHANNELS).expect("channels.json is valid");
    assert_eq!(table.schema, CHANNELS_SCHEMA, "channels.json schema");
    table.channels
}

impl Channel {
    /// The channel the app built with `identifier` serves. `profile` and
    /// `maia_home` are `MAIA_PROFILE` and `MAIA_HOME`; `homes` are the user's
    /// home folders (`HOME` and the account's own), where the listed channels'
    /// Maia homes live. A listed identifier is its channel. An unlisted one is
    /// a Dev build with no defaults: it needs both settings, and neither may
    /// be a listed channel's, so it never opens the person's own data. The
    /// error is what to tell the person who started it.
    pub fn resolve(
        identifier: &str,
        profile: Option<OsString>,
        maia_home: Option<OsString>,
        homes: &[PathBuf],
    ) -> Result<Self, String> {
        let channels = table();
        if let Some(channel) = channels.iter().find(|c| c.identifier == identifier) {
            return Ok(channel.clone());
        }
        let refuse = |why: &str| {
            Err(format!(
                "the app identifier '{identifier}' is not in channels.json, so it has no profile or Maia home of its own, and {why}. Start it with MAIA_PROFILE and MAIA_HOME naming its own profile and Maia home (`pnpm dev:desktop` in a worktree sets both)."
            ))
        };
        let Some(profile) = profile
            .and_then(|value| value.into_string().ok())
            .filter(|value| crate::profile::profile_setting::valid_profile_name(value))
        else {
            return refuse("MAIA_PROFILE names no valid profile");
        };
        let Some(maia_home) = maia_home.map(PathBuf::from).filter(|p| p.is_absolute()) else {
            return refuse("MAIA_HOME names no absolute folder");
        };
        if !homes.iter().any(|home| home.is_absolute()) {
            return refuse("no home folder is known to check MAIA_HOME against");
        }
        if let Some(taken) = channels.iter().find(|channel| {
            channel.profile.eq_ignore_ascii_case(&profile)
                || homes
                    .iter()
                    .filter(|home| home.is_absolute())
                    .any(|home| same_folder(&home.join(&channel.home), &maia_home))
        }) {
            return refuse(&format!(
                "its MAIA_PROFILE or MAIA_HOME is the one of {}, a listed channel's",
                taken.identifier
            ));
        }
        Ok(Self {
            channel: ChannelName::Dev,
            identifier: identifier.to_owned(),
            profile,
            home: String::new(),
        })
    }

    /// The Maia home to set as `MAIA_HOME` for this process and every child:
    /// none when `MAIA_HOME` is already set (it wins) or no absolute home is
    /// known (the shell then reports no home, as before).
    pub fn default_home(
        &self,
        maia_home: Option<OsString>,
        home: Option<OsString>,
    ) -> Option<PathBuf> {
        if maia_home.is_some() {
            return None;
        }
        home.map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .map(|path| path.join(&self.home))
    }
}

/// Whether two paths name one folder: by disk and file number when both
/// exist (through `..`, links and letter case), else by their text, ignoring
/// ASCII case as the default macOS disk does.
fn same_folder(left: &Path, right: &Path) -> bool {
    #[cfg(unix)]
    if let (Ok(left), Ok(right)) = (left.metadata(), right.metadata()) {
        use std::os::unix::fs::MetadataExt;
        return (left.dev(), left.ino()) == (right.dev(), right.ino());
    }
    let text = |path: &Path| path.components().collect::<PathBuf>();
    text(left)
        .to_string_lossy()
        .eq_ignore_ascii_case(&text(right).to_string_lossy())
}

/// The account's own home folder, whatever `HOME` says.
#[cfg(unix)]
pub fn account_home() -> Option<PathBuf> {
    use std::{ffi::CStr, os::unix::ffi::OsStrExt};
    // SAFETY: getpwuid returns null or a record valid until the next call;
    // the home is copied out at once, before any other thread starts.
    unsafe {
        let record = libc::getpwuid(libc::geteuid());
        if record.is_null() || (*record).pw_dir.is_null() {
            return None;
        }
        let home = CStr::from_ptr((*record).pw_dir).to_bytes();
        Some(PathBuf::from(std::ffi::OsStr::from_bytes(home)))
    }
}

#[cfg(not(unix))]
pub fn account_home() -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_channel_has_its_own_identifier_profile_and_home() {
        let channels = table();
        let names: Vec<_> = channels.iter().map(|c| c.channel).collect();
        assert_eq!(
            names,
            [ChannelName::Stable, ChannelName::Nightly, ChannelName::Dev]
        );
        for field in [
            |c: &Channel| c.identifier.clone(),
            |c: &Channel| c.profile.clone(),
            |c: &Channel| c.home.clone(),
        ] {
            let mut values: Vec<_> = channels.iter().map(field).collect();
            values.sort();
            values.dedup();
            assert_eq!(values.len(), channels.len());
        }
        for channel in &channels {
            assert!(crate::profile::profile_setting::valid_profile_name(
                &channel.profile
            ));
            assert!(channel.home.starts_with(".maia") && !channel.home.contains('/'));
        }
    }

    /// The channel `identifier` resolves to with no `MAIA_PROFILE` or `MAIA_HOME`.
    fn listed(identifier: &str) -> Channel {
        Channel::resolve(identifier, None, None, &[PathBuf::from("/Users/a")])
            .expect("a listed channel")
    }

    /// What an unlisted identifier resolves to with these settings.
    fn unlisted(profile: Option<&str>, maia_home: Option<&str>) -> Result<Channel, String> {
        Channel::resolve(
            "dev.maia.desktop.worktree.dev-one-abc123",
            profile.map(OsString::from),
            maia_home.map(OsString::from),
            &[PathBuf::from("/Users/a")],
        )
    }

    #[test]
    fn stable_keeps_the_identity_it_had_before_channels() {
        let stable = listed("dev.maia.desktop");
        assert_eq!(stable.channel, ChannelName::Stable);
        assert_eq!(stable.profile, "default");
        assert_eq!(stable.home, ".maia");
    }

    #[test]
    fn the_identifier_picks_the_channel() {
        let nightly = listed("dev.maia.desktop.nightly");
        assert_eq!(nightly.channel, ChannelName::Nightly);
        assert_eq!(nightly.profile, "nightly");
        assert_eq!(nightly.home, ".maia-nightly");
        let dev = listed("dev.maia.desktop.dev");
        assert_eq!(
            (dev.channel, dev.profile.as_str()),
            (ChannelName::Dev, "dev")
        );
    }

    #[test]
    fn an_unlisted_identifier_never_falls_back_to_stable() {
        for (profile, maia_home) in [
            (None, None),
            (Some("dev-one-abc123"), None),
            (None, Some("/w/.cache/dev/maia-home")),
            (Some(""), Some("/w/.cache/dev/maia-home")),
            (Some("../x"), Some("/w/.cache/dev/maia-home")),
            (Some("dev-one-abc123"), Some("relative")),
        ] {
            let refused = unlisted(profile, maia_home).expect_err("refused");
            assert!(refused.contains("channels.json"), "{refused}");
            assert!(
                refused.contains("'dev.maia.desktop.worktree.dev-one-abc123'"),
                "{refused}"
            );
        }
    }

    #[test]
    fn an_unlisted_identifier_never_serves_a_listed_channels_profile_or_home() {
        for profile in ["default", "nightly", "dev", "Default", "DEV"] {
            let refused = unlisted(Some(profile), Some("/w/.cache/dev/maia-home")).unwrap_err();
            assert!(refused.contains("a listed channel's"), "{refused}");
        }
        for home in [
            "/Users/a/.maia",
            "/Users/a/.maia-dev/",
            "/Users/a/./.maia-nightly",
            "/Users/a/.MAIA",
        ] {
            let refused = unlisted(Some("dev-one-abc123"), Some(home)).unwrap_err();
            assert!(refused.contains("a listed channel's"), "{refused}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_existing_channel_home_is_refused_by_any_path_to_it() {
        let root = std::env::temp_dir().join(format!("maia-channel-{}", std::process::id()));
        let home = root.join("home");
        std::fs::create_dir_all(home.join(".maia")).unwrap();
        std::fs::create_dir_all(root.join("x")).unwrap();
        std::os::unix::fs::symlink(home.join(".maia"), root.join("link")).unwrap();
        for path in [root.join("x/../home/.maia"), root.join("link")] {
            let refused = Channel::resolve(
                "com.example.hand-made",
                Some("dev-one-abc123".into()),
                Some(path.into_os_string()),
                &[PathBuf::from("/elsewhere"), home.clone()],
            )
            .unwrap_err();
            assert!(refused.contains("a listed channel's"), "{refused}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_unlisted_identifier_with_no_known_home_is_refused() {
        for homes in [vec![], vec![PathBuf::from("relative")]] {
            let refused = Channel::resolve(
                "com.example.hand-made",
                Some("dev-one-abc123".into()),
                Some("/w/.cache/dev/maia-home".into()),
                &homes,
            )
            .unwrap_err();
            assert!(refused.contains("no home folder"), "{refused}");
        }
    }

    #[test]
    fn the_account_home_is_known_whatever_home_says() {
        assert!(account_home().is_some_and(|home| home.is_absolute()));
    }

    #[test]
    fn an_unlisted_identifier_serves_its_own_profile_and_home_as_dev() {
        let own = unlisted(Some("dev-one-abc123"), Some("/w/.cache/dev/maia-home")).unwrap();
        assert_eq!(own.channel, ChannelName::Dev);
        assert_eq!(own.identifier, "dev.maia.desktop.worktree.dev-one-abc123");
        assert_eq!(own.profile, "dev-one-abc123");
        assert_eq!(
            own.default_home(
                Some("/w/.cache/dev/maia-home".into()),
                Some("/Users/a".into())
            ),
            None
        );
    }

    #[test]
    fn maia_home_wins_over_the_channel_home() {
        let nightly = listed("dev.maia.desktop.nightly");
        assert_eq!(
            nightly.default_home(None, Some("/Users/a".into())),
            Some(PathBuf::from("/Users/a/.maia-nightly"))
        );
        assert_eq!(
            nightly.default_home(Some("/tmp/h".into()), Some("/Users/a".into())),
            None
        );
        assert_eq!(nightly.default_home(None, Some("relative".into())), None);
        assert_eq!(nightly.default_home(None, None), None);
    }

    #[test]
    fn the_channel_name_is_what_the_page_reads() {
        assert_eq!(
            serde_json::to_value(ChannelName::Nightly).unwrap(),
            "nightly"
        );
    }
}
