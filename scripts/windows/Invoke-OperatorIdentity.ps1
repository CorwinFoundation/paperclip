# Identity-only Windows transport handoff. The provisioning layer must supply
# PAPERCLIP_OPERATOR_IDENTITY_TOKEN in the process environment; it is never a
# command-line argument, request field, or output value.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string] $ApiBaseUrl,
    [Parameter(Mandatory = $true)]
    [string] $CompanyId,
    [Parameter(Mandatory = $true)]
    [string] $ConnectionId,
    [Parameter(Mandatory = $true)]
    [string] $RequestId
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Convert-ToCanonicalGuid([string] $Value, [string] $Name) {
    $parsed = [Guid]::Empty
    if (-not [Guid]::TryParseExact($Value, 'D', [ref] $parsed)) {
        throw "operator_identity_invalid_$Name"
    }
    return $parsed.ToString('D')
}

try {
    $base = [Uri] $ApiBaseUrl
    if ($base.Scheme -ne 'https' -or $base.UserInfo -or $base.Query -or $base.Fragment) {
        throw 'operator_identity_invalid_api_base'
    }
    $company = Convert-ToCanonicalGuid $CompanyId 'company'
    $connection = Convert-ToCanonicalGuid $ConnectionId 'connection'
    $request = Convert-ToCanonicalGuid $RequestId 'request'
    $token = [Environment]::GetEnvironmentVariable('PAPERCLIP_OPERATOR_IDENTITY_TOKEN', 'Process')
    if ([string]::IsNullOrWhiteSpace($token) -or $token.Length -gt 4096) {
        throw 'operator_identity_missing_transport_credential'
    }

    Add-Type -Path (Join-Path $PSScriptRoot 'OperatorIdentityCollector.cs')
    $prefix = "$($base.AbsoluteUri.TrimEnd('/'))/api/companies/$company/operator-connections/$connection/identity-requests"
    $headers = @{ Authorization = "Bearer $token"; Accept = 'application/json' }

    # One claim request, with no queue enumeration and no retry path.
    $claim = Invoke-RestMethod -Method Post -Uri "$prefix/$request/claim" `
        -Headers $headers -ContentType 'application/json' -Body '{}' -UseBasicParsing
    if ($claim.operation -ne 'identity.v1' -or $claim.requestId -ne $request) {
        throw 'operator_identity_claim_mismatch'
    }
    $claimExpiry = [DateTimeOffset]::Parse($claim.expiresAt).ToUniversalTime()
    $remainingMs = ($claimExpiry - [DateTimeOffset]::UtcNow).TotalMilliseconds
    if ($remainingMs -le 0 -or $remainingMs -gt 60000) {
        throw 'operator_identity_claim_expired'
    }

    $identity = [Paperclip.OperatorIdentity.Collector]::Collect()
    $body = @{
        requestId = $request
        hostname = $identity.hostname
        os = $identity.os
        currentUser = $identity.currentUser
        userSid = $identity.userSid
        windowsSessionId = $identity.windowsSessionId
        logonId = $identity.logonId
    } | ConvertTo-Json -Compress

    # Exactly one completion for the claimed request. The response is assigned
    # and discarded so identity fields never reach stdout or the shell pipeline.
    $null = Invoke-RestMethod -Method Post -Uri "$prefix/$request/complete" `
        -Headers $headers -ContentType 'application/json' -Body $body -UseBasicParsing
    Write-Output 'operator_identity_completed'
}
catch {
    # Do not expose server bodies, headers, paths, identities, or credentials.
    throw 'operator_identity_transport_failed'
}
finally {
    Remove-Variable token, headers, identity, body, claim -ErrorAction SilentlyContinue
}
