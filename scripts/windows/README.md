# Fixed Windows identity collector

`OperatorIdentityCollector.cs` is a library with a parameterless `Collector.Collect()` method. It returns the six identity fields expected by `runOperatorIdentityOnce`. The provisioned Windows transport must call it in the authenticated worker process and submit the object through the pinned worker. No runtime binding is installed by this source change.

The collector reads the current token's AuthenticationId through GetTokenInformation(TokenStatistics). It rejects impersonation and session zero. It disposes identity and process handles. It does not read files, enumerate work, send mail, or print identity data.

The supported transport handoff is `Invoke-OperatorIdentity.ps1`. Trusted
provisioning must place the already-authenticated agent token in the process-only
`PAPERCLIP_OPERATOR_IDENTITY_TOKEN` environment variable and pass the exact
company, connection, and request UUIDs. The helper performs one claim and one
completion against those IDs, then emits only `operator_identity_completed`.
It requires HTTPS, rejects non-canonical IDs, never enumerates the queue, and
does not retry or expose response bodies. A failed collection leaves the durable
request claimed for review; it is not replayed by this helper.

Example (the token is intentionally omitted):

```powershell
$env:PAPERCLIP_OPERATOR_IDENTITY_TOKEN = '<provisioned-process-secret>'
powershell.exe -NoLogo -NoProfile -NonInteractive -File scripts/windows/Invoke-OperatorIdentity.ps1 `
  -ApiBaseUrl 'https://paperclip.example' `
  -CompanyId '00000000-0000-4000-8000-000000000001' `
  -ConnectionId '00000000-0000-4000-8000-000000000002' `
  -RequestId '00000000-0000-4000-8000-000000000003'
Remove-Item Env:PAPERCLIP_OPERATOR_IDENTITY_TOKEN
```

Windows-only check, not executed in the Linux development workspace:

```powershell
powershell.exe -NoLogo -NoProfile -NonInteractive -File scripts/windows/Test-OperatorIdentityCollector.ps1
```

The check compares identity fields with Windows APIs and the logon identifier with captured `whoami /logonid` output. It emits no identity data. Run only on an authorized interactive Windows validation worker. This command checks the library; it does not provision a connection or activate the single-attempt runtime.
