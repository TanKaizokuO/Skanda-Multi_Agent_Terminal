# Read through ZDOTDIR. Puts ZDOTDIR back and runs the user's .zshenv, so zsh
# then reads the user's .zprofile, .zshrc and .zlogin itself. The hooks are
# added at the first prompt, after all of those.
if [[ -n ${TA_ZDOTDIR+x} ]]; then
  export ZDOTDIR=$TA_ZDOTDIR
  unset TA_ZDOTDIR
else
  unset ZDOTDIR
fi
if [[ -r ${ZDOTDIR-$HOME}/.zshenv ]]; then
  source ${ZDOTDIR-$HOME}/.zshenv
fi

if [[ -o interactive ]]; then
  typeset -g _ta_nonce=$TA_NONCE

  # Written to the terminal itself: the user's setup may redirect stdout.
  _ta_send() {
    emulate -L zsh
    local s=${2[1,4096]}
    s=${s//\\/\\\\}
    s=${s//$'\n'/\\n}
    s=${s//[[:cntrl:]]/ }
    print -rn -- $'\e]6973;'"$_ta_nonce;$1;$s"$'\a' >$TTY
  }
  _ta_precmd() {
    _ta_send P "$PWD"
    print -rn -- $'\e]7;file://'"$HOST${${PWD//\%/%25}// /%20}"$'\a' >$TTY
  }
  # $1 is the line as typed, with its leading space. It is empty when zsh does
  # not say what was typed, and then nothing is recorded.
  _ta_preexec() { _ta_send C "$1" }
  # Ctrl with an arrow or Delete goes by the word. Zsh binds none of these, and
  # in vi mode reads them as Escape and commands. Keys the user bound stay.
  _ta_keys() {
    emulate -L zsh
    local map bound code widget
    for map in emacs viins vicmd; do
      bound=$(bindkey -M $map)
      for code widget in '^[[1;5C' forward-word '^[[1;5D' backward-word '^[[3;5~' kill-word; do
        [[ $bound == *"\"$code\""* ]] || bindkey -M $map $code $widget
      done
    done
    # Ctrl+Backspace arrives as Ctrl+W. The one of vi mode stops where typing
    # last began, so after Escape it would delete nothing.
    if [[ $(bindkey -M viins '^W') == *' vi-backward-kill-word' ]]; then
      bindkey -M viins '^W' backward-kill-word
    fi
  }
  _ta_init() {
    emulate -L zsh
    precmd_functions=(${precmd_functions:#_ta_init} _ta_precmd)
    preexec_functions+=(_ta_preexec)
    local name
    for name in $=_ta_agents; do
      (( $+functions[$name] )) || functions[$name]="_ta_agent $name \"\$@\""
    done
    _ta_keys
    unfunction _ta_keys
    _ta_precmd
  }
  # Coding agents: Claude Code is asked to report what it does and gets the
  # tools of this app, and a second agent in a repository starts in a copy of it.
  typeset -g _ta_agents=$SKANDA_AGENTS
  _ta_agent() {
    emulate -L zsh
    local name=$1 dir
    local -a answer start
    shift
    # The folder to run in, and the variable of the account.
    answer=("${(@f)$("$SKANDA_CORE" --place $name "$@" 2>/dev/null)}")
    dir=$answer[1]
    start=(${answer[2]:+env} ${answer[2]} $name)
    # With a space instead of the =, it would take the words after it as well.
    if [[ $name == claude && -z ${(M)@:#--strict-mcp-config} ]]; then
      set -- "--mcp-config=$SKANDA_TOOLS" "$@"
    fi
    if [[ $name == claude && -z ${(M)@:#--settings(|=*)} ]]; then
      set -- --settings "$SKANDA_HOOKS" "$@"
    fi
    if [[ -n $dir ]]; then
      (builtin cd -q -- "$dir" && command $start "$@")
    else
      command $start "$@"
    fi
  }
  typeset -ga precmd_functions preexec_functions
  precmd_functions+=(_ta_init)
fi
unset TA_NONCE
