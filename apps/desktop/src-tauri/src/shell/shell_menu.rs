//! The native macOS menu bar. The page owns the command table (one name and
//! one shortcut per command, the table the launcher reads); the shell owns
//! only the native chrome around it. At start the bar holds the app menu,
//! Edit, Window and Help, all predefined, so Cmd+C, Cmd+V and Cmd+Q work
//! before the page loads; About is the system's own panel, and Help opens
//! the docs through a native helper with one fixed address. When the page
//! binds (`shell_menu_bind`) it sends its app, File, View, Go and Help
//! commands read from that table; the shell rebuilds the bar with them and
//! sends the id of a clicked command back on the page's channel, and the
//! page runs it as the launcher would. The shell keeps no list of commands
//! of its own. Other platforms keep no menu bar.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{ipc::Channel, State, WebviewWindow};

use crate::node::node_bridge::{validate_window, BridgeError, BridgeErrorReason};

/// The menu id of a page command is this prefix and the command's id.
const PAGE_PREFIX: &str = "page:";
const DOCS_ID: &str = "shell:docs";
const MAX_COMMANDS: usize = 32;
const MAX_ID_BYTES: usize = 40;
const MAX_LABEL_CHARS: usize = 64;
const MAX_KEYS: usize = 4;
/// Keys the predefined items hold (Edit, Hide, Quit, Close, Minimize): a page
/// command never takes them.
const RESERVED_KEYS: [&str; 9] = ["A", "C", "H", "M", "Q", "V", "W", "X", "Z"];

/// One command as the page's table names it: its id, its label and its keys
/// (`["Mod", "K"]`). A chord on Mod becomes the item's shortcut; plain keys
/// and sequences (`["G", "P"]`) stay page shortcuts and show none here.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PageCommand {
    pub id: String,
    pub label: String,
    pub keys: Vec<String>,
}

/// The page's commands per menu, in the order the menus show them.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PageMenus {
    /// Settings, below About in the app menu.
    pub app: Vec<PageCommand>,
    pub file: Vec<PageCommand>,
    pub view: Vec<PageCommand>,
    pub go: Vec<PageCommand>,
    /// Above the docs link.
    pub help: Vec<PageCommand>,
}

