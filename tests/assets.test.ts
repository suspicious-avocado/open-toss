// 직접 적는 자산: 저장·수정·삭제와 순자산 반영.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.OPEN_TOSS_DATA = mkdtempSync(join(tmpdir(), "open-toss-assets-"));
const { get, run, now } = await import("../src/core/db.ts");
const assets = await import("../src/core/assets.ts");
const ledger = await import("../src/core/ledger.ts");

test("자산을 더하면 순자산에 더해지고, 고치고 지우면 그대로 반영된다", () => {
  run("INSERT INTO account (id, institution, kind, name, balance, updated_at) VALUES ('a1', '시험은행', 'bank', '통장', 1000000, ?)", now());
  run("INSERT INTO loan (id, name, balance, updated_at) VALUES ('l1', '신용대출', 300000, ?)", now());
  assert.equal(ledger.overview().networth, 700_000);

  const home = assets.saveAsset({ kind: "real_estate", name: "  전세 보증금  ", value: 200_000_000.4, tenure: "jeonse", memo: "2027년 만기" });
  assert.deepEqual([home.name, home.value, home.tenure, home.memo], ["전세 보증금", 200_000_000, "jeonse", "2027년 만기"]);
  const car = assets.saveAsset({ kind: "car", name: "자동차", value: 15_000_000, tenure: "own" });
  assert.equal(car.tenure, null); // 집이 아니면 구분을 두지 않는다

  const o = ledger.overview();
  assert.equal(o.property, 215_000_000);
  assert.equal(o.networth, 215_700_000);
  assert.deepEqual(o.assets.map((a) => a.name), ["자동차", "전세 보증금"]);
  // 버틸 수 있는 기간 계산에 쓰는 현금·투자에는 섞이지 않는다 (집은 바로 쓸 수 있는 돈이 아니다).
  const base = ledger.financialBaseline();
  assert.deepEqual([base.cash, base.investments, base.property, base.networth], [1_000_000, 0, 215_000_000, 215_700_000]);

  assets.saveAsset({ id: home.id, kind: "real_estate", name: "전세 보증금", value: 210_000_000, tenure: "jeonse" });
  assert.equal(ledger.overview().property, 225_000_000);
  ledger.snapshotNetworth();
  assert.equal(get<{ property: number }>("SELECT property FROM networth_snapshot ORDER BY as_of DESC LIMIT 1")!.property, 225_000_000);

  assert.equal(assets.deleteAsset(car.id), true);
  assert.equal(assets.deleteAsset(car.id), false);
  assert.equal(ledger.overview().networth, 210_700_000);
});

test("잘못된 값은 저장하지 않는다", () => {
  assert.throws(() => assets.saveAsset({ kind: "car", name: " ", value: 1 }), /이름/);
  assert.throws(() => assets.saveAsset({ kind: "car", name: "차", value: -1 }), /금액/);
  assert.throws(() => assets.saveAsset({ kind: "car", name: "차", value: Number.NaN }), /금액/);
  assert.throws(() => assets.saveAsset({ kind: "boat" as never, name: "배", value: 1 }), /종류/);
  assert.throws(() => assets.saveAsset({ id: "asset_none", kind: "car", name: "차", value: 1 }), /없는 자산/);
});
