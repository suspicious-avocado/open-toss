// 발견: 거래 내역에서 사용자가 물어볼 생각을 못 했을 사실을 찾는다.
// 여기에는 순수한 계산만 둔다. 거래 줄(v_txn과 같은 모양)과 잔액을 받아 같은 입력이면 늘 같은 결과를 낸다.
// 서버와 정적 데모의 가짜 서버가 같은 계산을 쓴다. DB나 Node 전용 기능, AI는 쓰지 않는다.
// 숫자는 모두 여기서 계산하고 근거가 된 거래를 함께 돌려준다. 데이터가 모자란 규칙은 짐작하지 않고 건너뛴다.

/** v_txn 뷰의 한 줄에서 계산에 쓰는 칸. */
export type InsightTxn = {
  id: string; occurred_at: string; amount: number; description: string;
  category_id: string; category: string; category_group: string; category_kind: string; account_kind: string;
};
export type InsightInput = {
  txns: InsightTxn[];
  /** 지금의 잔액. 버틸 수 있는 기간과 3년 뒤 예상에 쓴다. */
  cash: number; investments: number; property: number; liabilities: number;
};
export type InsightEvidence = { id: string; occurred_at: string; description: string; amount: number; category: string };
/** 작은 막대 그림. hot은 눈에 띄게 칠할 막대의 자리다. */
export type InsightChart = { labels: string[]; values: number[]; hot: number[]; format: "won" | "percent" | "number" };
export type Insight = {
  /** 규칙 이름. 같은 규칙은 보고서에 한 번만 나온다. */
  id: string;
  /** 무엇에 관한 발견인지(요일, 분류 이름 등). 숫자만 달라진 같은 발견인지 가릴 때 쓴다. */
  subject?: string;
  /** 한 줄로 말하는 사실. 숫자가 들어 있다. */
  title: string;
  detail: string;
  /** 어떻게 계산했는지. */
  how: string;
  /** 의외인 정도. 큰 것부터 보여 준다. */
  score: number;
  chart?: InsightChart;
  /** 근거가 된 거래 가운데 몇 건(큰 것 또는 최근 것부터)과 전체 건수. */
  evidence: InsightEvidence[];
  evidenceCount: number;
  /** 이 사실을 들고 채팅에서 이어 물을 말. */
  ask: string;
};
/** 내역이 모자라 아직 볼 수 없는 것. */
export type InsightLocked = { id: string; label: string; need: string; /** 내역이 며칠쯤 쌓이면 볼 수 있는지. 빨리 볼 수 있는 것부터 늘어놓는 데 쓴다. */ after: number };
export type InsightReport = {
  /** 계산에 쓴 내역의 범위. 거래가 없으면 from·to는 빈 글이다. */
  from: string; to: string; days: number; txnCount: number;
  insights: Insight[];
  locked: InsightLocked[];
  /** 발견을 누가 썼는지. ai면 문장은 AI가 쓰고 숫자는 SQL로 채운 것(core/findings.ts), rules면 이 파일의 규칙이 계산한 것. 없으면 rules다. */
  source?: "ai" | "rules";
  /** AI가 찾는 중인지와 마지막으로 찾은 때. AI 발견을 쓰지 않는 곳(정적 데모)에는 없다. */
  ai?: { state: "running" | "ready" | "failed" | "idle"; at: string | null; engine: string | null; error: string | null };
};

const DAY = 86_400_000;
const WINDOW = 30;
const EVIDENCE = 12;
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];
/** 날짜가 아니라 계약으로 정해지는 지출. 요일·월급날 습관을 볼 때는 뺀다. */
const FIXED = /^(housing|finance|subscription)(\.|$)/;
const SALARY = /급여|월급|상여/;