/// A native item the system provides, with its own label and shortcut.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Predefined {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Minimize,
    Zoom,
    Fullscreen,
    CloseWindow,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Entry {
    Command {
        id: String,
        label: String,
        accelerator: Option<String>,
    },
    Predefined(Predefined),
    Separator,
    Docs,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Section {
    pub title: &'static str,
    pub entries: Vec<Entry>,
}

/// What the shell sends the page when a person picks one of its commands.
#[derive(Clone, Debug, Serialize)]
pub struct MenuClick {
    pub command: String,
}

/// The channel of the page that bound the bar last; a reload binds again.
#[derive(Default)]
pub struct ShellMenu {
    clicks: Mutex<Option<Channel<MenuClick>>>,
}

fn invalid() -> BridgeError {
    BridgeError::new(
        BridgeErrorReason::BoundsExceeded,
        "The shell menu refused the page's commands.",
    )
}

fn valid_id(id: &str) -> bool {
    id.len() <= MAX_ID_BYTES
        && id.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_label(label: &str) -> bool {
    let count = label.chars().count();
    (1..=MAX_LABEL_CHARS).contains(&count) && !label.chars().any(char::is_control)
}

impl PageMenus {
    fn all(&self) -> impl Iterator<Item = &PageCommand> {
        [&self.app, &self.file, &self.view, &self.go, &self.help]
            .into_iter()
            .flatten()
    }

    /// Bounded, well-formed and each id once, so a click names one command.
    pub fn validate(&self) -> Result<(), BridgeError> {
        let mut ids = std::collections::HashSet::new();
        let fits = self.all().count() <= MAX_COMMANDS
            && self.all().all(|command| {
                valid_id(&command.id)
                    && valid_label(&command.label)
                    && command.keys.len() <= MAX_KEYS
                    && command.keys.iter().all(|key| (1..=8).contains(&key.len()))
                    && ids.insert(command.id.as_str())
            });
        if fits {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}

/// The native shortcut of `keys`: `Mod` (Cmd on macOS) with an optional
/// Shift and one letter, digit or `[ ] , . / ;`; none for any other keys or
/// a key a predefined item holds.
pub fn accelerator(keys: &[String]) -> Option<String> {
    let (key, modifiers) = keys.split_last()?;
    let single = key.chars().count() == 1
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "[],./;".contains(c));
    let modifiers: Vec<&str> = modifiers.iter().map(String::as_str).collect();
    let prefix = match modifiers.as_slice() {
        ["Mod"] => "CmdOrCtrl",
        ["Mod", "Shift"] => "CmdOrCtrl+Shift",
        _ => return None,
    };
    let key = key.to_ascii_uppercase();
    (single && !RESERVED_KEYS.contains(&key.as_str())).then(|| format!("{prefix}+{key}"))
}

fn commands(commands: &[PageCommand]) -> Vec<Entry> {
    commands
        .iter()
        .map(|command| Entry::Command {
            id: command.id.clone(),
            label: command.label.clone(),
            accelerator: accelerator(&command.keys),
        })
        .collect()
}

/// The bar, menu by menu: the predefined parts alone until the page binds,
/// then its commands between them.
pub fn plan(page: Option<&PageMenus>) -> Vec<Section> {
    use Predefined::*;
    let empty = PageMenus::default();
    let page_menus = page.unwrap_or(&empty);
    let mut app = vec![Entry::Predefined(About), Entry::Separator];
    app.extend(commands(&page_menus.app));
    if !page_menus.app.is_empty() {
        app.push(Entry::Separator);
    }
    app.extend([
        Entry::Predefined(Services),
        Entry::Separator,
        Entry::Predefined(Hide),
        Entry::Predefined(HideOthers),
        Entry::Predefined(ShowAll),
        Entry::Separator,
        Entry::Predefined(Quit),
    ]);
    let edit = [Undo, Redo]
        .map(Entry::Predefined)
        .into_iter()
        .chain([Entry::Separator])
        .chain([Cut, Copy, Paste, SelectAll].map(Entry::Predefined))
        .collect();
    let window = vec![
        Entry::Predefined(Minimize),
        Entry::Predefined(Zoom),
        Entry::Predefined(Fullscreen),
        Entry::Separator,
        Entry::Predefined(CloseWindow),
    ];
    let mut help = commands(&page_menus.help);
    if !help.is_empty() {
        help.push(Entry::Separator);
    }
    help.push(Entry::Docs);
    let page_section = |title, list: &[PageCommand]| {
        (page.is_some() && !list.is_empty()).then(|| Section {
            title,
            entries: commands(list),
        })
    };
    [
        Some(Section {
            title: "Maia",
            entries: app,
        }),
        page_section("File", &page_menus.file),
        Some(Section {
            title: "Edit",
            entries: edit,
        }),
        page_section("View", &page_menus.view),
        page_section("Go", &page_menus.go),
        Some(Section {
            title: "Window",
            entries: window,
        }),
        Some(Section {
            title: "Help",
            entries: help,
        }),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// The page command a native menu id names, if it names one.
pub fn page_command(menu_id: &str) -> Option<&str> {
    menu_id.strip_prefix(PAGE_PREFIX).filter(|id| valid_id(id))
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use tauri::{
        menu::{Menu, MenuItem, PredefinedMenuItem, Submenu, SubmenuBuilder},
        AppHandle, Runtime,
    };

    fn predefined<R: Runtime>(
        app: &AppHandle<R>,
        item: Predefined,
    ) -> tauri::Result<PredefinedMenuItem<R>> {
        match item {
            Predefined::About => PredefinedMenuItem::about(app, None, None),
            Predefined::Services => PredefinedMenuItem::services(app, None),
            Predefined::Hide => PredefinedMenuItem::hide(app, None),
            Predefined::HideOthers => PredefinedMenuItem::hide_others(app, None),
            Predefined::ShowAll => PredefinedMenuItem::show_all(app, None),
            Predefined::Quit => PredefinedMenuItem::quit(app, None),
            Predefined::Undo => PredefinedMenuItem::undo(app, None),
            Predefined::Redo => PredefinedMenuItem::redo(app, None),
            Predefined::Cut => PredefinedMenuItem::cut(app, None),
            Predefined::Copy => PredefinedMenuItem::copy(app, None),
            Predefined::Paste => PredefinedMenuItem::paste(app, None),
            Predefined::SelectAll => PredefinedMenuItem::select_all(app, None),
            Predefined::Minimize => PredefinedMenuItem::minimize(app, None),
            Predefined::Zoom => PredefinedMenuItem::maximize(app, None),
            Predefined::Fullscreen => PredefinedMenuItem::fullscreen(app, None),
            Predefined::CloseWindow => PredefinedMenuItem::close_window(app, None),
        }
    }

    fn submenu<R: Runtime>(app: &AppHandle<R>, section: &Section) -> tauri::Result<Submenu<R>> {
        let mut builder = SubmenuBuilder::new(app, section.title);
        for entry in &section.entries {
            builder = match entry {
                Entry::Command {
                    id,
                    label,
                    accelerator,
                } => builder.item(&MenuItem::with_id(
                    app,
                    format!("{PAGE_PREFIX}{id}"),
                    label,
                    true,
                    accelerator.as_deref(),
                )?),
                Entry::Predefined(item) => builder.item(&predefined(app, *item)?),
                Entry::Separator => builder.separator(),
                Entry::Docs => builder.text(DOCS_ID, "Maia Documentation"),
            };
        }
        builder.build()
    }

    pub fn menu<R: Runtime>(app: &AppHandle<R>, sections: &[Section]) -> tauri::Result<Menu<R>> {
        let menu = Menu::new(app)?;
        for section in sections {
            menu.append(&submenu(app, section)?)?;
        }
        Ok(menu)
    }
}

/// The bar before the page binds: the predefined parts and the docs link.
#[cfg(target_os = "macos")]
pub fn startup_menu<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> tauri::Result<tauri::menu::Menu<R>> {
    native::menu(app, &plan(None))
}

/// Answers a click: a page command goes to the page that bound the bar, the
/// docs link to the person's browser.
pub fn clicked(menu: &ShellMenu, menu_id: &str) {
    if menu_id == DOCS_ID {
        open_docs();
    } else if let Some(command) = page_command(menu_id) {
        let clicks = menu.clicks.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(clicks) = clicks.as_ref() {
            let _ = clicks.send(MenuClick {
                command: command.to_owned(),
            });
        }
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn maia_macos_open_docs();
}

/// Opens the docs in the person's browser; only the macOS bar has the item.
fn open_docs() {
    // SAFETY: the helper takes no input and opens one fixed address.
    #[cfg(target_os = "macos")]
    unsafe {
        maia_macos_open_docs();
    }
}

/// The page binds the bar to its commands: the shell rebuilds the macOS menu
/// bar with them and sends each click's command id on `clicks`. A later
/// bind (a reload) replaces the commands and the channel. Other platforms
/// keep no menu bar and only check the commands.
#[tauri::command]
pub fn shell_menu_bind(
    window: WebviewWindow,
    menu: State<'_, ShellMenu>,
    menus: PageMenus,
    clicks: Channel<MenuClick>,
) -> Result<(), BridgeError> {
    validate_window(&window)?;
    menus.validate()?;
    #[cfg(target_os = "macos")]
    {
        let app = window.app_handle();
        let bar = native::menu(app, &plan(Some(&menus))).map_err(|_| invalid())?;
        app.set_menu(bar).map_err(|_| invalid())?;
    }
    *menu.clicks.lock().unwrap_or_else(|e| e.into_inner()) = Some(clicks);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(id: &str, keys: &[&str]) -> PageCommand {
        PageCommand {
            id: id.to_owned(),
            label: format!("Label of {id}"),
            keys: keys.iter().map(|key| (*key).to_owned()).collect(),
        }
    }

    fn page() -> PageMenus {
        PageMenus {
            app: vec![command("settings", &["Mod", ","])],
            file: vec![command("new-session", &["N"]), command("new-goal", &[])],
            view: vec![command("launcher", &["Mod", "K"])],
            go: vec![
                command("go-projects", &["G", "P"]),
                command("go-back", &["Mod", "["]),
            ],
            help: vec![command("shortcuts", &["?"])],
        }
    }

    fn titled<'a>(sections: &'a [Section], title: &str) -> &'a Section {
        sections.iter().find(|s| s.title == title).expect(title)
    }

    fn command_ids(section: &Section) -> Vec<&str> {
        section
            .entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::Command { id, .. } => Some(id.as_str()),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn edit_holds_the_predefined_items_before_and_after_the_page_binds() {
        use Predefined::*;
        for bar in [plan(None), plan(Some(&page()))] {
            assert_eq!(
                titled(&bar, "Edit").entries,
                vec![
                    Entry::Predefined(Undo),
                    Entry::Predefined(Redo),
                    Entry::Separator,
                    Entry::Predefined(Cut),
                    Entry::Predefined(Copy),
                    Entry::Predefined(Paste),
                    Entry::Predefined(SelectAll),
                ]
            );
            let app = &titled(&bar, "Maia").entries;
            assert_eq!(app.first(), Some(&Entry::Predefined(About)));
            assert!(
                app.contains(&Entry::Predefined(Quit)) && app.contains(&Entry::Predefined(Hide))
            );
            assert!(titled(&bar, "Window")
                .entries
                .contains(&Entry::Predefined(Minimize)));
            assert_eq!(titled(&bar, "Help").entries.last(), Some(&Entry::Docs));
        }
    }

    #[test]
    fn the_bar_lists_exactly_the_pages_commands_in_its_menus_and_order() {
        let bar = plan(Some(&page()));
        let titles: Vec<_> = bar.iter().map(|s| s.title).collect();
        assert_eq!(
            titles,
            ["Maia", "File", "Edit", "View", "Go", "Window", "Help"]
        );
        assert_eq!(command_ids(titled(&bar, "Maia")), ["settings"]);
        assert_eq!(
            command_ids(titled(&bar, "File")),
            ["new-session", "new-goal"]
        );
        assert_eq!(command_ids(titled(&bar, "View")), ["launcher"]);
        assert_eq!(command_ids(titled(&bar, "Go")), ["go-projects", "go-back"]);
        assert_eq!(command_ids(titled(&bar, "Help")), ["shortcuts"]);
        let before: Vec<_> = plan(None).iter().map(|s| s.title).collect();
        assert_eq!(before, ["Maia", "Edit", "Window", "Help"]);
    }

    #[test]
    fn only_a_chord_on_mod_becomes_a_native_shortcut() {
        let keys = |keys: &[&str]| accelerator(&command("x", keys).keys);
        assert_eq!(keys(&["Mod", "K"]), Some("CmdOrCtrl+K".to_owned()));
        assert_eq!(keys(&["Mod", ","]), Some("CmdOrCtrl+,".to_owned()));
        assert_eq!(keys(&["Mod", "["]), Some("CmdOrCtrl+[".to_owned()));
        assert_eq!(
            keys(&["Mod", "Shift", "n"]),
            Some("CmdOrCtrl+Shift+N".to_owned())
        );
        for plain in [
            &["N"][..],
            &["G", "P"],
            &["?"],
            &["Ctrl", "`"],
            &["Shift", "Enter"],
            &["Mod", "Enter"],
            &[],
        ] {
            assert_eq!(keys(plain), None, "{plain:?}");
        }
        for reserved in ["C", "V", "X", "Z", "A", "Q", "W", "H", "M"] {
            assert_eq!(keys(&["Mod", reserved]), None, "{reserved}");
        }
    }

    #[test]
    fn the_page_commands_are_bounded_and_named_once() {
        assert!(page().validate().is_ok());
        let refused = |change: fn(&mut PageMenus)| {
            let mut menus = page();
            change(&mut menus);
            menus.validate().is_err()
        };
        assert!(refused(|m| m.file.push(command("new-session", &[]))));
        assert!(refused(|m| m.file.push(command("New", &[]))));
        assert!(refused(|m| m.file.push(command("page:x", &[]))));
        assert!(refused(|m| m.file[0].label = String::new()));
        assert!(refused(|m| m.file[0].label = "x".repeat(65)));
        assert!(refused(|m| m.file[0].label = "a\nb".to_owned()));
        assert!(refused(|m| m.file[0].keys = vec!["Mod".to_owned(); 5]));
        assert!(refused(
            |m| m.go = (0..40).map(|i| command(&format!("go-{i}"), &[])).collect()
        ));
        let unknown = serde_json::from_value::<PageMenus>(serde_json::json!({
            "app": [], "file": [], "view": [], "go": [], "help": [], "extra": []
        }));
        assert!(unknown.is_err());
    }

    #[test]
    fn a_click_names_a_page_command_or_nothing() {
        assert_eq!(page_command("page:new-session"), Some("new-session"));
        assert_eq!(page_command("page:New"), None);
        assert_eq!(page_command(DOCS_ID), None);
        assert_eq!(page_command("new-session"), None);
        // No page bound yet: a click goes nowhere and nothing fails.
        clicked(&ShellMenu::default(), "page:new-session");
    }
}
