//! The release channel this app was built as: Stable, Nightly or Dev. One
//! file, `channels.json`, names each channel's app name, bundle identifier,
//! icons, profile and Maia home; the build writes the first three into the
//! bundle, and the shell reads the rest here by the identifier it was built
//! with. A channel only picks defaults: `MAIA_PROFILE` and `MAIA_HOME` still
//! win, so two channels reach two Nodes unless a person points them at one.

use serde::{Deserialize, Serialize};
use std::{ffi::OsString, path::PathBuf};

const CHANNELS: &str = include_str!("../channels.json");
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
    /// The channel built with `identifier`. An identifier the table does not
    /// list is a hand-made build: it keeps the Stable defaults it had before
    /// channels existed.
    pub fn of(identifier: &str) -> Self {
        let channels = table();
        channels
            .iter()
            .find(|channel| channel.identifier == identifier)
            .or_else(|| {
                channels
                    .iter()
                    .find(|channel| channel.channel == ChannelName::Stable)
            })
            .cloned()
            .expect("channels.json lists the stable channel")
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
            assert!(crate::profile_setting::valid_profile_name(&channel.profile));
            assert!(channel.home.starts_with(".maia") && !channel.home.contains('/'));
        }
    }

    #[test]
    fn stable_keeps_the_identity_it_had_before_channels() {
        let stable = Channel::of("dev.maia.desktop");
        assert_eq!(stable.channel, ChannelName::Stable);
        assert_eq!(stable.profile, "default");
        assert_eq!(stable.home, ".maia");
    }

    #[test]
    fn the_identifier_picks_the_channel_and_an_unknown_one_is_stable() {
        let nightly = Channel::of("dev.maia.desktop.nightly");
        assert_eq!(nightly.channel, ChannelName::Nightly);
        assert_eq!(nightly.profile, "nightly");
        assert_eq!(nightly.home, ".maia-nightly");
        let dev = Channel::of("dev.maia.desktop.dev");
        assert_eq!(
            (dev.channel, dev.profile.as_str()),
            (ChannelName::Dev, "dev")
        );
        assert_eq!(
            Channel::of("com.example.custom").channel,
            ChannelName::Stable
        );
    }

    #[test]
    fn maia_home_wins_over_the_channel_home() {
        let nightly = Channel::of("dev.maia.desktop.nightly");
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
