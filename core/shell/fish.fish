# Read by fish after the user's own configuration, through --init-command.
if status is-interactive
    set -g _ta_nonce $TA_NONCE

    function _ta_send
        set -l s (string sub -l 4096 -- $argv[2] | string collect)
        set s (string replace -a '\\' '\\\\' -- $s | string collect)
        set s (string replace -a \n '\\n' -- $s | string collect)
        set s (string replace -ar '[[:cntrl:]]' ' ' -- $s | string collect)
        printf '\e]6973;%s;%s;%s\a' $_ta_nonce $argv[1] $s >/dev/tty
    end
    function _ta_prompt --on-event fish_prompt
        _ta_send P $PWD
        printf '\e]7;file://%s%s\a' (hostname) (string replace -a '%' '%25' -- $PWD | string replace -a ' ' '%20') >/dev/tty
    end
    # The line as typed, with its leading space.
    function _ta_preexec --on-event fish_preexec
        _ta_send C "$argv[1]"
    end

    # Coding agents: Claude Code is asked to report what it does and gets the
    # tools of this app, and a second agent in a repository starts in a copy of it.
    function _ta_agent
        set -l name $argv[1]
        set -e argv[1]
        # The folder to run in, and the variable of the account.
        set -l answer ($SKANDA_CORE --place $name $argv 2>/dev/null)
        set -l dir $answer[1]
        set -l start $name
        if test -n "$answer[2]"
            set start env $answer[2] $name
        end
        # With a space instead of the =, it would take the words after it as well.
        if test $name = claude; and not contains -- --strict-mcp-config $argv
            set argv --mcp-config=$SKANDA_TOOLS $argv
        end
        if test $name = claude; and not string match -qr -- '^--settings(=|$)' $argv
            set argv --settings $SKANDA_HOOKS $argv
        end
        if test -n "$dir"
            set -l here $PWD
            builtin cd -- $dir; or return
            command $start $argv
            set -l result $status
            builtin cd -- $here
            return $result
        end
        command $start $argv
    end
    for name in (string split ' ' -- $SKANDA_AGENTS)
        if not functions -q $name
            function $name --wraps $name --inherit-variable name
                _ta_agent $name $argv
            end
        end
    end
end
set -e TA_NONCE