const dayNo = (occurredAt: string) => Date.UTC(Number(occurredAt.slice(0, 4)), Number(occurredAt.slice(5, 7)) - 1, Number(occurredAt.slice(8, 10))) / DAY;
const dateOf = (no: number) => new Date(no * DAY).toISOString().slice(0, 10);
const shortDate = (no: number) => { const d = dateOf(no); return `${Number(d.slice(5, 7))}.${Number(d.slice(8))}`; };
/** 월요일이 0. */
const weekdayOf = (no: number) => (new Date(no * DAY).getUTCDay() + 6) % 7;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);

/** 읽기 좋은 금액. 100만원부터는 만원 단위로 줄인다. */
export function krw(value: number): string {
  const n = Math.round(value), abs = Math.abs(n), sign = n < 0 ? "-" : "";
  if (abs >= 100_000_000) {
    const man = Math.round(abs / 10_000);
    const rest = man % 10_000;
    return `${sign}${Math.floor(man / 10_000).toLocaleString("ko-KR")}억${rest ? ` ${rest.toLocaleString("ko-KR")}만` : ""}원`;
  }
  if (abs >= 1_000_000) return `${sign}${Math.round(abs / 10_000).toLocaleString("ko-KR")}만원`;
  return `${sign}${abs.toLocaleString("ko-KR")}원`;
}
const span = (months: number) => (months >= 24 ? `${Math.floor(months / 12)}년${months % 12 ? ` ${months % 12}개월` : ""}` : `${months}개월`);
/** 받침에 따라 조사를 고른다 ("식비가", "쇼핑이"). 한글로 끝나지 않으면 받침이 없는 것으로 본다. */
const josa = (word: string, withFinal: string, without: string) => {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return `${word}${code >= 0 && code <= 11171 && code % 28 ? withFinal : without}`;
};
const times = (ratio: number) => `${(Math.round(ratio * 10) / 10).toFixed(1)}배`;

type Row = InsightTxn & { day: number; spend: number };
const evidenceOf = (rows: Row[], order: "big" | "recent"): Pick<Insight, "evidence" | "evidenceCount"> => ({
  evidence: [...rows].sort((a, b) => (order === "big" ? b.spend - a.spend : 0) || b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id))
    .slice(0, EVIDENCE).map((t) => ({ id: t.id, occurred_at: t.occurred_at, description: t.description, amount: t.amount, category: t.category })),
  evidenceCount: rows.length,
});

/** 규칙 하나의 결과: 찾았으면 사실, 내역이 모자라면 무엇이 더 필요한지, 볼 것이 없으면 null. */
type Found = Insight | { need: string; after: number } | null;
type Ctx = {
  input: InsightInput;
  /** 소비: 나간 돈 가운데 지출이거나 아직 분류되지 않은 것 (v_spending과 같다). */
  spends: Row[];
  /** 고정 지출과 분류 대기를 뺀 소비. 습관을 볼 때 쓴다. */
  daily: Row[];
  incomes: Row[];
  from: number; to: number; days: number;
  /** 가장 최근 것부터 30일씩 자른 구간. [0]이 최근 30일이다. 30일을 못 채운 앞부분은 버린다. */
  windows: { start: number; end: number; spend: number; income: number }[];
};

