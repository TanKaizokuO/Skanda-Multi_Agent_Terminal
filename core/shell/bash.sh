# Used as bash --rcfile. Loads what a normal shell would, then adds hooks.
# (Bash has already read /etc/bash.bashrc where the system has one.)
if [ -n "${TA_LOGIN-}" ]; then
  unset TA_LOGIN
  [ -r /etc/profile ] && . /etc/profile
  if [ -r ~/.bash_profile ]; then . ~/.bash_profile
  elif [ -r ~/.bash_login ]; then . ~/.bash_login
  elif [ -r ~/.profile ]; then . ~/.profile
  fi
else
  [ -r ~/.bashrc ] && . ~/.bashrc
fi

_ta_nonce=$TA_NONCE
unset TA_NONCE

_ta_send() {
  local s=${2:0:4096}
  s=${s//\\/\\\\}
  s=${s//$'\n'/\\n}
  s=${s//[[:cntrl:]]/ }
  printf '\033]6973;%s;%s;%s\007' "$_ta_nonce" "$1" "$s" >/dev/tty
}
_ta_precmd() {
  local status=$? dir here=$PWD
  _ta_last=$(HISTTIMEFORMAT= builtin history 1)
  # Git Bash: Windows knows the folder by another name. Newer ones call
  # themselves cygwin, which alone would have no `pwd -W`.
  if [[ $OSTYPE == msys* || ($OSTYPE == cygwin* && -n ${MSYSTEM-}) ]]; then
    if [[ $PWD != "${_ta_seen-}" ]]; then _ta_seen=$PWD _ta_native=$(pwd -W); fi
    here=$_ta_native
  fi
  _ta_send P "$here"
  dir=${PWD//\%/%25}
  printf '\033]7;file://%s%s\007' "$HOSTNAME" "${dir// /%20}" >/dev/tty
  _ta_armed=1
  return $status
}
# A line kept out of history (leading space, repeat) leaves the newest entry
# as it was, and is reported without its text.
_ta_preexec() {
  local now line= entry='^ *[0-9]+[* ] (.*)$'
  now=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $now != "${_ta_last-}" && $now =~ $entry ]]; then line=${BASH_REMATCH[1]}; fi
  _ta_send C "$line"
}

# Coding agents: Claude Code is asked to report what it does and gets the
# tools of this app, and a second agent in a repository starts in a copy of it.
_ta_agent() {
  local name=$1 dir account= arg own= strict=
  shift
  # The folder to run in, and on a second line the variable of the account.
  dir=$("$SKANDA_CORE" --place "$name" "$@" 2>/dev/null)
  if [[ $dir == *$'\n'* ]]; then account=${dir#*$'\n'} dir=${dir%%$'\n'*}; fi
  for arg in "$@"; do
    case $arg in
      --settings | --settings=*) own=1 ;;
      --strict-mcp-config) strict=1 ;;
    esac
  done
  # With a space instead of the =, it would take the words after it as well.
  if [[ $name == claude && -z $strict ]]; then set -- "--mcp-config=$SKANDA_TOOLS" "$@"; fi
  if [[ $name == claude && -z $own ]]; then set -- --settings "$SKANDA_HOOKS" "$@"; fi
  set -- "$name" "$@"
  if [[ -n $account ]]; then set -- env "$account" "$@"; fi
  if [[ -n $dir ]]; then
    (CDPATH= builtin cd -- "$dir" >/dev/null && command "$@")
  else
    command "$@"
  fi
}
for _ta_name in $SKANDA_AGENTS; do
  declare -F "$_ta_name" >/dev/null || eval "function $_ta_name { _ta_agent $_ta_name \"\$@\"; }"
done
unset _ta_name

# Ctrl with an arrow or Delete goes by the word, where neither the system nor
# the user has bound them.
_ta_keys() {
  local map bound bind
  for map in emacs vi-insert; do
    bound=$(builtin bind -m $map -p; builtin bind -m $map -s; builtin bind -m $map -X)
    for bind in '"\e[1;5C": forward-word' '"\e[1;5D": backward-word' '"\e[3;5~": kill-word'; do
      [[ $bound == *"${bind%%:*}"* ]] || builtin bind -m $map "$bind"
    done
  done
}
_ta_keys 2>/dev/null
unset -f _ta_keys

# Last, so that history commands of the user's own prompt hook have run.
if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a'* ]]; then
  PROMPT_COMMAND+=(_ta_precmd)
else
  PROMPT_COMMAND="${PROMPT_COMMAND-}"${PROMPT_COMMAND:+$'\n'}_ta_precmd
fi

if ((BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4))); then
  PS0="${PS0-}"'$(_ta_preexec)'
else
  # bash 3.2, the one of macOS, has no PS0. A DEBUG trap runs before commands
  # instead, and the first one after a prompt belongs to the line just typed.
  _ta_armed=
  _ta_guard() { return $?; }
  _ta_debug() {
    local next=$BASH_COMMAND
    if [[ -n ${_ta_armed-} && -z ${COMP_LINE-} ]]; then
      _ta_armed=
      # A typed subshell or function definition runs nothing that is trapped:
      # it is seen at the next prompt, by the new history entry.
      if [[ $next != _ta_* ||
        $(HISTTIMEFORMAT= builtin history 1) != "${_ta_last-}" ]]; then
        _ta_preexec
      fi
    fi
    # Not the last status: under extdebug that would skip the command.
    return 0
  }
  PROMPT_COMMAND=_ta_guard$'\n'$PROMPT_COMMAND
  # A DEBUG trap of the user's own still runs.
  eval "_ta_trap=($(trap -p DEBUG))"
  trap "_ta_debug${_ta_trap[2]:+$'\n'${_ta_trap[2]}}" DEBUG
  unset _ta_trap
fi
