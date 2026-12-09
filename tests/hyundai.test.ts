import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadHyundaiCardConfig, resolveHyundaiCardDateRange } from "../src/connectors/hyundai-card/config.ts";
import { buildHyundaiDelfinoContent } from "../src/connectors/hyundai-card/cert-login.ts";
import type { HyundaiApprovalSourceRow } from "../src/connectors/hyundai-card/client.ts";
import { normalizeHyundaiApprovalRowsWithDiagnostics } from "../src/connectors/hyundai-card/normalize.ts";

test("로그인 확인 없이는 인증서를 읽지 않고 점검만 한다", () => {
  const config = loadHyundaiCardConfig({
    from: "20261206",
    to: "20261208",
    dryRun: true,
    confirmLockoutRisk: true,
  }, { OPEN_TOSS_IBK_SIGN_CERT_DER: "not-base64" });
  assert.equal(config.dryRun, true);
  assert.equal(config.certificate, null);
});

test("실제 수집은 기업은행과 같은 인증서 값이 있어야 한다", () => {
  assert.throws(
    () => loadHyundaiCardConfig({ confirmLockoutRisk: true }, {}),
    /OPEN_TOSS_IBK_SIGN_CERT_DER/
  );
});

test("로그인 원문은 nonce 계약만 따른다", () => {
  assert.equal(
    buildHyundaiDelfinoContent("abcDEF0123456789abcd01234567="),
    "login=certLogin&delfinoNonce=abcDEF0123456789abcd01234567%3D"
  );
  assert.throws(() => buildHyundaiDelfinoContent("bad nonce"), /nonce/);
});

test("조회 기간은 최근 3일과 93일 한도를 지킨다", () => {
  assert.deepEqual(
    resolveHyundaiCardDateRange({}, new Date("2026-12-08T00:00:00Z")),
    { startDate: "20261206", endDate: "20261208" }
  );
  assert.deepEqual(
    resolveHyundaiCardDateRange({ from: "20260101", to: "20260403" }),
    { startDate: "20260101", endDate: "20260403" }
  );
  assert.throws(() => resolveHyundaiCardDateRange({ from: "20260101", to: "20260404" }), /93/);
});

test("승인 정규화는 끝 4자리만 남기고 기간 밖과 깨진 행을 거른다", () => {
  const result = normalizeHyundaiApprovalRowsWithDiagnostics([
    source(),
    source({ avDttm: "20261201010101", avDt: "20261201" }),
    source({ useMrchNm: "", mrchNm: "" }),
    source({ cardNoLast4: "9999" }),
  ], {
    range: { start: "20261206", end: "20261208" },
    collectedAt: "2026-12-08T00:00:00.000Z",
  });
  assert.equal(result.records.length, 2);
  assert.equal(result.dateFilteredCount, 1);
  assert.equal(result.rejectedCount, 1);
  assert.equal(result.records[0].normalized.cardNoMasked, "****-****-****-4242");
  assert.equal(result.records[1].normalized.cardNoMasked, "****-****-****-9999");
  assert.equal(JSON.stringify(result).includes("4242424242424242"), false);
});

test("승인 내역은 카드 잔액을 현금에 넣지 않고 긴 번호를 남기지 않는다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hyundai-ledger-"));
  process.env.OPEN_TOSS_DATA = dir;
  try {
    const { get } = await import("../src/core/db.ts");
    const { importHyundaiApprovals } = await import("../src/collect/import-hyundai.ts");
    const conflict = normalizeHyundaiApprovalRowsWithDiagnostics([
      source({ cardNm: "카드A" }),
      source({ cardNm: "카드B", avNo: "200", useMrchNm: "다른가맹점" }),
    ], context());
    assert.throws(() => importHyundaiApprovals(conflict.records), /상품명/);
    assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM account")?.n, 0);

    const normalized = normalizeHyundaiApprovalRowsWithDiagnostics([
      source({ useMrchNm: "스타벅스 123456789012" }),
      source({ useMrchNm: "스타벅스 123456789012" }),
      source({ avClsf: "1", avAmt: "3000", avNo: "300", avDttm: "20261206150000", useMrchNm: "취소가맹점" }),
    ], context());
    const first = importHyundaiApprovals(normalized.records);
    assert.equal(first.cards, 1);
    assert.equal(first.inserted, 2);
    assert.equal(first.duplicates, 1);
    const again = importHyundaiApprovals(normalized.records);
    assert.equal(again.inserted, 0);
    assert.equal(again.duplicates, 3);

    const net = get<{ cash: number; liabilities: number }>("SELECT * FROM v_networth")!;
    assert.equal(net.cash, 0);
    assert.equal(net.liabilities, 0);
    const account = get<{ kind: string; balance: number; number_tail: string }>(
      "SELECT kind, balance, number_tail FROM account WHERE institution = '현대카드'"
    );
    assert.equal(account?.kind, "card");
    assert.equal(account?.balance, 0);
    assert.equal(account?.number_tail, "4242");
    const purchase = get<{ amount: number; description: string }>(
      "SELECT amount, description FROM txn WHERE description LIKE '스타벅스%'"
    );
    assert.equal(purchase?.amount, -15000);
    assert.equal(purchase?.description, "스타벅스 ****9012");
    const cancel = get<{ amount: number }>("SELECT amount FROM txn WHERE description = '취소가맹점'");
    assert.equal(cancel?.amount, 3000);
    const leaked = get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM txn WHERE description LIKE '%123456%' OR description LIKE '%424242%'"
    );
    assert.equal(leaked?.n, 0);
  } finally {
    // Windows는 열려 있는 DB 파일을 지우지 못한다. 임시 폴더라 남아도 된다.
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

function context() {
  return { range: { start: "20261206", end: "20261208" }, collectedAt: "2026-12-08T00:00:00.000Z" };
}

function source(over: Partial<HyundaiApprovalSourceRow> = {}): HyundaiApprovalSourceRow {
  return {
    acplCrncAmt: "",
    acplCrncCd: "",
    avAmt: "15000",
    avAmtPrcp: "",
    avAmtSrfe: "",
    avAmtTax: "",
    avClsf: "0",
    avDt: "20261206",
    avDttm: "20261206143022",
    avHmsc: "143022",
    avNo: "100",
    avTrxTpCd: "",
    avUseClsfCd: "",
    cancDttm: "",
    cardCd: "",
    cardClsf: "0",
    cardNm: "현대카드M",
    cardNoLast4: "4242424242424242",
    cdapStatCd: "",
    dmfrClsf: "0",
    dmfrMcno: "",
    enptTpCd: "",
    isMth: "",
    mccbCd: "",
    mrchClsf: "",
    mrchNm: "",
    useClsf: "0",
    useMrchNm: "스타벅스",
    ...over,
  };
}