const RULES: { id: string; label: string; find: (c: Ctx) => Found }[] = [
  {
    id: "weekday", label: "요일별 소비 습관",
    find(c) {
      const weeks = Math.min(26, Math.floor(c.days / 7));
      if (weeks < 6) return { need: "6주 이상의 내역", after: 42 };
      const since = c.to - weeks * 7 + 1;
      const rows = c.daily.filter((t) => t.day >= since);
      if (rows.length < 30) return null;
      const perDay = WEEKDAYS.map((_, w) => sum(rows.filter((t) => weekdayOf(t.day) === w).map((t) => t.spend)) / weeks);
      const top = perDay.indexOf(Math.max(...perDay));
      const others = mean(perDay.filter((_, w) => w !== top));
      if (others <= 0 || perDay[top] / others < 1.4) return null;
      const ratio = perDay[top] / others;
      return {
        id: "weekday", subject: WEEKDAYS[top], score: Math.min(95, 62 + (ratio - 1.4) * 30),
        title: `${WEEKDAYS[top]}요일에 다른 요일의 ${times(ratio)}를 써요`,
        detail: `${WEEKDAYS[top]}요일 하루 평균 ${krw(perDay[top])} · 다른 요일 ${krw(others)}`,
        how: `최근 ${weeks}주 동안 요일마다 하루 평균 소비를 냈어요. 월세·통신비·보험·구독 같은 고정 지출과 이체, 분류되지 않은 거래는 뺐습니다.`,
        chart: { labels: WEEKDAYS, values: perDay.map(Math.round), hot: [top], format: "won" },
        ...evidenceOf(rows.filter((t) => weekdayOf(t.day) === top), "big"),
        ask: `내 ${WEEKDAYS[top]}요일 소비가 다른 요일의 ${times(ratio)}라는데, ${WEEKDAYS[top]}요일에 주로 어디에 쓰는지 분석해 줘.`,
      };
    },
  },
  {
    id: "payday", label: "월급날 뒤의 소비",
    find(c) {
      const paydays = [...new Set(c.incomes.filter((t) => t.account_kind === "bank" && (t.category_id === "income.salary" || (t.category_kind === "pending" && SALARY.test(t.description)))).map((t) => t.day))].sort((a, b) => a - b);
      // 월급날부터 다음 월급날 전날까지가 한 주기다. 마지막 월급은 그 뒤로 25일 넘게 내역이 있을 때만 센다.
      const cycles = paydays.map((start, i) => ({ start, end: paydays[i + 1] ?? (c.to - start >= 25 ? start + WINDOW : -1) })).filter((k) => k.end > k.start + 20).slice(-6);
      if (cycles.length < 2) return { need: "월급이 두 번 이상 들어온 내역", after: 45 };
      const shares: number[] = [], early: Row[] = [];
      for (const k of cycles) {
        const rows = c.daily.filter((t) => t.day >= k.start && t.day < k.end);
        const first = rows.filter((t) => t.day <= k.start + 2);
        const total = sum(rows.map((t) => t.spend));
        if (total > 0) shares.push(sum(first.map((t) => t.spend)) / total);
        early.push(...first);
      }
      const share = mean(shares);
      if (shares.length < 2 || share < 0.18) return null;
      // 월급날로부터 며칠째인지에 따라 하루 평균을 그린다.
      const byOffset = Array.from({ length: 10 }, (_, d) => mean(cycles.map((k) => sum(c.daily.filter((t) => t.day === k.start + d).map((t) => t.spend)))));
      return {
        id: "payday", score: Math.min(95, 60 + (share - 0.18) * 150),
        title: `월급 받고 3일 동안 한 달 소비의 ${Math.round(share * 100)}%를 써요`,
        detail: `고르게 쓴다면 10%쯤이에요 · 월급 ${cycles.length}번 기준`,
        how: `월급이 들어온 날부터 다음 월급 전날까지를 한 달로 보고, 처음 3일의 소비가 차지하는 몫을 냈어요. 월세·통신비·보험·구독 같은 고정 지출과 이체는 뺐습니다.`,
        chart: { labels: byOffset.map((_, d) => (d === 0 ? "월급날" : `${d}`)), values: byOffset.map(Math.round), hot: [0, 1, 2], format: "won" },
        ...evidenceOf(early, "big"),
        ask: `월급 받고 3일 동안 한 달 소비의 ${Math.round(share * 100)}%를 쓴다는데, 그때 무엇을 사는지 분석하고 고르게 쓰는 방법을 알려 줘.`,
      };
    },
  },
  {
    id: "recurring", label: "매달 나가는 결제",
    find(c) {
      if (c.days < 75) return { need: "석 달 이상의 내역", after: 75 };
      const byName = new Map<string, Row[]>();
      for (const t of c.spends) {
        if (t.category_id === "housing.rent" || t.category_id === "finance.interest") continue; // 스스로 알고 있는 큰 고정비
        const key = t.description.replace(/\s+/g, " ").trim().toLowerCase();
        byName.set(key, [...(byName.get(key) ?? []), t]);
      }
      const items: { last: Row; monthly: number }[] = [];
      for (const rows of byName.values()) {
        const months = new Set(rows.map((t) => t.occurred_at.slice(0, 7)));
        if (months.size < 3 || rows.length > months.size * 1.5) continue;
        const amounts = rows.map((t) => t.spend).sort((a, b) => a - b);
        const median = amounts[Math.floor(amounts.length / 2)];
        if (amounts[0] < median * 0.85 || amounts.at(-1)! > median * 1.15) continue;
        const last = rows.reduce((a, b) => (b.occurred_at > a.occurred_at ? b : a));
        if (c.to - last.day > 45) continue; // 이미 끊은 결제
        items.push({ last, monthly: median });
      }
      if (items.length < 2) return null;
      items.sort((a, b) => b.monthly - a.monthly || a.last.id.localeCompare(b.last.id));
      const monthly = sum(items.map((k) => k.monthly));
      return {
        id: "recurring", score: Math.min(90, 58 + items.length * 3),
        title: `매달 같은 금액이 나가는 결제가 ${items.length}건 있어요`,
        detail: `합쳐서 한 달 ${krw(monthly)} · 1년이면 ${krw(monthly * 12)}`,
        how: `석 달 넘게 같은 이름으로 거의 같은 금액(±15%)이 한 달에 한 번꼴로 나간 결제를 모았어요. 월세와 대출이자는 뺐고, 최근 45일 안에 나간 것만 셉니다.`,
        chart: { labels: items.slice(0, 8).map((k) => k.last.description.slice(0, 4)), values: items.slice(0, 8).map((k) => k.monthly), hot: [0], format: "won" },
        ...evidenceOf(items.map((k) => k.last), "big"),
        ask: `매달 자동으로 나가는 결제가 ${items.length}건(한 달 ${krw(monthly)})이라는데, 겹치거나 줄일 수 있는 것이 있는지 봐 줘.`,
      };
    },
  },
  {
    id: "rising", label: "늘고 있는 지출",
    find(c) {
      if (c.windows.length < 3) return { need: "석 달 이상의 내역", after: 90 };
      const used = c.windows.slice(0, 4);
      const groups = new Map<string, number[]>();
      for (const t of c.spends) {
        if (t.category_kind === "pending") continue;
        const at = used.findIndex((w) => t.day >= w.start && t.day <= w.end);
        if (at < 0) continue;
        const sums = groups.get(t.category_group) ?? used.map(() => 0);
        sums[at] += t.spend;
        groups.set(t.category_group, sums);
      }
      let best: { group: string; sums: number[]; base: number; more: number } | null = null;
      for (const [group, sums] of groups) {
        const base = mean(sums.slice(1)), more = sums[0] - base;
        if (base < 30_000 || more < 30_000 || more / base < 0.25) continue;
        if (!best || more > best.more || (more === best.more && group < best.group)) best = { group, sums, base, more };
      }
      if (!best) return null;
      const pct = Math.round((best.more / best.base) * 100);
      const recent = used[0];
      return {
        id: "rising", subject: best.group, score: Math.min(92, 60 + pct / 4),
        title: `최근 30일 ${josa(best.group, "이", "가")} 평소보다 ${pct}% 늘었어요`,
        detail: `${krw(best.sums[0])} · 그 전 ${used.length - 1}달 평균 ${krw(best.base)}`,
        how: `가장 최근 거래일부터 30일씩 잘라, 최근 30일의 분류별 소비를 그 전 ${used.length - 1}개 구간의 평균과 견줬어요. 가장 많이 늘어난 분류입니다.`,
        chart: { labels: [...used].reverse().map((w) => `${shortDate(w.start)}~`), values: [...best.sums].reverse().map(Math.round), hot: [used.length - 1], format: "won" },
        ...evidenceOf(c.spends.filter((t) => t.category_group === best!.group && t.category_kind !== "pending" && t.day >= recent.start && t.day <= recent.end), "big"),
        ask: `최근 30일 ${josa(best.group, "이", "가")} 평소보다 ${pct}% 늘었다는데, 무엇이 늘었는지 분석해 줘.`,
      };
    },
  },
  {
    id: "saving", label: "버는 돈에서 남기는 몫",
    find(c) {
      const used = c.windows.slice(0, 3).filter((w) => w.income > 0);
      if (used.length < 2) return { need: "소득이 들어온 두 달 이상의 내역", after: 60 };
      const income = mean(used.map((w) => w.income)), spend = mean(used.map((w) => w.spend));
      const rates = used.map((w) => (w.income - w.spend) / w.income);
      const chart: InsightChart = { labels: [...used].reverse().map((w) => `${shortDate(w.start)}~`), values: [...rates].reverse().map((r) => Math.max(0, Math.round(r * 100))), hot: [used.length - 1], format: "percent" };
      const how = `가장 최근 거래일부터 30일씩 잘라, 구간마다 (소득 − 소비) ÷ 소득을 냈어요. 저축·투자 계좌로 옮긴 돈은 소비가 아니라 남긴 돈으로 봅니다.`;
      const base = { id: "saving", how, chart, evidence: [], evidenceCount: 0 };
      if (income <= spend) {
        return { ...base, subject: "모자람", score: 90, title: `버는 것보다 한 달에 ${krw(spend - income)} 더 쓰고 있어요`, detail: `최근 ${used.length}달 평균 소득 ${krw(income)} · 소비 ${krw(spend)}`,
          ask: `버는 것보다 한 달에 ${krw(spend - income)} 더 쓰고 있다는데, 어디서 줄일 수 있는지 봐 줘.` };
      }
      const rate = Math.round(((income - spend) / income) * 100);
      const before = Math.round(mean(rates.slice(1)) * 100), nowRate = Math.round(rates[0] * 100);
      if (before - nowRate >= 8) {
        return { ...base, subject: "줄어듦", score: 80, title: `남기는 몫이 줄고 있어요: ${before}%에서 ${nowRate}%로`, detail: `최근 30일 소득 ${krw(used[0].income)} · 소비 ${krw(used[0].spend)}`,
          ask: `버는 돈에서 남기는 몫이 ${before}%에서 ${nowRate}%로 줄었다는데, 이유를 분석해 줘.` };
      }
      return { ...base, score: 55, title: `버는 돈의 ${rate}%를 남기고 있어요`, detail: `최근 ${used.length}달 평균 소득 ${krw(income)} · 소비 ${krw(spend)}`,
        ask: `버는 돈의 ${rate}%를 남기고 있다는데, 내 상황에서 적당한 수준인지와 더 남길 방법을 알려 줘.` };
    },
  },
  {
    id: "runway", label: "소득 없이 버틸 수 있는 기간",
    find(c) {
      if (!c.windows.length) return { need: "한 달 이상의 내역", after: 30 };
      const used = c.windows.slice(0, 3);
      const spend = mean(used.map((w) => w.spend));
      if (c.input.cash <= 0 || spend <= 0) return null;
      const months = Math.floor(c.input.cash / spend);
      return {
        id: "runway", ...(months < 6 ? { subject: "여섯 달 미만" } : {}), score: months < 6 ? 85 : 60,
        title: months < 1 ? "지금 현금으로는 한 달을 버티기 어려워요" : `소득이 끊겨도 지금 현금으로 ${span(months)}을 버텨요`,
        detail: `현금 ${krw(c.input.cash)} ÷ 한 달 소비 ${krw(spend)}`,
        how: `통장과 저축 계좌의 잔액을 최근 ${used.length}달의 한 달 평균 소비로 나눴어요. 투자 자산과 부동산은 넣지 않았고, 소비가 지금과 같다고 봤습니다.`,
        evidence: [], evidenceCount: 0,
        ask: `지금 현금으로 ${span(Math.max(1, months))}쯤 버틸 수 있다는데, 퇴사하거나 쉬면 어떻게 되는지 시뮬레이션해 줘.`,
      };
    },
  },
  {
    id: "projection", label: "3년 뒤 예상 순자산",
    find(c) {
      const used = c.windows.slice(0, 3).filter((w) => w.income > 0);
      if (used.length < 2) return { need: "소득이 들어온 두 달 이상의 내역", after: 60 };
      const left = mean(used.map((w) => w.income - w.spend));
      if (left <= 0) return null;
      const nowWorth = c.input.cash + c.input.investments + c.input.property - c.input.liabilities;
      const later = nowWorth + left * 36;
      return {
        id: "projection", score: 57,
        title: `지금 속도면 3년 뒤 순자산은 약 ${krw(later)}이에요`,
        detail: `지금 ${krw(nowWorth)} · 한 달에 ${krw(left)}씩 남기는 속도 그대로`,
        how: `최근 ${used.length}달의 한 달 평균 (소득 − 소비)가 36달 동안 이어진다고 보고 지금 순자산에 더했어요. 투자 수익, 이자, 물가, 소득 변화는 넣지 않은 단순 계산입니다.`,
        evidence: [], evidenceCount: 0,
        ask: `지금 속도면 3년 뒤 순자산이 약 ${krw(later)}이라는데, 투자 수익과 소득 변화를 넣어서 다시 시뮬레이션해 줘.`,
      };
    },
  },
  {
    id: "habit", label: "자주 쓰는 작은 돈",
    find(c) {
      if (!c.windows.length) return { need: "한 달 이상의 내역", after: 30 };
      const used = c.windows.slice(0, 3);
      const since = used.at(-1)!.start;
      const byCategory = new Map<string, Row[]>();
      for (const t of c.daily) if (t.day >= since) byCategory.set(t.category, [...(byCategory.get(t.category) ?? []), t]);
      let best: { name: string; rows: Row[]; count: number } | null = null;
      for (const [name, rows] of byCategory) {
        const count = rows.length / used.length;
        if (count < 8 || mean(rows.map((t) => t.spend)) > 30_000) continue;
        if (!best || count > best.count || (count === best.count && name < best.name)) best = { name, rows, count };
      }
      if (!best) return null;
      const monthly = sum(best.rows.map((t) => t.spend)) / used.length;
      return {
        id: "habit", subject: best.name, score: Math.min(88, 50 + best.count),
        title: `${best.name}에 한 달 평균 ${Math.round(best.count)}번 써요`,
        detail: `한 번에 평균 ${krw(mean(best.rows.map((t) => t.spend)))} · 한 달 ${krw(monthly)} · 1년이면 ${krw(monthly * 12)}`,
        how: `최근 ${used.length}달 동안 분류마다 결제 횟수를 세어, 한 번에 3만원 이하로 가장 자주 쓰는 분류를 골랐어요. 고정 지출과 이체는 뺐습니다.`,
        ...evidenceOf(best.rows, "recent"),
        ask: `${best.name}에 한 달 평균 ${Math.round(best.count)}번, 한 달 ${krw(monthly)}씩 쓴다는데, 언제 어디서 쓰는지 분석해 줘.`,
      };
    },
  },
];

