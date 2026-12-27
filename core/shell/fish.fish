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
end
set -e TA_NONCE
