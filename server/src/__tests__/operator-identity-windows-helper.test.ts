import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const helper = readFileSync(
  fileURLToPath(new URL("../../../scripts/windows/Invoke-OperatorIdentity.ps1", import.meta.url)),
  "utf8",
);

describe("Windows operator identity handoff", () => {
  it("pins claim and completion to the supplied request", () => {
    expect(helper).toContain("$prefix/$request/claim");
    expect(helper).toContain("$prefix/$request/complete");
    expect(helper).toContain("$claim.requestId -ne $request");
    expect(helper).toContain("$identity = [Paperclip.OperatorIdentity.Collector]::Collect()");
  });

  it("uses process-scoped authentication and a TLS-only endpoint", () => {
    expect(helper).toContain("PAPERCLIP_OPERATOR_IDENTITY_TOKEN");
    expect(helper).toContain("'Process'");
    expect(helper).toContain("$base.Scheme -ne 'https'");
    expect(helper).not.toContain("$AccessToken");
  });

  it("does not enumerate work, invoke commands, or print response data", () => {
    expect(helper).not.toMatch(/Get-ChildItem|Get-Content|Invoke-Command|Start-Process/);
    expect(helper).toContain("$null = Invoke-RestMethod -Method Post");
    expect(helper).toContain("Write-Output 'operator_identity_completed'");
    expect(helper).toContain("throw 'operator_identity_transport_failed'");
  });
});
