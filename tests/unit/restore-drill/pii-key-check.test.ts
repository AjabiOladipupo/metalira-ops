/**
 * Slice 9.1, restore drill step 5: the saved-key check (src/server/ops/pii-key-check.ts) runs the
 * app's own decryption on a restored value and answers yes or no, never the plaintext.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { encryptPiiWithKey, toPiiBuffer } from "@/server/crypto/pii-core";
import { checkPiiKey, formatKeyCheck, type EncryptedSample } from "@/server/ops/pii-key-check";

const PLAINTEXT = "0123456789";

function sample(key: Buffer, version = 1): EncryptedSample {
  const ctx = {
    organisationId: randomUUID(),
    table: "workers",
    column: "bank_account_enc",
    rowId: randomUUID(),
  };
  return { value: encryptPiiWithKey(PLAINTEXT, ctx, () => key, version), ctx };
}

describe("checkPiiKey", () => {
  const key = randomBytes(32);
  const keyText = key.toString("base64");

  it("says yes for the key the value was written with", () => {
    const result = checkPiiKey(keyText, sample(key));
    expect(result).toEqual({ works: true });
    expect(formatKeyCheck(result)).toBe("Key works: yes");
    expect(keyText).toHaveLength(44);
    expect(keyText.endsWith("=")).toBe(true);
  });

  it("accepts the value as bytea hex text and with spaces around the key", () => {
    const s = sample(key);
    const hex = `\\x${Buffer.from(s.value as Buffer).toString("hex")}`;
    expect(checkPiiKey(`  ${keyText}\n`, { ...s, value: hex })).toEqual({ works: true });
  });

  it("says no for a wrong key, a moved value, an unknown version or a bad key", () => {
    const s = sample(key);
    expect(checkPiiKey(randomBytes(32).toString("base64"), s)).toEqual({
      works: false,
      reason: "wrong key",
    });
    expect(checkPiiKey(keyText, { ...s, ctx: { ...s.ctx, rowId: randomUUID() } })).toEqual({
      works: false,
      reason: "wrong key",
    });
    expect(checkPiiKey(keyText, sample(key, 2))).toEqual({
      works: false,
      reason: "unknown version",
    });
    expect(checkPiiKey("not-a-key", s).works).toBe(false);
    expect(checkPiiKey(keyText.slice(0, 43), s).works).toBe(false);
    expect(checkPiiKey(keyText, null)).toEqual({
      works: false,
      reason: "no encrypted values found",
    });
    expect(checkPiiKey(keyText, { ...s, value: Buffer.from([1, 2, 3]) })).toEqual({
      works: false,
      reason: "the stored value is damaged",
    });
  });

  it("never puts the plaintext, the key or the ciphertext in its output", () => {
    const s = sample(key);
    const hex = toPiiBuffer(s.value).toString("hex");
    for (const k of [keyText, randomBytes(32).toString("base64"), "bad"]) {
      const out = `${formatKeyCheck(checkPiiKey(k, s))} ${JSON.stringify(checkPiiKey(k, s))}`;
      expect(out).not.toContain(PLAINTEXT);
      expect(out).not.toContain(keyText);
      expect(out).not.toContain(hex);
    }
  });
});

describe("5-verify-key.ps1 and verify-key.ts", () => {
  const dir = path.join(process.cwd(), "scripts", "restore-drill");
  const ps1 = readFileSync(path.join(dir, "5-verify-key.ps1"), "utf8");
  const ts = readFileSync(path.join(dir, "verify-key.ts"), "utf8");

  it("reads the key hidden and hands it over on standard input only", () => {
    expect(ps1).toContain(
      "Read-Host 'Paste the key from your password manager (44 characters, hidden)' -AsSecureString",
    );
    expect(ps1).toMatch(/\.Password \| & node \$script:TsxCli \$verifier/);
    expect(ps1).not.toMatch(/\$env:[A-Z_]*KEY\s*=/);
    expect(ps1).not.toMatch(/Out-File|Set-Content|Add-Content|Start-Transcript/);
    expect(ts).not.toMatch(/process\.argv/);
  });

  it("refuses production and reads the copy read-only", () => {
    expect(ps1.indexOf("Invoke-DrillTool @('guard-db')")).toBeLessThan(ps1.indexOf("Read-Host"));
    expect(ts).toContain("restoreTargetProblem(prod, restore)");
    expect(ts).toContain('client.query("begin read only")');
    expect(ts).toContain("to_regclass('restore_drill.marker') is not null");
    expect(ps1.indexOf("Test-Marker 'RESTORE'")).toBeLessThan(ps1.indexOf("Read-Host"));
    expect(ps1).toMatch(/\$env:PGPASSWORD = \$env:RESTORE_DB_PASSWORD\s+try \{/);
    expect(ps1).toMatch(/finally \{\s+Remove-Item Env:PGPASSWORD/);
    expect(ts).toMatch(/connectionString: url/);
    expect(ts).toContain("readSample(restore)");
    expect(ts).not.toMatch(/readSample\(prod\)/);
  });

  it("prints only the verdict", () => {
    const writes = ts.split("\n").filter((line) => /stdout\.write/.test(line));
    expect(writes).toEqual(["  process.stdout.write(`${formatKeyCheck(result)}\\n`);"]);
  });
});
