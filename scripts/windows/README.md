# Fixed Windows identity collector

`OperatorIdentityCollector.cs` is a library with a parameterless `Collector.Collect()` method. It returns the six identity fields expected by `runOperatorIdentityOnce`. The provisioned Windows transport must call it in the authenticated worker process and submit the object through the pinned worker. No runtime binding is installed by this source change.

The collector reads the current token's AuthenticationId through GetTokenInformation(TokenStatistics). It rejects impersonation and session zero. It disposes identity and process handles. It does not read files, enumerate work, send mail, or print identity data.

Windows-only check, not executed in the Linux development workspace:

```powershell
powershell.exe -NoLogo -NoProfile -NonInteractive -File scripts/windows/Test-OperatorIdentityCollector.ps1
```

The check compares identity fields with Windows APIs and the logon identifier with captured `whoami /logonid` output. It emits no identity data. Run only on an authorized interactive Windows validation worker. This command checks the library; it does not provision a connection or activate the single-attempt runtime.
