// 거래 파일 가져오기: 표 읽기(CSV·xlsx·HTML 표), 열 알아보기, 부호, 가리기, 중복, 거절.
// 여기의 기관·가게·금액은 모두 지어낸 것이다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const DATA = mkdtempSync(join(tmpdir(), "open-toss-import-"));
process.env.OPEN_TOSS_DATA = DATA;
const { all, get } = await import("../src/core/db.ts");
const { parseTabular, MAX_FILE_BYTES } = await import("../src/collect/tabular.ts");
const { previewImport, commitImport } = await import("../src/collect/import-file.ts");
const { onCollected } = await import("../src/collect/hooks.ts");
const stash = await import("../src/server/imports.ts");

const file = (name: string, text: string | Buffer) => ({ name, data: Buffer.from(text) });
const account = (id: string) => get<{ institution: string; kind: string; name: string; number_tail: string | null; balance: number }>("SELECT * FROM account WHERE id = ?", id)!;
const txns = (id: string) => all<{ occurred_at: string; amount: number; description: string; counterparty: string | null; balance_after: number | null }>(
  "SELECT occurred_at, amount, description, counterparty, balance_after FROM txn WHERE account_id = ? ORDER BY occurred_at, description", id);

/** 시험용 zip. 실제 크기와 다른 크기를 적어 넣을 수 있다(압축 폭탄 흉내). */
function zip(files: Record<string, string | Buffer>, options: { store?: boolean; claim?: (name: string, size: number) => number } = {}): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), nameBytes = Buffer.from(name);
    const packed = options.store ? data : deflateRawSync(data);
    const size = options.claim?.(name, data.length) ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(options.store ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(options.store ? 0 : 8, 10);
    head.writeUInt32LE(crc32(data), 16); head.writeUInt32LE(packed.length, 20); head.writeUInt32LE(size, 24); head.writeUInt16LE(nameBytes.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    central.push(head, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const SHEET = `<worksheet><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>케이뱅크 거래내역</t></is></c></row>
<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="s"><v>1</v></c><c r="C3" t="s"><v>2</v></c><c r="D3" t="s"><v>3</v></c><c r="E3" t="s"><v>4</v></c></row>
<row r="4"><c r="A4" s="1"><v>46357</v></c><c r="B4" t="s"><v>5</v></c><c r="C4" s="3"><v>152300</v></c><c r="E4"><v>847700</v></c></row>
<row r="5"><c r="A5" s="2"><v>46358.54537037</v></c><c r="B5" t="inlineStr"><is><t>시험 이자</t></is></c><c r="D5"><v>1200</v></c><c r="E5"><v>848900</v></c></row>
</sheetData><mergeCells count="1"><mergeCell ref="A1:E1"/></mergeCells></worksheet>`;
/** 시험용 .xlsx: 공유 문자열, 인라인 문자열, 날짜 서식(내장 14번·사용자 서식), 빠진 칸이 들어 있다. */
const xlsx = (sheet = SHEET, options: Parameters<typeof zip>[1] = {}) => zip({
  "[Content_Types].xml": "<Types/>",
  "xl/workbook.xml": `<workbook><sheets><sheet name="거래내역" sheetId="1" r:id="rId3"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="styles.xml"/><Relationship Id="rId3" Target="worksheets/data.xml"/></Relationships>`,
  "xl/sharedStrings.xml": `<sst><si><t>거래일자</t></si><si><t>적요</t></si><si><r><t>출금</t></r><r><t>액</t></r></si><si><t>입금액</t></si><si><t>잔액</t></si><si><t>관리비 &amp; 수도</t><rPh sb="0" eb="1"><t>읽는법</t></rPh></si></sst>`,
  "xl/styles.xml": `<styleSheet><numFmts count="1"><numFmt numFmtId="176" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="176"/><xf numFmtId="3"/></cellXfs></styleSheet>`,
  "xl/worksheets/data.xml": sheet,
}, options);

// "거래일시,적요,출금액,입금액,잔액 / 2026.12.01 13:05,똠얌꿍 식당,"12,000",0,"988,000"" 을 CP949로 저장한 것.
// "똠"은 EUC-KR 완성형에 없고 CP949 확장에만 있는 글자다.
const CP949_CSV = Buffer.from("sMW3ocDPvcMswPu/5CzD4rHdvtcswNSx3b7XLMDcvtcKMjAyNi4xMi4wMSAxMzowNSyMY77ksuEgvcS05ywiMTIsMDAwIiwwLCI5ODgsMDAwIgo=", "base64");
// meta에 charset=euc-kr 을 적은 HTML 표를 EUC-KR로 저장한 것. 줄 내용은 아래 시험에 적혀 있다.
const EUC_KR_HTML = Buffer.from(
  "PGh0bWw+PGhlYWQ+PG1ldGEgaHR0cC1lcXVpdj0iQ29udGVudC1UeXBlIiBjb250ZW50PSJ0ZXh0L2h0bWw7IGNoYXJzZXQ9ZXVjLWtyIj48L2hlYWQ+PGJvZHk+Cjx0YWJsZT48dHI+PHRkIGNvbHNwYW49IjciPr3Dx+jAusfgILDFt6Gzu7+qwbbIuDwvdGQ+PC90cj4KPHRyPjx0aD6wxbehwM/A2jwvdGg+PHRoPrDFt6G9w7CjPC90aD48dGg+wPu/5DwvdGg+PHRoPsPisd0ov/gpPC90aD48dGg+wNSx3Si/+Ck8L3RoPjx0aD6zu7/rPC90aD48dGg+wNy+1yi/+Ck8L3RoPjwvdHI+Cjx0cj48dGQ+MjAyNi0xMi0wMTwvdGQ+PHRkPjA5OjAzOjEwPC90ZD48dGQ+wMzDvDwvdGQ+PHRkPjA8L3RkPjx0ZD40LDE1MCwwMDA8L3RkPjx0ZD6x3r+pICZhbXA7ILvzv6k8L3RkPjx0ZD41LDE1MCwwMDA8L3RkPjwvdHI+Cjx0cj48dGQ+MjAyNi0xMi0wMjwvdGQ+PHRkPjEyOjMwOjAwPC90ZD48dGQ+w7zFqTwvdGQ+PHRkPjgsNTAwPC90ZD48dGQ+Jm5ic3A7PC90ZD48dGQ+sei55LOqtvM8YnI+v6q778GhPC90ZD48dGQ+NSwxNDEsNTAwPC90ZD48L3RyPgo8L3RhYmxlPjwvYm9keT48L2h0bWw+Cg==",
  "base64",
);

test("CSV는 따옴표 안의 쉼표와 줄바꿈, BOM, 탭 구분을 읽는다", () => {
  const csv = parseTabular(Buffer.from('﻿거래일,내용,금액\r\n2026-12-01,"시험상회, 본점","1,500"\r\n2026-12-02,"두 줄\n가게","그는 ""단골""",\r\n'));
  assert.equal(csv.format, "csv");
  assert.deepEqual(csv.rows, [["거래일", "내용", "금액"], ["2026-12-01", "시험상회, 본점", "1,500"], ["2026-12-02", "두 줄 가게", '그는 "단골"']]);
  const tsv = parseTabular(Buffer.from('거래일\t내용\t금액\n2026-12-01\t가게, 지점\t="0012"\n'));
  assert.deepEqual(tsv.rows[1], ["2026-12-01", "가게, 지점", "0012"]);
});

test("EUC-KR·CP949로 저장한 CSV도 한글이 깨지지 않는다", () => {
  const preview = previewImport({ name: "거래.csv", data: CP949_CSV });
  assert.deepEqual(preview.headers, ["거래일시", "적요", "출금액", "입금액", "잔액"]);
  assert.deepEqual(preview.sample, [{ occurredAt: "2026-12-01 13:05", amount: -12_000, description: "똠얌꿍 식당", balanceAfter: 988_000 }]);
});

test("엑셀 이름으로 내려받은 HTML 표를 읽고, meta에 적힌 EUC-KR도 따른다", () => {
  const table = parseTabular(EUC_KR_HTML);
  assert.equal(table.format, "html");
  assert.deepEqual(table.rows[0], ["시험은행 거래내역조회"]); // 합친 칸 뒤의 빈 칸은 줄 끝에서 지운다
  assert.deepEqual(table.rows[3], ["2026-12-02", "12:30:00", "체크", "8,500", "", "김밥나라 역삼점", "5,141,500"]);

  const preview = previewImport({ name: "거래내역.xls", data: EUC_KR_HTML });
  assert.equal(preview.headerRow, 1);
  assert.equal(preview.kindGuess, "bank");
  // 날짜와 시간이 다른 열이어도 한 시각으로 합치고, 내용이 있으면 적요 대신 내용을 쓴다.
  assert.deepEqual(preview.sample, [
    { occurredAt: "2026-12-01 09:03", amount: 4_150_000, description: "급여 & 상여", balanceAfter: 5_150_000 },
    { occurredAt: "2026-12-02 12:30", amount: -8_500, description: "김밥나라 역삼점", balanceAfter: 5_141_500 },
  ]);

  const utf8 = parseTabular(Buffer.from("<TABLE><TR><TH>이용일<TH>가맹점명<TH>이용금액</TR><TR><TD>12/01<TD>시험&#44032;게<TD>3,000</TR></TABLE>"));
  assert.deepEqual(utf8.rows, [["이용일", "가맹점명", "이용금액"], ["12/01", "시험가게", "3,000"]]); // 닫는 태그가 없어도 읽는다
});

test("xlsx는 공유 문자열·인라인 문자열·날짜 서식을 읽고 빈 칸은 칸 주소로 자리를 잡는다", () => {
  for (const store of [false, true]) {
    const table = parseTabular(xlsx(SHEET, { store }));
    assert.equal(table.format, "xlsx");
    assert.deepEqual(table.rows, [
      ["케이뱅크 거래내역"],
      [],
      ["거래일자", "적요", "출금액", "입금액", "잔액"],
      ["2026-12-01", "관리비 & 수도", "152300", "", "847700"],
      ["2026-12-02 13:05:20", "시험 이자", "", "1200", "848900"],
    ]);
  }
  const preview = previewImport({ name: "내역.xlsx", data: xlsx() });
  assert.equal(preview.headerRow, 2);
  assert.equal(preview.suggested.institution, "케이뱅크");
  assert.deepEqual(preview.sample.map((r) => [r.occurredAt, r.amount]), [["2026-12-01 00:00", -152_300], ["2026-12-02 13:05", 1_200]]);
});

test("제목 줄 위의 안내 줄을 건너뛰고 열을 알아보며, 합계 줄은 이유와 함께 뺀다", () => {
  const preview = previewImport(file("내역.csv", [
    "케이뱅크 거래내역조회",
    "계좌번호,110-234-567890",
    "조회기간,2026.11.01 ~ 2026.12.01",
    ",",
    "거래일시,적요,기재내용,찾으신금액,맡기신금액,거래후 잔액(원),메모",
    '2026.12.01 09:00:00,체크카드,시험빵집,"3,200",,"996,800",',
    '2026.11.30 18:20:00,타행이체,,,"1,000,000","1,000,000",용돈',
    '합계,,,"3,200","1,000,000",,',
  ].join("\n")));
  assert.equal(preview.headerRow, 4);
  assert.deepEqual(preview.mapping, { date: 0, summary: 1, description: 2, out: 3, in: 4, balance: 5, memo: 6 });
  assert.equal(preview.kindGuess, "bank");
  assert.deepEqual([preview.totalRows, preview.parsedRows, preview.skippedRows], [3, 2, 1]);
  assert.deepEqual(preview.skipped.map((s) => [s.row, s.reason]), [[8, "합계 줄"]]);
  assert.deepEqual(preview.dateRange, { from: "2026-11-30", to: "2026-12-01" });
  assert.deepEqual([preview.sumIn, preview.sumOut], [1_000_000, 3_200]);
  // 내용이 빈 줄은 적요를 쓰고, 메모는 상대 칸에 남긴다. 최신순 파일이면 첫 줄의 잔액이 지금 잔액이다.
  assert.deepEqual(preview.sample[1], { occurredAt: "2026-11-30 18:20", amount: 1_000_000, description: "타행이체", counterparty: "용돈", balanceAfter: 1_000_000 });
  assert.equal(preview.latestBalance, 996_800);
  // 계좌번호는 끝 네 자리만 짐작해 돌려준다.
  assert.deepEqual(preview.suggested, { institution: "케이뱅크", numberTail: "7890" });
  assert.ok(!JSON.stringify(preview).includes("567890"));

  assert.throws(() => previewImport(file("메모.csv", "이름,전화\n가,나\n")), /제목 줄을 찾지 못했습니다/);
});

test("금액이 한 열이면 구분(입금·출금)과 부호로 방향을 정한다", () => {
  const preview = previewImport(file("내역.csv", [
    "거래일,구분,거래금액,내용",
    '2026-12-01,출금,"5,000원",시험편의점',
    '2026-12-01,입금,"70,000",시험환급',
    "2026-12-02,출금,-2500,시험버스",
    "2026-12-03,기타,(1200),시험수수료",
    "2026-12-04,기타,0,시험조회",
    "2026-12-05,기타,칠천원,시험오류",
  ].join("\n")));
  assert.deepEqual(preview.sample.map((r) => r.amount), [-5_000, 70_000, -2_500, -1_200]);
  assert.deepEqual(preview.skipped.map((s) => s.reason), ["금액이 0원", "금액을 읽지 못함"]);
  assert.deepEqual(preview.warnings, []);

  // 부호도 구분도 없으면 그 사실을 알려 준다.
  const plain = previewImport(file("내역.csv", "거래일,금액,내용\n2026-12-01,1000,가\n2026-12-02,2000,나\n"));
  assert.match(plain.warnings.join(" "), /모두 들어온 돈으로 읽었어요/);
});

test("카드 파일은 쓴 돈을 음수로, 취소는 되돌리고, 할부는 전체 금액 한 번으로 넣는다", () => {
  const first = file("카드.csv", [
    "이용일시,가맹점명,이용금액,할부,승인구분",
    '2026-12-01 12:00,시험식당,"30,000",일시불,승인',
    '2026-12-01 13:00,시험마트,"12,000",일시불,승인',
    '2026-12-01 13:30,시험마트,"12,000",일시불,취소',
    '2026-12-02 10:00,시험가전,"1,200,000",12개월,승인',
    '2026-12-03 09:00,시험서점,"-8,000",일시불,승인',
  ].join("\n"));
  const preview = previewImport(first);
  assert.equal(preview.kindGuess, "card");
  assert.deepEqual(preview.sample.map((r) => r.amount), [-30_000, -12_000, 12_000, -1_200_000, 8_000]);
  assert.deepEqual([preview.sumOut, preview.sumIn], [1_242_000, 20_000]);

  const options = { institution: "시험카드", accountName: "시험 신용카드", kind: "card" as const, numberTail: "4242" };
  const saved = commitImport(first, { ...options, balance: 999_999 });
  assert.deepEqual([saved.inserted, saved.duplicates], [5, 0]);
  // 카드는 잔액을 적어도 0으로 둔다 (쓴 돈이지 가진 돈이 아니다).
  assert.equal(account(saved.accountId).balance, 0);
  assert.equal(account(saved.accountId).kind, "card");

  // 다음 달 명세서에 같은 할부 거래가 또 나와도 한 번만 들어간다.
  const next = commitImport(file("카드-다음달.csv", [
    "이용일시,가맹점명,이용금액,할부,승인구분",
    '2026-12-02 10:00,시험가전,"1,200,000",12개월,승인',
    '2027-01-05 19:00,시험식당,"21,000",일시불,승인',
  ].join("\n")), options);
  assert.deepEqual([next.inserted, next.duplicates], [1, 1]);
  assert.equal(txns(saved.accountId).filter((t) => t.description === "시험가전").length, 1);

  // 취소 금액이 따로 있는 파일: 전액 취소는 빼고, 일부 취소는 남은 금액만 넣는다.
  const withCancel = previewImport(file("카드2.csv", [
    "이용일,이용하신곳,이용금액,취소금액",
    "2026.12.06,시험문구,9000,9000",
    "2026.12.07,시험택시,15000,5000",
  ].join("\n")));
  assert.deepEqual(withCancel.sample.map((r) => [r.description, r.amount]), [["시험택시", -10_000]]);
  assert.deepEqual(withCancel.skipped.map((s) => s.reason), ["전액 취소된 거래"]);

  // 종류를 통장으로 바꾸면 같은 금액을 들어온 돈으로 읽는다. 그래서 종류를 고를 수 있게 한다.
  assert.equal(previewImport(first, { kind: "bank" }).sample[0].amount, 30_000);
});

test("여러 날짜 표기와 엑셀 날짜 번호를 읽고, 연도가 없으면 파일의 다른 날짜로 정한다", () => {
  const preview = previewImport(file("내역.csv", [
    "일자,금액,내용",
    "2026.12.01,-1000,가",
    "2026-12-02 13:05:22,-1000,나",
    "20261203,-1000,다",
    "2026년 12월 4일,-1000,라",
    "26.12.05,-1000,마",
    "46362,-1000,바",
    "12/07,-1000,사",
    "20261208143000,-1000,아",
  ].join("\n")));
  assert.deepEqual(preview.sample.map((r) => r.occurredAt), [
    "2026-12-01 00:00", "2026-12-02 13:05", "2026-12-03 00:00", "2026-12-04 00:00", "2026-12-05 00:00", "2026-12-06 00:00", "2026-12-07 00:00", "2026-12-08 14:30",
  ]);
  const more = previewImport(file("내역.csv", "일자,금액,내용\n12/9/2026 오후 1:05,-1000,자\n46363.75,-1000,차\n2026-13-01,-1000,카\n"));
  assert.deepEqual(more.sample.map((r) => r.occurredAt), ["2026-12-09 13:05", "2026-12-07 18:00"]);
  assert.deepEqual(more.skipped.map((s) => s.reason), ["날짜를 읽지 못함"]);

  // 연도가 없는 카드 내역: 조회 기간의 끝(2027.01.10)을 기준으로, 그보다 뒤가 되는 날짜는 지난해로 본다.
  const yearless = previewImport(file("카드.csv", [
    "조회기간,2026.12.11 ~ 2027.01.10",
    "이용일,가맹점명,이용금액",
    "01/05,시험가게,3000",
    "12/28,시험가게,4000",
  ].join("\n")));
  assert.deepEqual(yearless.sample.map((r) => r.occurredAt), ["2027-01-05 00:00", "2026-12-28 00:00"]);
  // 파일 이름의 날짜도 기준이 된다.
  const named = previewImport(file("이용내역_20260131.csv", "이용일,가맹점명,이용금액\n01/30,시험가게,3000\n12/31,시험가게,4000\n"));
  assert.deepEqual(named.sample.map((r) => r.occurredAt), ["2026-01-30 00:00", "2025-12-31 00:00"]);
});

test("적요와 이름의 긴 숫자는 가리고, 끝 네 자리가 아닌 번호는 받지 않는다", () => {
  const source = file("내역.csv", [
    "거래일시,적요,출금액,입금액,잔액,받는분",
    "2026-12-01 10:00,이체 110-234-567890 시험상점,50000,0,950000,시험상대 01012345678",
    "2026-12-02 11:00,주문 20261202 1234,1000,0,949000,",
  ].join("\n"));
  const options = { institution: "시험은행", accountName: "통장 123-456-789012", kind: "bank" as const, numberTail: "9012" };
  for (const numberTail of ["12345", "12a4", "123-456-789012", "901"]) {
    assert.throws(() => commitImport(source, { ...options, numberTail }), /끝 네 자리는 숫자 4개/);
  }
  assert.throws(() => commitImport(source, { ...options, institution: " " }), /기관 이름을 적어 주세요/);
  assert.throws(() => commitImport(source, { ...options, kind: "loan" as never }), /계좌 종류/);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM account WHERE institution = '시험은행'")!.n, 0); // 거절하면 아무것도 넣지 않는다

  const saved = commitImport(source, options);
  assert.equal(saved.accountName, "통장 ****9012");
  assert.deepEqual(txns(saved.accountId).map((t) => [t.description, t.counterparty]), [
    ["이체 ****7890 시험상점", "시험상대 ****5678"],
    ["주문 ****1234", null],
  ]);
  // 원장의 글 칸 어디에도 긴 숫자가 남지 않는다.
  const stored = JSON.stringify([all("SELECT institution, name, number_tail FROM account"), all("SELECT description, counterparty FROM txn")]);
  assert.ok(!/\d{5,}/.test(stored));
});

test("같은 파일을 다시 가져오면 새로 넣는 거래가 없고, 겹치는 파일은 새 거래만 넣는다", () => {
  const options = { institution: "시험은행", accountName: "생활비 통장", kind: "bank" as const, numberTail: "1111" };
  const december = file("12월.csv", [
    "거래일시,적요,출금액,입금액,잔액",
    "2026-12-01 09:00,시험급여,0,3000000,3500000",
    "2026-12-02 12:10,시험식당,9000,0,3491000",
    "2026-12-03 08:30,시험카페,4500,0,3486500",
  ].join("\n"));
  const collected: number[] = [];
  onCollected((done) => collected.push(done.inserted));

  const first = commitImport(december, options);
  assert.deepEqual([first.received, first.inserted, first.duplicates], [3, 3, 0]);
  assert.equal(account(first.accountId).balance, 3_486_500); // 파일의 마지막 잔액
  const again = commitImport(december, options);
  assert.deepEqual([again.received, again.inserted, again.duplicates], [3, 0, 3]);
  assert.equal(again.accountId, first.accountId);

  // 기간이 겹치는 파일: 이미 있는 줄은 건너뛰고 새 줄만 넣는다.
  const overlap = commitImport(file("12월-2.csv", [
    "거래일시,적요,출금액,입금액,잔액",
    "2026-12-03 08:30,시험카페,4500,0,3486500",
    "2026-12-04 19:00,시험서점,15000,0,3471500",
  ].join("\n")), options);
  assert.deepEqual([overlap.inserted, overlap.duplicates], [1, 1]);
  assert.equal(account(first.accountId).balance, 3_471_500);
  assert.equal(txns(first.accountId).length, 4);

  // 더 오래된 파일을 나중에 넣어도 지금 잔액은 그대로 둔다. 직접 적은 잔액은 그대로 쓴다.
  const older = file("11월.csv", "거래일시,적요,출금액,입금액,잔액\n2026-11-20 10:00,시험약국,6000,0,500000\n");
  commitImport(older, options);
  assert.equal(account(first.accountId).balance, 3_471_500);
  commitImport(older, { ...options, balance: 3_400_000 });
  assert.equal(account(first.accountId).balance, 3_400_000);

  // 넣은 뒤에는 수집 때와 같은 뒤처리가 돈다: 새 거래 수를 알리고 순자산을 기록한다.
  assert.deepEqual(collected, [3, 0, 1, 1, 0]);
  assert.ok(get("SELECT 1 FROM networth_snapshot"));
});

test("시각이 없는 파일에서 하루에 같은 가게·같은 금액이 두 번이면 둘 다 넣는다", () => {
  const source = file("카드.csv", [
    "이용일,가맹점명,이용금액",
    "2026.12.05,시험카페,4500",
    "2026.12.05,시험카페,4500",
    "2026.12.05,시험빵집,4500",
  ].join("\n"));
  const options = { institution: "시험카드", accountName: "시험 체크카드", kind: "card" as const };
  const first = commitImport(source, options);
  assert.deepEqual([first.inserted, first.duplicates], [3, 0]);
  assert.deepEqual(txns(first.accountId).map((t) => [t.occurred_at, t.description]), [
    ["2026-12-05 00:00", "시험빵집"], ["2026-12-05 00:00", "시험카페"], ["2026-12-05 00:01", "시험카페"],
  ]);
  assert.equal(commitImport(source, options).inserted, 0);
  assert.equal(account(first.accountId).number_tail, null);
});

test("잘못 알아본 열은 사용자가 고친 대로 읽는다", () => {
  const source = file("내역.csv", "거래일,비고,금액,진짜 금액\n2026-12-01,시험가게,1,-7000\n");
  const guessed = previewImport(source);
  assert.deepEqual(guessed.mapping, { date: 0, amount: 2, memo: 1 });
  const fixed = previewImport(source, { mapping: { amount: 3, description: 1 } });
  assert.deepEqual(fixed.mapping, { date: 0, amount: 3, description: 1 }); // 한 열은 한 역할만 맡는다
  assert.deepEqual(fixed.sample, [{ occurredAt: "2026-12-01 00:00", amount: -7_000, description: "시험가게" }]);
  // 금액 열을 없애면 무엇이 빠졌는지 알려 주고 줄은 읽지 않는다.
  const broken = previewImport(source, { mapping: { amount: null } });
  assert.equal(broken.parsedRows, 0);
  assert.match(broken.warnings.join(" "), /금액 열을 찾지 못했어요/);
  assert.throws(() => previewImport(source, { mapping: { amount: 999 } }), /열을 고른 값/);
  assert.throws(() => previewImport(source, { mapping: { 없는역할: 1 } as never }), /열을 고른 값/);
  assert.throws(() => commitImport(source, { institution: "시험은행", accountName: "통장", kind: "bank", mapping: { amount: null } }), /가져올 거래가 없습니다/);
});

test("옛 엑셀(.xls)과 PDF는 받지 않고 어떻게 하면 되는지 알려 준다", () => {
  const biff = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  assert.throws(() => previewImport({ name: "거래내역.xls", data: biff }), /옛 엑셀 형식.*\.xlsx나 CSV로 바꿔서/);
  assert.throws(() => parseTabular(Buffer.from("%PDF-1.7\n")), /PDF는 읽지 못합니다/);
  assert.throws(() => parseTabular(Buffer.alloc(0)), /빈 파일/);
  assert.throws(() => parseTabular(Buffer.from([0x00, 0x01, 0x02, 0x00, 0x09, 0x08])), /읽을 수 없는 형식/);
  assert.throws(() => parseTabular(zip({ "word/document.xml": "<w/>" })), /읽을 수 없는 형식/);
});

test("너무 큰 파일과 압축을 풀면 너무 커지는 파일은 읽지 않는다", () => {
  assert.throws(() => parseTabular(Buffer.alloc(MAX_FILE_BYTES + 1, 0x61)), /10MB까지/);
  // 실제로 40MB로 풀리는 시트 (압축하면 수십 KB).
  assert.throws(() => parseTabular(xlsx(" ".repeat(40 * 1024 * 1024))), /압축을 풀면 너무 커지는/);
  // 크기를 작게 속인 시트: 적힌 크기보다 많이 풀리면 멈춘다.
  const lying = xlsx(`<worksheet><sheetData>${" ".repeat(5 * 1024 * 1024)}</sheetData></worksheet>`, { claim: (name, size) => (name.includes("worksheets") ? 1000 : size) });
  assert.throws(() => parseTabular(lying), /압축을 풀면 너무 커지는/);
  // 줄 번호가 터무니없이 큰 시트는 한도까지만 읽는다.
  const sparse = parseTabular(xlsx(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>거래일</t></is></c></row><row r="1048576"><c r="A1048576"><v>1</v></c></row></sheetData></worksheet>`));
  assert.equal(sparse.truncated, true);
  assert.deepEqual(sparse.rows, [["거래일"]]);
  assert.throws(() => parseTabular(Buffer.concat([xlsx().subarray(0, 200), Buffer.alloc(40)])), /깨져 있어/);
});

test("닫히지 않은 태그와 주석이 가득한 파일도 오래 붙잡지 않고 거절한다", () => {
  const started = performance.now();
  for (const hostile of ["<!--".repeat(300_000), "<script".repeat(300_000), "<tr ".repeat(300_000), "<tr><td".repeat(200_000), "<".repeat(1_000_000)]) {
    assert.throws(() => parseTabular(Buffer.from(`<table>${hostile}`)), /표를 찾지 못했습니다/);
  }
  const sheet = `<worksheet><sheetData>${'<row r="1"><c r="A1"><v>1'.repeat(200_000)}`;
  assert.throws(() => parseTabular(xlsx(sheet)), /표를 찾지 못했습니다/);
  // 정규식으로 짝을 찾으면 입력 길이의 제곱만큼 걸려 수십 초가 된다. 넉넉히 잡아도 몇 초 안이어야 한다.
  assert.ok(performance.now() - started < 5_000);
});

test("올려 둔 파일은 데이터 폴더의 tmp에만 두고, 넣거나 시간이 지나면 지운다", () => {
  const dir = join(DATA, "tmp", "import");
  const id = stash.stashImport("../거래.csv", Buffer.from("거래일,금액\n"));
  assert.deepEqual(readdirSync(dir), [id]);
  assert.deepEqual(stash.readImport(id), { name: "..거래.csv", data: Buffer.from("거래일,금액\n") }); // 경로 구분 기호는 지운다
  stash.dropImport(id);
  assert.deepEqual(readdirSync(dir), []);
  assert.throws(() => stash.readImport(id), /다시 골라 주세요/);
  assert.throws(() => stash.readImport("../settings.json"), /다시 골라 주세요/);

  const old = stash.stashImport("옛.csv", Buffer.from("a"), Date.now() - stash.IMPORT_TTL_MS - 1000);
  assert.throws(() => stash.readImport(old), /보관 시간이 지났어요/);
  assert.ok(!existsSync(join(dir, old)));
  // 확정하지 않은 파일이 한없이 쌓이지 않는다.
  for (let i = 0; i < 12; i++) stash.stashImport(`${i}.csv`, Buffer.from("a"));
  assert.equal(readdirSync(dir).length, 8);
});
