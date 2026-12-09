import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  halveDateRange, loadIbkPersonalOpenbankConfig, resolveIbkPersonalOpenbankDateRange, splitDateRange,
} from "../src/connectors/ibk-openbank/config.ts";
import { buildIbkDelfinoContent } from "../src/connectors/ibk-openbank/ibk-cert-login.ts";
import { outsideRange } from "../src/connectors/ibk-openbank/ibk-personal-openbank-client.ts";
import {
  accountMask, assertMaskedCollection, inferAccountType, normalizeTransactionRows, parseMoney,
} from "../src/connectors/ibk-openbank/normalize.ts";
import { createDelfinoPkcs7SignedData } from "../src/connectors/npki.ts";
import type { IbkPersonalOpenbankCollection } from "../src/connectors/ibk-openbank/types.ts";

test("로그인 확인 없이는 인증서를 읽지 않고 점검만 한다", () => {
  const config = loadIbkPersonalOpenbankConfig({ from: "20260813", to: "20260815" }, {});
  assert.equal(config.dryRun, true);
  assert.equal(config.certificate, null);
});

test("실제 수집은 인증서 세 값이 모두 있어야 한다", () => {
  assert.throws(() => loadIbkPersonalOpenbankConfig({ confirmLockoutRisk: true }, {}), /OPEN_TOSS_IBK_SIGN_CERT_DER/);
});

test("로그인 원문은 nonce 계약만 따른다", () => {
  assert.equal(buildIbkDelfinoContent("abcDEF0123456789abcd01234567="), "cert-login&delfinoNonce=abcDEF0123456789abcd01234567%3D");
  assert.throws(() => buildIbkDelfinoContent("bad nonce"), /nonce/);
});

test("거래 정규화는 기간 밖을 버리고 긴 번호를 가리며 중복을 합친다", () => {
  const transactions = normalizeTransactionRows({
    institution: "IBK기업은행", identifierLast4: "3456", range: { start: "20260813", end: "20260815" },
    rows: [
      { dateText: "2026.08.15", timeText: "09:31:22", depositText: "1,250,000원", withdrawalText: "0", balanceText: "2,500,000", descriptionText: "이체 123-456-789012", counterpartyText: "상대 9876543210", branchText: "인터넷" },
      { dateText: "2026.08.15", timeText: "09:31:22", depositText: "1,250,000원", withdrawalText: "0", balanceText: "2,500,000", descriptionText: "이체 123-456-789012", counterpartyText: "상대 9876543210", branchText: "인터넷" },
      { dateText: "2026.08.12", timeText: "10:00", depositText: "0", withdrawalText: "100", balanceText: "0", descriptionText: "기간 외", counterpartyText: "", branchText: "" },
    ],
  });
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].depositAmount, 1_250_000);
  assert.equal(transactions[0].description, "이체 ****9012");
  assert.equal(transactions[0].counterpartyMasked, "상대 ****3210");
});

test("계좌 식별자는 끝 4자리만 남긴다", () => {
  assert.equal(accountMask("3456"), "****3456");
  assert.equal(parseMoney("(1,234원)"), -1234);
  assert.equal(inferAccountType("IBK 입출금통장"), "DEMAND_DEPOSIT");
  assert.equal(inferAccountType("정기예금"), "TIME_DEPOSIT");
  const collection = fixture();
  assert.doesNotThrow(() => assertMaskedCollection(collection.accounts));
  collection.accounts[0].productName = "유출 123456789012";
  assert.throws(() => assertMaskedCollection(collection.accounts), /long numeric identifier/);
});