/**
 * 거래 내역에서 발견을 찾는다. 의외인 것부터 늘어놓고, 내역이 모자라 볼 수 없는 것은 무엇이 더 필요한지와 함께 따로 돌려준다.
 * 다른 발견이 거의 없을 때만 "어디에 가장 많이 쓰는지"를 더한다.
 */
export function findInsights(input: InsightInput): InsightReport {
  const rows: Row[] = input.txns.filter((t) => /^\d{4}-\d{2}-\d{2}/.test(t.occurred_at)).map((t) => ({
    ...t, day: dayNo(t.occurred_at), spend: t.amount < 0 && (t.category_kind === "expense" || t.category_kind === "pending") ? -t.amount : 0,
  }));
  if (!rows.length) return { from: "", to: "", days: 0, txnCount: 0, insights: [], locked: [] };
  const from = Math.min(...rows.map((t) => t.day)), to = Math.max(...rows.map((t) => t.day)), days = to - from + 1;
  const spends = rows.filter((t) => t.spend > 0);
  const incomes = rows.filter((t) => t.amount > 0 && (t.category_kind === "income" || (t.category_kind === "pending" && SALARY.test(t.description))));
  const windows = Array.from({ length: Math.floor(days / WINDOW) }, (_, i) => {
    const end = to - i * WINDOW, start = end - WINDOW + 1;
    const within = (t: Row) => t.day >= start && t.day <= end;
    return { start, end, spend: sum(spends.filter(within).map((t) => t.spend)), income: sum(incomes.filter(within).map((t) => t.amount)) };
  });
  const ctx: Ctx = { input, spends, daily: spends.filter((t) => t.category_kind === "expense" && !FIXED.test(t.category_id)), incomes, from, to, days, windows };

  const insights: Insight[] = [], locked: InsightLocked[] = [];
  for (const rule of RULES) {
    const found = rule.find(ctx);
    if (!found) continue;
    if ("need" in found) locked.push({ id: rule.id, label: rule.label, ...found });
    else insights.push({ ...found, score: Math.round(found.score) });
  }
  if (insights.length < 3) {
    const top = topShare(ctx);
    if (top) insights.push(top);
  }
  insights.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  locked.sort((a, b) => a.after - b.after); // 같은 날수면 규칙 순서 그대로
  return { from: dateOf(from), to: dateOf(to), days, txnCount: rows.length, insights, locked };
}

