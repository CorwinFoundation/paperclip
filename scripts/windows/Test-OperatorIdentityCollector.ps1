# Windows-only source smoke. Intentionally emits no identity or diagnostic data.
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'OperatorIdentityCollector.cs')
$identity = [Paperclip.OperatorIdentity.Collector]::Collect()
$expected = [System.Security.Principal.WindowsIdentity]::GetCurrent()
try {
    if ($identity.hostname -cne [Environment]::MachineName -or
        $identity.os -cne 'windows' -or
        $identity.currentUser -cne $expected.Name -or
        $identity.userSid -cne $expected.User.Value -or
        $identity.windowsSessionId -ne [System.Diagnostics.Process]::GetCurrentProcess().SessionId -or
        $identity.logonId -cnotmatch '^0x[0-9a-f]{1,16}$') {
        throw 'Identity collector contract mismatch'
    }
    # Compare AuthenticationId with the native logon identifier independently.
    $whoami = Join-Path ([Environment]::GetFolderPath('System')) 'whoami.exe'
    $logonLines = & $whoami /logonid 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Native logon comparison failed' }
    $sid = ($logonLines | Select-String 'S-1-5-5-(\d+)-(\d+)').Matches
    if ($sid.Count -ne 1) { throw 'Native logon identifier unavailable' }
    $high = [UInt64]::Parse($sid[0].Groups[1].Value)
    $low = [UInt64]::Parse($sid[0].Groups[2].Value)
    $nativeLogon = '0x' + (($high -shl 32) -bor $low).ToString('x')
    if ($identity.logonId -cne $nativeLogon) { throw 'Native logon identifier mismatch' }
} finally { $expected.Dispose() }
