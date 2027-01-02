# Dot-sourced by PowerShell (7 and Windows PowerShell 5.1) after the user's
# profile, so the prompt wrapped here is theirs. No profile is changed.

$Global:__ta_nonce = $env:TA_NONCE
Remove-Item Env:TA_NONCE, Env:TA_SCRIPT -ErrorAction Ignore
$Global:__ta_prompt = $function:prompt
$Global:__ta_readline = $null
# PSReadLine reads the lines; without it no command can be reported.
if ((Get-Module PSReadLine) -and (Test-Path Function:PSConsoleHostReadLine)) {
    $Global:__ta_readline = $function:PSConsoleHostReadLine
}

# Through the host, which keeps characters outside the console's code page.
function Global:__ta_send([string] $kind, [string] $text) {
    $Host.UI.Write([string][char]27 + "]6973;$Global:__ta_nonce;$kind;$text" + [char]7)
}

function Global:__ta_escape([string] $text) {
    if ($text.Length -gt 4096) { $text = $text.Substring(0, 4096) }
    $text = $text.Replace('\', '\\').Replace("`r`n", '\n').Replace("`n", '\n')
    $text -replace '\p{Cc}', ' '
}

# A line that PSReadLine keeps out of its history file (the user's own filter,
# or its default one for passwords and keys) is reported without its text.
function Global:__ta_recorded([string] $line) {
    try {
        $filter = (Get-PSReadLineOption).AddToHistoryHandler
        if ($filter) {
            $kept = "$($filter.Invoke($line))"
            if ($kept -ne 'True' -and $kept -ne 'MemoryAndFile') { return '' }
        }
    } catch {
        return ''
    }
    $line
}

function Global:__ta_folder {
    $here = $ExecutionContext.SessionState.Path.CurrentLocation
    # Not in the registry or another drive that is no folder.
    if ($here.Provider.Name -ne 'FileSystem') { return }
    if ($Global:__ta_readline) {
        __ta_send 'P' (__ta_escape $here.ProviderPath)
    } else {
        # The folder alone, so that typing Enter still counts as a command.
        __ta_send 'W' $here.ProviderPath
    }
}

function Global:prompt {
    $succeeded = $?
    __ta_folder
    # Their prompt may show whether the last command failed: put $? back.
    if (-not $succeeded) { Write-Error 'failed' -ErrorAction Ignore }
    $Global:__ta_prompt.Invoke()
}

if ($Global:__ta_readline) {
    function Global:PSConsoleHostReadLine {
        $line = $Global:__ta_readline.Invoke()
        # Enter on an empty line runs nothing.
        if ("$line".Trim()) {
            __ta_send 'C' (__ta_escape (__ta_recorded "$line"))
        }
        $line
    }
}

# Coding agents: Claude Code is asked to report what it does and gets the
# tools of this app, and a second agent in a repository starts in a copy of it.
function Global:__ta_agent([string] $name, [object[]] $words, [bool] $piped, $lines) {
    $real = Get-Command $name -CommandType Application, ExternalScript -ErrorAction Ignore |
        Select-Object -First 1
    if (-not $real) {
        Write-Error "${name}: command not found"
        return
    }
    $words = @($words | Where-Object { $null -ne $_ })
    # The folder to run in, and the variable of the account.
    $folder, $account = @(& $env:SKANDA_CORE --place $name @words 2>$null)
    # With a space instead of the =, it would take the words after it as well.
    if ($name -eq 'claude' -and $words -notcontains '--strict-mcp-config') {
        $words = @("--mcp-config=$env:SKANDA_TOOLS") + $words
    }
    if ($name -eq 'claude' -and -not ($words -match '^--settings(=|$)')) {
        $words = @('--settings', $env:SKANDA_HOOKS) + $words
    }
    if ($folder) { Push-Location -LiteralPath $folder }
    if ($account) {
        $variable, $value = "$account".Split('=', 2)
        $before = [Environment]::GetEnvironmentVariable($variable)
        Set-Item -LiteralPath "Env:$variable" $value
    }
    try {
        if ($piped) { $lines | & $real @words } else { & $real @words }
    } finally {
        # A variable that is set to nothing is removed.
        if ($account) { [Environment]::SetEnvironmentVariable($variable, $before) }
        if ($folder) { Pop-Location }
    }
}
foreach ($name in "$env:SKANDA_AGENTS".Split(' ')) {
    if ($name -and -not (Test-Path "Function:$name")) {
        $body = "__ta_agent '$name' `$args `$MyInvocation.ExpectingInput `$input"
        Set-Item "Function:Global:$name" ([scriptblock]::Create($body))
    }
}