/** 쓴 돈이 가장 많이 몰린 분류. 내역이 적어도 말할 수 있다. */
function topShare(c: Ctx): Insight | null {
  const known = c.spends.filter((t) => t.category_kind === "expense");
  const total = sum(c.spends.map((t) => t.spend));
  if (known.length < 10 || sum(known.map((t) => t.spend)) < total * 0.5) return null;
  const groups = new Map<string, number>();
  for (const t of known) groups.set(t.category_group, (groups.get(t.category_group) ?? 0) + t.spend);
  const ranked = [...groups].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const [group, amount] = ranked[0];
  const share = Math.round((amount / total) * 100);
  if (share < 25) return null;
  return {
    id: "top", score: 40,
    title: `쓴 돈의 ${share}%가 ${group}에 나갔어요`,
    detail: `${c.days}일 동안 ${krw(amount)} · 전체 소비 ${krw(total)}`,
    how: `${dateOf(c.from)}부터 ${dateOf(c.to)}까지의 소비를 분류별로 더했어요. 이체와 카드대금은 뺐습니다.`,
    chart: { labels: ranked.slice(0, 6).map(([name]) => name.slice(0, 4)), values: ranked.slice(0, 6).map(([, v]) => v), hot: [0], format: "won" },
    ...evidenceOf(known.filter((t) => t.category_group === group), "big"),
    ask: `쓴 돈의 ${share}%가 ${group}에 나갔다는데, 자세히 분석해 줘.`,
  };
}

/** 무엇에 관한 발견인지. 숫자만 달라졌으면 같은 것으로 본다 (새 발견 알림에 쓴다). */
export const insightTopic = (i: Pick<Insight, "id" | "subject">) => `${i.id.startsWith("ai-") ? "ai" : i.id}:${i.subject ?? ""}`;
/** 발견 하나를 알아보는 이름. 숫자가 달라지면 새 발견으로 본다. */
export const insightKey = (i: Pick<Insight, "id" | "title">) => `${i.id}:${i.title}`;
