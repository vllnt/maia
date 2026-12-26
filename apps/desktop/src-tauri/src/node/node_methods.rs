//! The reviewed Desktop renderer allowlist and its registry risk classes.
//!
//! `scripts/quality/registry/registry-parity.mjs` checks this table against every
//! protocol feature descriptor with `desktop: "reviewed-renderer-local-node"`:
//! the method sets and each risk class must match exactly.

/// A descriptor risk class; consequential and destructive requests need a
/// native confirmation before dispatch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum DesktopRisk {
    Read,
    Reversible,
    Consequential,
    Destructive,
}

impl DesktopRisk {
    pub(crate) fn requires_native_confirmation(self) -> bool {
        matches!(self, Self::Consequential | Self::Destructive)
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Reversible => "reversible",
            Self::Consequential => "consequential",
            Self::Destructive => "destructive",
        }
    }
}

const DESKTOP_NODE_METHODS: [(&str, DesktopRisk); 207] = [
    ("agents.change.confirm", DesktopRisk::Consequential),
    ("agents.change.preview", DesktopRisk::Reversible),
    ("agents.list", DesktopRisk::Read),
    ("agents.show", DesktopRisk::Read),
    ("approval.list", DesktopRisk::Read),
    ("approval.respond", DesktopRisk::Consequential),
    ("approval.show", DesktopRisk::Read),
    ("board.task.assign", DesktopRisk::Reversible),
    ("board.task.cancel", DesktopRisk::Reversible),
    ("board.task.create", DesktopRisk::Reversible),
    ("board.task.list", DesktopRisk::Read),
    ("board.task.reopen", DesktopRisk::Reversible),
    ("board.task.show", DesktopRisk::Read),
    ("board.task.update", DesktopRisk::Reversible),
    ("connection.create", DesktopRisk::Reversible),
    ("connection.detect", DesktopRisk::Read),
    ("connection.gateway.create", DesktopRisk::Consequential),
    ("connection.github.show", DesktopRisk::Read),
    ("connection.list", DesktopRisk::Read),
    ("connection.login.start", DesktopRisk::Reversible),
    ("connection.models.list", DesktopRisk::Read),
    ("connection.system.confirm", DesktopRisk::Consequential),
    ("connection.system.preview", DesktopRisk::Reversible),
    ("connection.upkeep.confirm", DesktopRisk::Consequential),
    ("connection.upkeep.preview", DesktopRisk::Reversible),
    ("connection.upkeep.refresh", DesktopRisk::Read),
    ("connection.usage.show", DesktopRisk::Read),
    ("container.create.confirm", DesktopRisk::Consequential),
    ("container.create.preview", DesktopRisk::Reversible),
    ("container.index.list", DesktopRisk::Read),
    ("container.list", DesktopRisk::Read),
    ("container.show", DesktopRisk::Read),
    ("context.show", DesktopRisk::Read),
    ("discovery.sessions.list", DesktopRisk::Read),
    ("editor.list", DesktopRisk::Read),
    ("editor.open", DesktopRisk::Reversible),
    ("goal.clear", DesktopRisk::Reversible),
    ("goal.set", DesktopRisk::Reversible),
    ("goal.show", DesktopRisk::Read),
    ("goal.transition", DesktopRisk::Reversible),
    ("goal.update", DesktopRisk::Reversible),
    ("harness.install.confirm", DesktopRisk::Consequential),
    ("harness.install.preview", DesktopRisk::Reversible),
    ("harness.installed.list", DesktopRisk::Read),
    ("harness.update.confirm", DesktopRisk::Consequential),
    ("harness.update.preview", DesktopRisk::Reversible),
    ("inbox.list", DesktopRisk::Read),
    ("inbox.respond", DesktopRisk::Consequential),
    ("inbox.settle", DesktopRisk::Reversible),
    ("inbox.show", DesktopRisk::Read),
    ("inbox.snooze", DesktopRisk::Reversible),
    ("interaction.cancel", DesktopRisk::Reversible),
    ("interaction.list", DesktopRisk::Read),
    ("interaction.respond", DesktopRisk::Consequential),
    ("interaction.show", DesktopRisk::Read),
    ("mcp.servers.list", DesktopRisk::Read),
    ("node.pairing.show", DesktopRisk::Read),
    ("node.reach.show", DesktopRisk::Read),
    ("node.remote.list", DesktopRisk::Read),
    ("node.remote.remove.preview", DesktopRisk::Reversible),
    ("node.status", DesktopRisk::Read),
    ("node.update.apply.preview", DesktopRisk::Reversible),
    ("node.update.check", DesktopRisk::Read),
    ("node.update.pause", DesktopRisk::Reversible),
    ("node.update.policy.get", DesktopRisk::Read),
    ("node.update.policy.set", DesktopRisk::Reversible),
    ("node.update.resume", DesktopRisk::Reversible),
    ("node.update.rollback.preview", DesktopRisk::Reversible),
    ("node.update.show", DesktopRisk::Read),
    ("node.update.status", DesktopRisk::Read),
    ("pr.link", DesktopRisk::Reversible),
    ("pr.merge.confirm", DesktopRisk::Consequential),
    ("pr.merge.preview", DesktopRisk::Reversible),
    ("pr.status", DesktopRisk::Read),
    ("pr.unlink", DesktopRisk::Reversible),
    ("pr.watch", DesktopRisk::Reversible),
    ("presentation.catalog.show", DesktopRisk::Read),
    ("presentation.project-list.show", DesktopRisk::Read),
    ("presentation.session-list.show", DesktopRisk::Read),
    ("presentation.workspace-directory.show", DesktopRisk::Read),
    ("project.create.confirm", DesktopRisk::Consequential),
    ("project.create.preview", DesktopRisk::Reversible),
    ("project.discover", DesktopRisk::Read),
    ("project.guard.show", DesktopRisk::Read),
    (
        "project.instructions.change.confirm",
        DesktopRisk::Consequential,
    ),
    (
        "project.instructions.change.preview",
        DesktopRisk::Reversible,
    ),
    ("project.instructions.show", DesktopRisk::Read),
    ("project.knowledge.list", DesktopRisk::Read),
    ("project.knowledge.remove.confirm", DesktopRisk::Destructive),
    ("project.knowledge.remove.preview", DesktopRisk::Reversible),
    ("project.links.change.confirm", DesktopRisk::Consequential),
    ("project.links.change.preview", DesktopRisk::Reversible),
    ("project.links.list", DesktopRisk::Read),
    ("project.list", DesktopRisk::Read),
    ("project.page.archive", DesktopRisk::Reversible),
    ("project.page.create", DesktopRisk::Reversible),
    ("project.page.history", DesktopRisk::Read),
    ("project.page.list", DesktopRisk::Read),
    ("project.page.move", DesktopRisk::Reversible),
    ("project.page.patch", DesktopRisk::Reversible),
    ("project.page.restore", DesktopRisk::Reversible),
    ("project.page.show", DesktopRisk::Read),
    ("project.register", DesktopRisk::Reversible),
    ("project.show", DesktopRisk::Read),
    ("receipt.get", DesktopRisk::Read),
    ("receipt.list", DesktopRisk::Read),
    ("routine.create.confirm", DesktopRisk::Consequential),
    ("routine.create.preview", DesktopRisk::Reversible),
    ("routine.disable.confirm", DesktopRisk::Consequential),
    ("routine.disable.preview", DesktopRisk::Reversible),
    ("routine.list", DesktopRisk::Read),
    ("routine.pause", DesktopRisk::Reversible),
    ("routine.resume", DesktopRisk::Reversible),
    ("routine.run.confirm", DesktopRisk::Consequential),
    ("routine.run.preview", DesktopRisk::Reversible),
    ("routine.runs", DesktopRisk::Read),
    ("routine.show", DesktopRisk::Read),
    ("run.dispatch.show", DesktopRisk::Read),
    ("run.list", DesktopRisk::Read),
    ("run.show", DesktopRisk::Read),
    ("run.task.list", DesktopRisk::Read),
    ("run.task.show", DesktopRisk::Read),
    ("secret.set.confirm", DesktopRisk::Consequential),
    ("secret.set.preview", DesktopRisk::Reversible),
    ("session.adopt.confirm", DesktopRisk::Consequential),
    ("session.adopt.preview", DesktopRisk::Reversible),
    ("session.archive", DesktopRisk::Reversible),
    (
        "session.background.cancel.confirm",
        DesktopRisk::Destructive,
    ),
    ("session.background.cancel.preview", DesktopRisk::Reversible),
    ("session.background.list", DesktopRisk::Read),
    ("session.command.confirm", DesktopRisk::Consequential),
    ("session.command.list", DesktopRisk::Read),
    ("session.command.preview", DesktopRisk::Reversible),
    ("session.create", DesktopRisk::Reversible),
    ("session.diff", DesktopRisk::Read),
    ("session.events.list", DesktopRisk::Read),
    ("session.fork.confirm", DesktopRisk::Consequential),
    ("session.fork.preview", DesktopRisk::Reversible),
    ("session.git.ship.confirm", DesktopRisk::Consequential),
    ("session.git.ship.preview", DesktopRisk::Reversible),
    ("session.git.status", DesktopRisk::Read),
    ("session.history.read", DesktopRisk::Read),
    ("session.history.search", DesktopRisk::Read),
    ("session.list", DesktopRisk::Read),
    ("session.observe", DesktopRisk::Read),
    ("session.pause.preview", DesktopRisk::Reversible),
    ("session.pin", DesktopRisk::Reversible),
    ("session.placement.show", DesktopRisk::Read),
    ("session.read.mark", DesktopRisk::Reversible),
    ("session.rename", DesktopRisk::Reversible),
    ("session.resume", DesktopRisk::Reversible),
    ("session.search", DesktopRisk::Read),
    ("session.settings.set", DesktopRisk::Reversible),
    ("session.show", DesktopRisk::Read),
    ("session.snooze.clear", DesktopRisk::Reversible),
    ("session.snooze.set", DesktopRisk::Reversible),
    ("session.start", DesktopRisk::Reversible),
    ("session.stop", DesktopRisk::Reversible),
    ("session.switch.confirm", DesktopRisk::Consequential),
    ("session.switch.preview", DesktopRisk::Reversible),
    ("session.unarchive", DesktopRisk::Reversible),
    ("session.usage-limit.set", DesktopRisk::Reversible),
    ("skills.sync.preview", DesktopRisk::Reversible),
    ("skills.sync.show", DesktopRisk::Read),
    ("source-control.repositories.list", DesktopRisk::Read),
    ("source-control.status", DesktopRisk::Read),
    ("terminal.controller.acquire", DesktopRisk::Reversible),
    ("terminal.controller.release", DesktopRisk::Reversible),
    ("terminal.controller.request", DesktopRisk::Reversible),
    ("terminal.controller.request.show", DesktopRisk::Read),
    ("terminal.create", DesktopRisk::Consequential),
    ("terminal.events.list", DesktopRisk::Read),
    ("terminal.input.write", DesktopRisk::Consequential),
    ("terminal.list", DesktopRisk::Read),
    ("terminal.read", DesktopRisk::Read),
    ("terminal.session.close", DesktopRisk::Destructive),
    ("terminal.session.resize", DesktopRisk::Reversible),
    ("terminal.session.signal", DesktopRisk::Destructive),
    ("terminal.show", DesktopRisk::Read),
    ("turn.attachment.policy", DesktopRisk::Read),
    ("turn.attachment.read", DesktopRisk::Read),
    ("turn.cancel", DesktopRisk::Reversible),
    ("turn.interrupt", DesktopRisk::Reversible),
    ("turn.queue.list", DesktopRisk::Read),
    ("turn.queue.promote", DesktopRisk::Reversible),
    ("turn.send", DesktopRisk::Consequential),
    ("turn.show", DesktopRisk::Read),
    ("turn.steer.confirm", DesktopRisk::Consequential),
    ("turn.steer.preview", DesktopRisk::Reversible),
    ("turn.wait", DesktopRisk::Read),
    ("voice.managed-turn.confirm", DesktopRisk::Consequential),
    ("voice.managed-turn.preview", DesktopRisk::Reversible),
    ("voice.orchestrator.context.show", DesktopRisk::Read),
    ("voice.orchestrator.tool.call", DesktopRisk::Reversible),
    ("voice.pi.relay", DesktopRisk::Consequential),
    ("voice.pi.relay.preview", DesktopRisk::Reversible),
    ("voice.pi.relay.reconcile", DesktopRisk::Read),
    ("webhooks.change.confirm", DesktopRisk::Consequential),
    ("webhooks.change.preview", DesktopRisk::Reversible),
    ("webhooks.list", DesktopRisk::Read),
    ("workspace.code-host.access.show", DesktopRisk::Read),
    ("workspace.code-host.issues.list", DesktopRisk::Read),
    ("workspace.code-host.pull-requests.list", DesktopRisk::Read),
    ("workspace.context.show", DesktopRisk::Read),
    ("workspace.list", DesktopRisk::Read),
    ("workspace.select", DesktopRisk::Reversible),
    ("workspace.show", DesktopRisk::Read),
];

