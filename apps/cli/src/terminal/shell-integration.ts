import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
} from "../command-line/index.js";

const SCRIPTS = {
  bash: `# Maia terminal shell integration (bash >= 5.1). Source explicitly to opt in.
[[ $- == *i* ]] || return 0; [ "\${MAIA_TERMINAL_PANE:-}" = "1" ] || return 0; (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )) || return 0; [[ -z "\${__MAIA_SHELL_INTEGRATION_BASH:-}" ]] || return 0; __MAIA_SHELL_INTEGRATION_BASH=1; __maia_in_cmd=0; __maia_osc7_cwd() { local LC_ALL=C p="$PWD" out="" ch hex; local -i i; for ((i = 0; i < \${#p}; i++)); do ch="\${p:i:1}"; case "$ch" in [a-zA-Z0-9/._~-]) out+="$ch" ;; *) printf -v hex '%%%02X' "'$ch"; out+="$hex" ;; esac; done; printf '\\e]7;file://%s\\a' "$out"; }; __maia_precmd() { local __maia_status=$?; if [[ "$__maia_in_cmd" = "1" ]]; then __maia_in_cmd=0; printf '\\e]133;D;%d\\a' "$__maia_status"; fi; __maia_osc7_cwd; printf '\\e]133;A\\a'; return "$__maia_status"; }; if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then PROMPT_COMMAND=(__maia_precmd "\${PROMPT_COMMAND[@]}"); elif [[ -n "\${PROMPT_COMMAND:-}" ]]; then PROMPT_COMMAND=(__maia_precmd "$PROMPT_COMMAND"); else PROMPT_COMMAND=(__maia_precmd); fi; PS1="\${PS1:-}\\[\\e]133;B\\a\\]"; PS0="\${PS0:-}"'\${__maia_in_cmd:$((__maia_in_cmd=1)):0}'$'\\e]133;C\\a'
`,
  fish: `# Maia terminal shell integration (fish). Source explicitly to opt in.
status is-interactive; or return 0; test "$MAIA_TERMINAL_PANE" = 1; or return 0; if set -q __MAIA_SHELL_INTEGRATION_FISH; return 0; end; set -g __MAIA_SHELL_INTEGRATION_FISH 1; set -g __maia_in_cmd 0; function __maia_return_status; return $argv[1]; end; function __maia_osc7_cwd; printf '\\e]7;file://%s\\a' (string replace -a '%2F' '/' -- (string escape --style=url -- "$PWD")); end; function __maia_preexec --on-event fish_preexec; set -g __maia_in_cmd 1; printf '\\e]133;C\\a'; end; function __maia_postexec --on-event fish_postexec; set -l __maia_status $status; if test "$__maia_in_cmd" = 1; set -g __maia_in_cmd 0; printf '\\e]133;D;%d\\a' "$__maia_status"; end; return $__maia_status; end; if not functions -q __maia_orig_fish_prompt; if functions -q fish_prompt; functions -c fish_prompt __maia_orig_fish_prompt; else; function __maia_orig_fish_prompt; printf '> '; end; end; function fish_prompt; set -l __maia_status $status; __maia_osc7_cwd; printf '\\e]133;A\\a'; __maia_return_status $__maia_status; __maia_orig_fish_prompt; printf '\\e]133;B\\a'; return $__maia_status; end; end
`,
  zsh: `# Maia terminal shell integration (zsh). Source explicitly to opt in.
[[ -o interactive ]] || return 0; [[ "\${MAIA_TERMINAL_PANE:-}" == "1" ]] || return 0; [[ -z "\${__MAIA_SHELL_INTEGRATION_ZSH:-}" ]] || return 0; typeset -g __MAIA_SHELL_INTEGRATION_ZSH=1; typeset -gi __maia_in_cmd=0; __maia_osc7_cwd() { emulate -L zsh; setopt localoptions nomultibyte; local p="$PWD" out="" ch hex; local -i i len=\${#p}; for ((i = 1; i <= len; i++)); do ch="\${p[i]}"; case "$ch" in [a-zA-Z0-9/._~-]) out+="$ch" ;; *) builtin printf -v hex '%%%02X' $((#ch)); out+="$hex" ;; esac; done; builtin print -rn -- $'\\e]7;file://'"$out"$'\\a'; }; __maia_preexec() { __maia_in_cmd=1; builtin print -rn -- $'\\e]133;C\\a'; }; __maia_precmd() { local -i __maia_status=$?; if (( __maia_in_cmd )); then __maia_in_cmd=0; builtin print -rn -- $'\\e]133;D;'"$__maia_status"$'\\a'; fi; __maia_osc7_cwd; builtin print -rn -- $'\\e]133;A\\a'; return $__maia_status; }; typeset -ga precmd_functions preexec_functions; precmd_functions=(__maia_precmd \${precmd_functions:#__maia_precmd}); preexec_functions=(\${preexec_functions:#__maia_preexec} __maia_preexec); PROMPT="\${PROMPT:-}%{"$'\\e]133;B\\a'"%}"
`,
} as const;

export type ShellIntegrationShell = keyof typeof SCRIPTS;
export const shellIntegrationScript = (s: ShellIntegrationShell) => SCRIPTS[s];
export const runTerminalShellIntegration = (
  [shell, ...rest]: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.sync(() => {
    if (rest.length > 0 || shell === undefined || !(shell in SCRIPTS))
      throw new CliArgumentError("Name one shell: bash, zsh or fish.");
    context.io.stdout(SCRIPTS[shell as ShellIntegrationShell]);
    return 0;
  });
