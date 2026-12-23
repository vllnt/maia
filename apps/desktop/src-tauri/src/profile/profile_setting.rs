//! The profile Desktop serves: the shared `MAIA_PROFILE` setting, read the way
//! the CLI reads it, else the release channel's profile (`default` on Stable). The Desktop-only `MAIA_DESKTOP_PROFILE` it replaced never
//! selects a profile; while it is still set, Desktop says so once at launch.

use std::ffi::OsString;

#[cfg(test)]
pub(crate) const DEFAULT_PROFILE: &str = "default";
const MAX_PROFILE_BYTES: usize = 64;

const SHARED_VARIABLE: &str = "MAIA_PROFILE";
const REMOVED_VARIABLE: &str = "MAIA_DESKTOP_PROFILE";

/// Said once at launch when the removed variable is set; it never quotes a value.
pub(crate) const REMOVED_VARIABLE_WARNING: &str = "maia-desktop: MAIA_DESKTOP_PROFILE is no longer read. Desktop uses the shared profile setting MAIA_PROFILE, or the default profile when it is unset.";

/// The Node's profile name grammar; the CLI's `--profile` accepts the same names.
pub(crate) fn valid_profile_name(value: &str) -> bool {
    value.len() <= MAX_PROFILE_BYTES
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// The profile Desktop serves and what to say about the environment it read.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct ProfileChoice {
    /// The validated profile name, or `None` when `MAIA_PROFILE` is invalid.
    pub(crate) name: Option<String>,
    pub(crate) warning: Option<&'static str>,
}

/// `MAIA_PROFILE` selects the profile: unset or empty is `fallback` (the
/// channel's profile; on Stable the default profile, as in the CLI), and an
/// invalid or non-Unicode value selects none. The removed
/// `MAIA_DESKTOP_PROFILE` only adds the warning.
pub(crate) fn choose_profile(
    variable: impl Fn(&str) -> Option<OsString>,
    fallback: &str,
) -> ProfileChoice {
    let name = match variable(SHARED_VARIABLE).map(OsString::into_string) {
        None => Some(fallback.to_owned()),
        Some(Ok(value)) if value.is_empty() => Some(fallback.to_owned()),
        Some(Ok(value)) => valid_profile_name(&value).then_some(value),
        Some(Err(_)) => None,
    };
    ProfileChoice {
        name,
        warning: variable(REMOVED_VARIABLE).map(|_| REMOVED_VARIABLE_WARNING),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn choose(environment: &[(&str, &str)]) -> ProfileChoice {
        choose_profile(
            |name| {
                environment
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| OsString::from(value))
            },
            DEFAULT_PROFILE,
        )
    }

    /// The table the CLI's `MAIA_PROFILE` contract test in
    /// `apps/cli/src/cli/cli.test.ts` runs too: a setting and the profile both
    /// clients serve for it (`None`: neither serves one).
    fn shared_cases() -> Vec<(Option<String>, Option<String>)> {
        let case = |setting: Option<&str>, profile: Option<&str>| {
            (setting.map(str::to_owned), profile.map(str::to_owned))
        };
        vec![
            case(None, Some("default")),
            case(Some(""), Some("default")),
            case(Some("work"), Some("work")),
            case(Some("work.dev_1-a"), Some("work.dev_1-a")),
            case(Some("bad/name"), None),
            case(Some("-work"), None),
            case(Some("../work"), None),
            (Some("a".repeat(64)), Some("a".repeat(64))),
            (Some("a".repeat(65)), None),
        ]
    }

    #[test]
    fn one_profile_setting_selects_the_profile_the_cli_serves() {
        for (setting, profile) in shared_cases() {
            let environment: Vec<(&str, &str)> = setting
                .iter()
                .map(|value| (SHARED_VARIABLE, value.as_str()))
                .collect();
            let choice = choose(&environment);
            assert_eq!(choice.name, profile, "{setting:?}");
            assert_eq!(choice.warning, None, "{setting:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_setting_that_is_not_unicode_selects_no_profile() {
        use std::os::unix::ffi::OsStringExt;

        let choice = choose_profile(
            |_| Some(OsString::from_vec(vec![b'w', 0xff])),
            DEFAULT_PROFILE,
        )
        .name;
        assert_eq!(choice, None);
    }

    #[test]
    fn the_removed_variable_warns_and_the_shared_profile_still_wins() {
        for (shared, expected) in [
            (None, Some("default")),
            (Some("work"), Some("work")),
            (Some("bad/name"), None),
        ] {
            let mut environment = vec![(REMOVED_VARIABLE, "legacy")];
            environment.extend(shared.map(|value| (SHARED_VARIABLE, value)));
            let choice = choose(&environment);
            assert_eq!(choice.name.as_deref(), expected, "{shared:?}");
            assert_eq!(choice.warning, Some(REMOVED_VARIABLE_WARNING), "{shared:?}");
        }
    }

    #[test]
    fn the_removed_variable_never_selects_a_profile() {
        let choice = choose(&[(REMOVED_VARIABLE, "legacy")]);
        assert_eq!(choice.name.as_deref(), Some(DEFAULT_PROFILE));
    }

    #[test]
    fn an_unset_setting_selects_the_channel_profile_and_a_set_one_wins() {
        let environment = |value: Option<&'static str>| {
            move |name: &str| (name == SHARED_VARIABLE).then_some(value?.into())
        };
        assert_eq!(
            choose_profile(environment(None), "nightly").name.as_deref(),
            Some("nightly")
        );
        assert_eq!(
            choose_profile(environment(Some("")), "nightly")
                .name
                .as_deref(),
            Some("nightly")
        );
        assert_eq!(
            choose_profile(environment(Some("work")), "nightly")
                .name
                .as_deref(),
            Some("work")
        );
    }

    #[test]
    fn the_warning_names_both_variables_and_no_value() {
        assert!(REMOVED_VARIABLE_WARNING.contains(REMOVED_VARIABLE));
        assert!(REMOVED_VARIABLE_WARNING.contains(SHARED_VARIABLE));
        assert!(!REMOVED_VARIABLE_WARNING.contains("legacy"));
    }
}