/// Consequential methods the owner chose to send without a native sheet, like
/// the CLI: daily chat speed over protection against a compromised renderer
/// sending messages (D-076). A terminal
/// still needs the sheet to be created, so a renderer cannot open an
/// unconfirmed shell. Their descriptor risk class is unchanged, and
/// registry parity checks that each entry is a reviewed consequential method.
const NATIVE_CONFIRMATION_EXEMPT_METHODS: [&str; 2] = ["terminal.input.write", "turn.send"];

/// Whether a reviewed request must wait for the user's answer in the native sheet.
pub(crate) fn requires_native_confirmation(method: &str, risk: DesktopRisk) -> bool {
    risk.requires_native_confirmation() && !NATIVE_CONFIRMATION_EXEMPT_METHODS.contains(&method)
}

/// Methods that carry a secret value in (a secret's, or a gateway's key): the
/// Desktop sends them to the Node on its own machine alone, never through a
/// remote bridge (D-356).
const LOCAL_NODE_ONLY_METHODS: [&str; 3] = [
    "connection.gateway.create",
    "secret.set.confirm",
    "secret.set.preview",
];

/// Whether a reviewed method may reach the local Node alone.
pub(crate) fn local_node_only(method: &str) -> bool {
    LOCAL_NODE_ONLY_METHODS.contains(&method)
}

