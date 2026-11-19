# Changelog

All notable changes to Maia are listed here in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) form, and Maia ships canary releases only. The canary release workflow writes each release heading at its canary tag, so this copy on main holds none: read the headings in the copy at a tag.

## [Unreleased]

## [0.1.0-canary.65] - 2026-11-19

### Added

- fail an install whose Node would not survive a reboot (ZU-C) (#183)
- report Session activity and the latest turn state, and wait on an activity (E5) (#201)
- canary updater with verified npm release fetch (ZU2a) (#185)

### Changed

- add the zero-impact update recovery contract and spike results (ZU0) (#184)
- name the executor ids from one leaf scope (H2, slice 2) (#339)
- plan IMG-1 Node image, REC-1 restore and SLEEP-1 idle wake (#340)
- add the first public pages and the docs contract check (DOCS-1a) (#341)

### Fixed

- show why a saturated Session create was refused (E9) (#202)

[Unreleased]: https://github.com/vllnt/maia/compare/v0.1.0-canary.65...HEAD
[0.1.0-canary.65]: https://github.com/vllnt/maia/compare/v0.1.0-canary.64...v0.1.0-canary.65