// 서명 검증은 openssl 명령에 맡긴다. 명령이 없는 컴퓨터(일부 Windows)에서는 건너뛴다.
const hasOpenssl = (() => { try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("서명 원문이 CMS에 들어간다", { skip: !hasOpenssl && "openssl 명령이 없습니다" }, () => {
  const directory = mkdtempSync(join(tmpdir(), "open-toss-cms-"));
  try {
    const keyPath = join(directory, "key.pem");
    const certPemPath = join(directory, "cert.pem");
    const certDerPath = join(directory, "cert.der");
    const cmsPath = join(directory, "login.cms");
    const verifiedPath = join(directory, "verified.txt");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPemPath, "-subj", "/CN=IBK Test", "-days", "1"], { stdio: "ignore" });
    execFileSync("openssl", ["x509", "-in", certPemPath, "-outform", "DER", "-out", certDerPath], { stdio: "ignore" });
    const content = "cert-login&delfinoNonce=abcDEF0123456789abcd01234567%3D";
    const signed = createDelfinoPkcs7SignedData({
      keyObject: createPrivateKey(readFileSync(keyPath)), signCertDer: readFileSync(certDerPath), content, signingTimeSeconds: 1_787_000_000,
    });
    writeFileSync(cmsPath, Buffer.from(signed, "base64"));
    execFileSync("openssl", ["cms", "-verify", "-inform", "DER", "-in", cmsPath, "-noverify", "-out", verifiedPath], { stdio: "ignore" });
    assert.equal(readFileSync(verifiedPath, "utf8"), content);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("조회 기간은 31일 창과 6개월 한도를 지킨다", () => {
  assert.deepEqual(splitDateRange("20260817", "20261115"), [
    { start: "20260817", end: "20260916" }, { start: "20260917", end: "20261017" }, { start: "20261018", end: "20261115" },
  ]);
  assert.deepEqual(halveDateRange("20261001", "20261002"), [
    { start: "20261001", end: "20261001" }, { start: "20261002", end: "20261002" },
  ]);
  assert.throws(() => resolveIbkPersonalOpenbankDateRange({ from: "20260101", to: "20261115" }), /184 days or less/);
  assert.equal(outsideRange("2026.08.16", "20260817", "20260916"), true);
  assert.equal(outsideRange("2026-09-16", "20260817", "20260916"), false);
});

test("수집 결과는 원장에 한 번만 들어가고 대출 잔액은 현금에 넣지 않는다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ibk-ledger-"));
  process.env.OPEN_TOSS_DATA = dir;
  try {
    const { get } = await import("../src/core/db.ts");
    const { importIbkCollection } = await import("../src/collect/import-ibk.ts");
    const first = importIbkCollection(fixture());
    assert.equal(first.inserted, 1);
    assert.equal(first.loans, 1);
    assert.equal(first.duplicates, 0);
    const again = importIbkCollection(fixture());
    assert.equal(again.duplicates, 1);
    assert.equal(again.inserted, 0);
    const net = get<{ cash: number; liabilities: number }>("SELECT * FROM v_networth")!;
    assert.equal(net.cash, 2_500_000);
    assert.equal(net.liabilities, 800_000);
    const leaked = get<{ n: number }>("SELECT COUNT(*) AS n FROM txn WHERE description LIKE '%123456%' OR counterparty LIKE '%123456%'");
    assert.equal(leaked?.n, 0);
  } finally {
    // Windows는 열려 있는 DB 파일을 지우지 못한다. 임시 폴더라 남아도 된다.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function fixture(): IbkPersonalOpenbankCollection {
  return {
    connectorId: "bank-ibk-personal-openbank",
    schemaVersion: 1,
    collectedAt: "2026-08-15T09:00:00.000Z",
    range: { start: "20260813", end: "20260815" },
    accounts: [
      {
        source: "IBK", institution: "IBK기업은행", productName: "입출금통장", accountName: "생활비",
        accountNoMasked: "****3456", identifierLast4: "3456", accountType: "DEMAND_DEPOSIT", balance: 2_500_000, currency: "KRW",
        transactions: [{
          transactionAt: "2026-08-15T00:31:22.000Z", occurredOn: "2026-08-15", timeText: "09:31:22",
          direction: "DEPOSIT", depositAmount: 10_000, withdrawalAmount: 0, balanceAfterTransaction: 2_500_000,
          description: "급여 ****9012", counterpartyMasked: null, branchName: null,
          sourceHash: "a".repeat(64),
        }],
      },
      {
        source: "IBK", institution: "IBK기업은행", productName: "신용대출", accountName: null,
        accountNoMasked: "****7788", identifierLast4: "7788", accountType: "LOAN", balance: 800_000, currency: "KRW",
        transactions: [],
      },
    ],
  };
}