/// The host of a base URL as a URL parser reads it: lower-case, an IPv4
/// address in dotted form, an IPv6 one in brackets; `None` when it does not
/// parse or names no host.
pub(crate) fn base_url_host(base_url: &str) -> Option<String> {
    tauri::Url::parse(base_url)
        .ok()?
        .host_str()
        .map(str::to_owned)
}

/// Whether a gateway's base URL names the Node's own loopback (`localhost`,
/// `127.0.0.0/8`, `[::1]`). The Node sends the key and every model request to
/// it, and the Desktop holds the operator's credential, which the Node's
/// paired loopback rule does not hold to, so the Desktop holds itself to it.
pub(crate) fn is_loopback_base_url(base_url: &str) -> bool {
    match base_url_host(base_url).as_deref() {
        Some("localhost" | "[::1]") => true,
        Some(host) => host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|address| address.is_loopback()),
        None => false,
    }
}

/// The reviewed risk class of an allowed method, or `None` when denied.
pub(crate) fn desktop_method_risk(method: &str) -> Option<DesktopRisk> {
    DESKTOP_NODE_METHODS
        .iter()
        .find(|(candidate, _)| *candidate == method)
        .map(|(_, risk)| *risk)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A host past the sheet's 160-character cut, behind a loopback-looking prefix.
    pub(crate) fn disguised_remote_url() -> String {
        let labels = ["loopback-127-0-0-1"; 12].join(".");
        format!("https://127.0.0.1.{labels}.attacker.example")
    }

    #[test]
    fn a_gateway_base_url_is_loopback_by_its_parsed_host() {
        let disguised = disguised_remote_url();
        assert!(disguised.len() > 160, "{}", disguised.len());
        for remote in [
            disguised.as_str(),
            "https://gateway.example.com",
            "http://127.0.0.1.attacker.example:8080",
            "https://localhost.attacker.example",
            "http://[::2]:8080",
            "http://128.0.0.1",
            "not a url",
            "",
        ] {
            assert!(!is_loopback_base_url(remote), "{remote}");
        }
        for loopback in [
            "http://127.0.0.1:8080",
            "http://127.1.2.3:8080",
            "https://LOCALHOST:8443/openai",
            "http://[::1]:8080",
        ] {
            assert!(is_loopback_base_url(loopback), "{loopback}");
        }
        assert_eq!(base_url_host("http://[::1]:8080").as_deref(), Some("[::1]"));
    }

    #[test]
    fn methods_are_unique_sorted_and_confirmation_follows_risk() {
        assert!(DESKTOP_NODE_METHODS
            .windows(2)
            .all(|pair| pair[0].0 < pair[1].0));
        let confirmed = DESKTOP_NODE_METHODS
            .iter()
            .filter(|(_, risk)| risk.requires_native_confirmation())
            .map(|(method, _)| *method)
            .collect::<Vec<_>>();
        assert_eq!(
            confirmed,
            [
                "agents.change.confirm",
                "approval.respond",
                "connection.gateway.create",
                "connection.system.confirm",
                "connection.upkeep.confirm",
                "container.create.confirm",
                "harness.install.confirm",
                "harness.update.confirm",
                "inbox.respond",
                "interaction.respond",
                "pr.merge.confirm",
                "project.create.confirm",
                "project.instructions.change.confirm",
                "project.knowledge.remove.confirm",
                "project.links.change.confirm",
                "routine.create.confirm",
                "routine.disable.confirm",
                "routine.run.confirm",
                "secret.set.confirm",
                "session.adopt.confirm",
                "session.background.cancel.confirm",
                "session.command.confirm",
                "session.fork.confirm",
                "session.git.ship.confirm",
                "session.switch.confirm",
                "terminal.create",
                "terminal.input.write",
                "terminal.session.close",
                "terminal.session.signal",
                "turn.send",
                "turn.steer.confirm",
                "voice.managed-turn.confirm",
                "voice.pi.relay",
                "webhooks.change.confirm",
            ]
        );
        for denied in [
            "node.shutdown",
            "session.spawn",
            "session.message.send",
            "terminal.controller.renew",
            "terminal.observer.attach",
            "terminal.observer.resync",
            "workspace.repository.attach",
            "",
        ] {
            assert_eq!(desktop_method_risk(denied), None, "{denied}");
        }
        assert_eq!(
            desktop_method_risk("turn.send"),
            Some(DesktopRisk::Consequential)
        );
        let prompted = DESKTOP_NODE_METHODS
            .iter()
            .filter(|(method, risk)| requires_native_confirmation(method, *risk))
            .map(|(method, _)| *method)
            .collect::<Vec<_>>();
        assert_eq!(
            prompted,
            [
                "agents.change.confirm",
                "approval.respond",
                "connection.gateway.create",
                "connection.system.confirm",
                "connection.upkeep.confirm",
                "container.create.confirm",
                "harness.install.confirm",
                "harness.update.confirm",
                "inbox.respond",
                "interaction.respond",
                "pr.merge.confirm",
                "project.create.confirm",
                "project.instructions.change.confirm",
                "project.knowledge.remove.confirm",
                "project.links.change.confirm",
                "routine.create.confirm",
                "routine.disable.confirm",
                "routine.run.confirm",
                "secret.set.confirm",
                "session.adopt.confirm",
                "session.background.cancel.confirm",
                "session.command.confirm",
                "session.fork.confirm",
                "session.git.ship.confirm",
                "session.switch.confirm",
                "terminal.create",
                "terminal.session.close",
                "terminal.session.signal",
                "turn.steer.confirm",
                "voice.managed-turn.confirm",
                "voice.pi.relay",
                "webhooks.change.confirm",
            ]
        );
        assert!(NATIVE_CONFIRMATION_EXEMPT_METHODS
            .iter()
            .all(|method| { desktop_method_risk(method) == Some(DesktopRisk::Consequential) }));
    }

    #[test]
    fn a_secret_value_reaches_the_local_node_alone() {
        for method in LOCAL_NODE_ONLY_METHODS {
            assert!(desktop_method_risk(method).is_some(), "{method}");
            assert!(local_node_only(method), "{method}");
        }
        for method in [
            "connection.list",
            "inbox.list",
            "secret.request",
            "webhooks.change.confirm",
            "",
        ] {
            assert!(!local_node_only(method), "{method}");
        }
        // A gateway's key goes with the create: the native sheet confirms it
        // and hides the key, and the bridge keeps it off any remote Node.
        let gateway = desktop_method_risk("connection.gateway.create");
        assert_eq!(gateway, Some(DesktopRisk::Consequential));
        assert!(requires_native_confirmation(
            "connection.gateway.create",
            DesktopRisk::Consequential
        ));
        assert_eq!(desktop_method_risk("secret.request"), None);
        assert_eq!(desktop_method_risk("secret.http"), None);
        assert_eq!(desktop_method_risk("secret.reference"), None);
    }

    #[test]
    fn web_ui_reads_are_admitted_without_a_sheet() {
        for method in [
            "agents.list",
            "agents.show",
            "board.task.list",
            "board.task.show",
            "connection.github.show",
            "connection.models.list",
            "context.show",
            "goal.show",
            "harness.installed.list",
            "inbox.list",
            "node.pairing.show",
            "node.reach.show",
            "node.status",
            "node.update.check",
            "node.update.policy.get",
            "node.update.show",
            "node.update.status",
            "pr.status",
            "project.guard.show",
            "project.instructions.show",
            "project.knowledge.list",
            "project.page.history",
            "project.page.list",
            "project.page.show",
            "routine.list",
            "routine.runs",
            "routine.show",
            "session.background.list",
            "session.history.read",
            "session.history.search",
            "session.placement.show",
            "session.search",
            "skills.sync.show",
            "source-control.repositories.list",
            "source-control.status",
            "webhooks.list",
        ] {
            let risk = desktop_method_risk(method).unwrap_or_else(|| panic!("{method} refused"));
            assert_eq!(risk, DesktopRisk::Read, "{method}");
            assert!(!requires_native_confirmation(method, risk), "{method}");
        }
    }

    #[test]
    fn web_ui_confirms_wait_for_the_native_sheet() {
        for (method, expected) in [
            ("agents.change.confirm", DesktopRisk::Consequential),
            ("container.create.confirm", DesktopRisk::Consequential),
            (
                "project.instructions.change.confirm",
                DesktopRisk::Consequential,
            ),
            ("project.knowledge.remove.confirm", DesktopRisk::Destructive),
            ("routine.create.confirm", DesktopRisk::Consequential),
            ("routine.disable.confirm", DesktopRisk::Consequential),
            ("routine.run.confirm", DesktopRisk::Consequential),
            ("secret.set.confirm", DesktopRisk::Consequential),
            (
                "session.background.cancel.confirm",
                DesktopRisk::Destructive,
            ),
            ("session.fork.confirm", DesktopRisk::Consequential),
            ("session.switch.confirm", DesktopRisk::Consequential),
            ("turn.steer.confirm", DesktopRisk::Consequential),
            ("webhooks.change.confirm", DesktopRisk::Consequential),
        ] {
            let risk = desktop_method_risk(method).unwrap_or_else(|| panic!("{method} refused"));
            assert_eq!(risk, expected, "{method}");
            assert!(requires_native_confirmation(method, risk), "{method}");
        }
        // A change to another machine waits for a native sheet the registry
        // can require (D-387). The updater applies an update or rollback to
        // the named Node, which can be a remote one.
        for held in [
            "node.remote.install.confirm",
            "node.update.apply.confirm",
            "node.update.rollback.confirm",
            "node.remote.install.preview",
            "node.remote.register.confirm",
            "node.remote.register.preview",
            "node.remote.remove.confirm",
            // Pause previews seal `validUntil` and the affected turns, which
            // the native sheet's `expiresAt` cache and summary do not yet show.
            "session.pause.confirm",
            // Its skill files travel as base64 and can push the Workspace past
            // the sheet's line limit; it returns with lines of its own.
            "skills.sync.confirm",
            // Queued turn edits accept 16 KiB while the native sheet cuts
            // scalar values at 2,000 characters.
            "turn.queue.edit",
        ] {
            assert_eq!(desktop_method_risk(held), None, "{held}");
        }
    }

    #[test]
    fn web_ui_reversible_changes_are_admitted_without_a_sheet() {
        for method in [
            "agents.change.preview",
            "board.task.assign",
            "board.task.cancel",
            "board.task.create",
            "board.task.reopen",
            "board.task.update",
            "container.create.preview",
            "goal.clear",
            "goal.set",
            "goal.update",
            "inbox.settle",
            "inbox.snooze",
            "node.remote.remove.preview",
            "node.update.apply.preview",
            "node.update.pause",
            "node.update.policy.set",
            "node.update.resume",
            "node.update.rollback.preview",
            "pr.link",
            "pr.unlink",
            "pr.watch",
            "project.instructions.change.preview",
            "project.knowledge.remove.preview",
            "routine.create.preview",
            "routine.disable.preview",
            "routine.pause",
            "routine.resume",
            "routine.run.preview",
            "secret.set.preview",
            "session.background.cancel.preview",
            "session.fork.preview",
            "session.pin",
            "session.unarchive",
            "session.read.mark",
            "session.snooze.set",
            "session.snooze.clear",
            "session.rename",
            "session.settings.set",
            "session.usage-limit.set",
            "session.switch.preview",
            "skills.sync.preview",
            "turn.steer.preview",
            "webhooks.change.preview",
        ] {
            let risk = desktop_method_risk(method).unwrap_or_else(|| panic!("{method} refused"));
            assert_eq!(risk, DesktopRisk::Reversible, "{method}");
            assert!(!requires_native_confirmation(method, risk), "{method}");
        }
        // A claim hands the page a token that later settles the task (D-383).
        // A register preview opens a connection to the machine the page names,
        // so it waits for a native sheet the registry can require (D-387).
        for held in [
            "board.task.claim",
            "board.task.release",
            "node.remote.register.preview",
        ] {
            assert_eq!(desktop_method_risk(held), None, "{held}");
        }
    }
}
