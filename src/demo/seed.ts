// 데모 모드의 가짜 원장. 폰이나 은행에는 접속하지 않는다.
import { get, newId, now, run } from "../core/db.ts";
import { saveAsset } from "../core/assets.ts";
import { replaceHoldings, snapshotNetworth, upsertAccounts, upsertLoans, upsertTransactions } from "../core/ledger.ts";

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

const SPEND: [string, number, number, number][] = [
  ["스타벅스 강남R점", 4500, 9800, 0.3], ["메가커피 역삼점", 2000, 5500, 0.25], ["배달의민족", 14000, 32000, 0.28],
  ["쿠팡이츠", 12000, 28000, 0.12], ["GS25 역삼타워점", 1800, 9500, 0.35], ["CU 강남대로점", 1500, 8000, 0.2],
  ["쿠팡", 9900, 89000, 0.22], ["이마트 역삼점", 23000, 98000, 0.08], ["카카오T택시", 5800, 24000, 0.1],
  ["티머니 교통카드충전", 30000, 50000, 0.04], ["올리브영 강남점", 12000, 54000, 0.05], ["무신사", 29000, 139000, 0.03],
  ["김밥천국 역삼점", 5500, 12000, 0.2], ["교촌치킨 역삼점", 21000, 28000, 0.05], ["CGV 강남", 14000, 30000, 0.03],
  ["역삼연세내과의원", 5200, 18000, 0.02], ["온누리약국", 3000, 12000, 0.02], ["다이소 강남본점", 3000, 21000, 0.04],
];
const MONTHLY: [number, string, number][] = [
  [25, "급여 (주)오픈컴퍼니", 4_150_000], [26, "월세 김집주", -850_000], [27, "모으기", -700_000],
  [5, "SKT 통신요금", -69_000], [10, "넷플릭스", -17_000], [12, "유튜브프리미엄", -14_900], [15, "Claude 구독", -29_000],
  [14, "카드 결제대금", -412_000], [20, "삼성화재 보험료", -87_300], [28, "증권 입금", -500_000], [18, "한국전력 전기요금", -38_200],
];
// 카드로 긁는 가맹점 → 아래 CARDS의 몇 번째 카드인지. 나머지는 통장에서 바로 빠진다.
const ON_CARD: Record<string, number> = { "배달의민족": 0, "쿠팡이츠": 0, "카카오T택시": 0, "CGV 강남": 0, "올리브영 강남점": 1, "무신사": 1 };
const CARDS = [{ name: "데모카드 M", numberTail: "4242" }, { name: "데모카드 ZERO", numberTail: "7781" }, { name: "데모 체크카드", numberTail: "3305" }];

/**
 * "돈이 필요할 때"를 보여 주기 위한 가짜 값: 대출 하나, 사용자가 알려 준 것으로 치는 신용점수·연소득·고용 형태, 담보가 될 수 있는 자산 하나.
 * 대출·개인 정보·직접 적은 자산이 하나도 없을 때만 넣는다 (예전에 만든 데모 폴더에도 한 번 채워진다).
 */
function seedBorrowingDemo() {
  if (get("SELECT 1 FROM loan") || get("SELECT 1 FROM profile_fact") || get("SELECT 1 FROM asset")) return;
  // 1,800만원, 연 5.8%, 60개월 원리금균등이면 월 약 34만 6천원.
  upsertLoans([{ institution: "데모은행", name: "직장인 신용대출", balance: 18_000_000, rate: 0.058, monthlyPayment: 346_000 }]);
  for (const [key, value] of [["credit_score", "870"], ["annual_income", "62000000"], ["employment_type", "정규직"], ["housing_status", "월세"]]) {
    run("INSERT OR IGNORE INTO profile_fact (key, value, source, updated_at) VALUES (?, ?, 'user', ?)", key, value, now());
  }
  saveAsset({ kind: "other", name: "보험 해지환급금", value: 6_200_000, memo: "데모 종신보험" });
  snapshotNetworth();
}

/** 계좌가 없을 때만 같은 가짜 데이터를 채운다. */
export function seedDemoLedger() {
  if (get("SELECT 1 FROM account")) return seedBorrowingDemo();
  const rand = rng(20261206);
  const days = 110;
  const end = new Date(Date.UTC(2026, 11, 5));
  const raw: { at: string; amount: number; desc: string }[] = [];
  const saving: { at: string; amount: number; desc: string }[] = [];
  const carded: { occurredAt: string; amount: number; description: string }[][] = CARDS.map(() => []);
  for (let d = days; d >= 0; d--) {
    const day = new Date(end.getTime() - d * 86400_000);
    const ymd = day.toISOString().slice(0, 10);
    const at = (h: number, m: number) => `${ymd} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    for (const [dom, desc, amount] of MONTHLY) {
      if (day.getUTCDate() !== dom) continue;
      raw.push({ at: at(9, 3 + raw.length % 50), amount, desc });
      if (desc === "모으기") saving.push({ at: at(9, 5), amount: -amount, desc: "모으기 입금" });
    }
    for (const [desc, min, max, p] of SPEND) {
      if (rand() >= p) continue;
      const item = { at: at(8 + Math.floor(rand() * 14), Math.floor(rand() * 60)), amount: -Math.round((min + rand() * (max - min)) / 100) * 100, desc };
      if (desc in ON_CARD) carded[ON_CARD[desc]].push({ occurredAt: item.at, amount: item.amount, description: desc });
      else raw.push(item);
    }
  }
  const withBalance = (items: typeof raw, opening: number) => {
    let balance = opening;
    return items.map((item) => ({ occurredAt: item.at, amount: item.amount, description: item.desc, balanceAfter: (balance += item.amount) }));
  };
  const main = withBalance(raw, 3_200_000);
  const save = withBalance(saving, 8_400_000);
  const [bank, savings, securities] = upsertAccounts([
    { institution: "데모은행", kind: "bank", name: "입출금 통장", numberTail: "4821", balance: main.at(-1)?.balanceAfter ?? 0 },
    { institution: "데모은행", kind: "savings", name: "모으기", numberTail: "9930", balance: save.at(-1)?.balanceAfter ?? 0 },
    { institution: "데모증권", kind: "securities", name: "증권 계좌", numberTail: "1102", balance: 1_240_000 },
  ]);
  upsertTransactions(bank.id, main);
  upsertTransactions(savings.id, save);
  // 카드는 승인 내역만 쌓고 잔액은 0으로 둔다 (실제 수집과 같다). 마지막 카드는 쓴 적이 없는 카드.
  const cards = upsertAccounts(CARDS.map((c) => ({ institution: "데모카드", kind: "card" as const, ...c, balance: 0 })));
  cards.forEach((card, i) => upsertTransactions(card.id, carded[i]));
  replaceHoldings(securities.id, [
    { symbol: "360750", name: "TIGER 미국S&P500", quantity: 310, avgPrice: 18_920, currentPrice: 21_450, value: 310 * 21_450 },
    { symbol: "005930", name: "삼성전자", quantity: 42, avgPrice: 71_500, currentPrice: 78_300, value: 42 * 78_300 },
    { symbol: "133690", name: "TIGER 미국나스닥100", quantity: 15, avgPrice: 118_400, currentPrice: 132_800, value: 15 * 132_800 },
  ]);
  seedBorrowingDemo();
  snapshotNetworth();
  run("INSERT INTO sync_run (id, finished_at, summary) VALUES (?, ?, ?)", newId("sync"), now(), "데모 데이터");
}
