// 데모·테스트용 모의 폰. 실제 폰 없이 수집 → 분석 → 승인 → 실행 흐름 전체를 돌려 볼 수 있다.
// 화면은 글자 요소의 목록일 뿐이며 실제 토스 앱의 화면 구성을 재현한 것이 아니다. 데이터는 전부 가짜다.
import { TOSS_PACKAGE, type Device, type DeviceStatus, type Screen, type UiNode } from "./types.ts";

type Txn = { at: string; amount: number; desc: string; balance: number };
type Account = { key: string; name: string; tail: string; kind: "bank" | "savings"; balance: number; txns: Txn[] };
type Stock = { symbol: string; name: string; price: number; qty: number; avg: number };
type El = { text: string; tap?: () => void; input?: "to" | "amount" | "qty"; button?: boolean };

const W = 1080, H = 2340, ROW = 130, TOP = 180, PAGE = 14;
const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`;

// 결정적 난수: 실행할 때마다 같은 데모 데이터가 나온다.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

const SPEND: [string, number, number, number][] = [
  // 적요, 최소, 최대, 하루 발생 확률
  ["스타벅스 강남R점", 4500, 9800, 0.3], ["메가커피 역삼점", 2000, 5500, 0.25], ["배달의민족", 14000, 32000, 0.28],
  ["쿠팡이츠", 12000, 28000, 0.12], ["GS25 역삼타워점", 1800, 9500, 0.35], ["CU 강남대로점", 1500, 8000, 0.2],
  ["쿠팡", 9900, 89000, 0.22], ["이마트 역삼점", 23000, 98000, 0.08], ["카카오T택시", 5800, 24000, 0.1],
  ["티머니 교통카드충전", 30000, 50000, 0.04], ["올리브영 강남점", 12000, 54000, 0.05], ["무신사", 29000, 139000, 0.03],
  ["김밥천국 역삼점", 5500, 12000, 0.2], ["교촌치킨 역삼점", 21000, 28000, 0.05], ["CGV 강남", 14000, 30000, 0.03],
  ["역삼연세내과의원", 5200, 18000, 0.02], ["온누리약국", 3000, 12000, 0.02], ["다이소 강남본점", 3000, 21000, 0.04],
];
const MONTHLY: [number, string, number][] = [
  // 일, 적요, 금액(출금 음수)
  [25, "급여 (주)오픈컴퍼니", 4_150_000], [26, "월세 김집주", -850_000], [27, "토스뱅크 모으기", -700_000],
  [5, "SKT 통신요금", -69_000], [10, "넷플릭스", -17_000], [12, "유튜브프리미엄", -14_900], [15, "Claude 구독", -29_000],
  [14, "현대카드 결제대금", -412_000], [20, "삼성화재 보험료", -87_300], [28, "토스증권 입금", -500_000], [18, "한국전력 전기요금", -38_200],
];

function buildState() {
  const rand = rng(20261206);
  const days = 110;
  const end = new Date(Date.UTC(2026, 11, 5));
  const raw: { at: string; amount: number; desc: string }[] = [];
  const saving: { at: string; amount: number; desc: string }[] = [];
  for (let d = days; d >= 0; d--) {
    const day = new Date(end.getTime() - d * 86400_000);
    const ymd = day.toISOString().slice(0, 10);
    const at = (h: number, m: number) => `${ymd} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    for (const [dom, desc, amount] of MONTHLY) {
      if (day.getUTCDate() !== dom) continue;
      raw.push({ at: at(9, 3 + raw.length % 50), amount, desc });
      if (desc === "토스뱅크 모으기") saving.push({ at: at(9, 5), amount: -amount, desc: "모으기 입금" });
    }
    for (const [desc, min, max, p] of SPEND) {
      if (rand() < p) {
        const amount = Math.round((min + rand() * (max - min)) / 100) * 100;
        raw.push({ at: at(8 + Math.floor(rand() * 14), Math.floor(rand() * 60)), amount: -amount, desc });
      }
    }
    if (rand() < 0.04) raw.push({ at: at(19, 20), amount: -(Math.ceil(rand() * 5) * 10000), desc: "박지민" });
    if (rand() < 0.02) raw.push({ at: at(13, 10), amount: Math.ceil(rand() * 8) * 5000, desc: "이서준" });
  }
  raw.sort((a, b) => a.at.localeCompare(b.at));
  const withBalance = (items: typeof raw, opening: number): Txn[] => {
    let bal = opening;
    return items.map((t) => ({ ...t, balance: (bal += t.amount) }));
  };
  const main = withBalance(raw, 3_200_000);
  const save = withBalance(saving, 8_400_000);
  const accounts: Account[] = [
    { key: "main", name: "토스뱅크 통장", tail: "4821", kind: "bank", balance: main.at(-1)!.balance, txns: main.reverse() },
    { key: "save", name: "토스뱅크 모으기", tail: "9930", kind: "savings", balance: save.at(-1)!.balance, txns: save.reverse() },
  ];
  const stocks: Stock[] = [
    { symbol: "360750", name: "TIGER 미국S&P500", price: 21_450, qty: 310, avg: 18_920 },
    { symbol: "005930", name: "삼성전자", price: 78_300, qty: 42, avg: 71_500 },
    { symbol: "133690", name: "TIGER 미국나스닥100", price: 132_800, qty: 15, avg: 118_400 },
  ];
  return { accounts, stocks, deposit: 1_240_000 };
}

export class MockDevice implements Device {
  readonly kind = "mock" as const;
  private s = buildState();
  private screen = "home";
  private scroll = 0;
  private open = false;
  private focus: El["input"] | null = null;
  private form = { to: "", amount: "", qty: "" };
  private account: Account = this.s.accounts[0];
  private stock: Stock = this.s.stocks[0];
  private authAction: (() => string) | null = null;
  private doneMessage = "";

  async status(): Promise<DeviceStatus> {
    return { kind: "mock", connected: true, model: "데모 폰 (가짜 데이터)", serial: "mock", tossInstalled: true };
  }

  async openToss() {
    this.open = true;
    this.go("home");
  }

  private go(screen: string) {
    this.screen = screen;
    this.scroll = 0;
    this.focus = null;
  }

  /** 사용자가 폰에서 직접 인증한 것을 흉내 낸다 (데모 UI의 '인증 완료' 버튼). */
  completeAuth(): boolean {
    if (this.screen !== "auth" || !this.authAction) return false;
    this.doneMessage = this.authAction();
    this.authAction = null;
    this.go("done");
    return true;
  }

  get waitingForAuth() {
    return this.screen === "auth";
  }

  private elements(): El[] {
    const { accounts, stocks, deposit } = this.s;
    const stockValue = stocks.reduce((a, s) => a + s.price * s.qty, 0);
    switch (this.screen) {
      case "home":
        return [
          { text: "토스 (데모)" },
          ...accounts.map((a) => ({ text: `${a.name} ${a.tail} · ${won(a.balance)}`, tap: () => { this.account = a; this.go("account"); } })),
          { text: `토스증권 · 총 자산 ${won(stockValue + deposit)}`, tap: () => this.go("securities") },
          { text: "송금 내역 보기", tap: () => { this.account = accounts[0]; this.go("account"); }, button: true },
        ];
      case "account":
        return [
          { text: `${this.account.name} ${this.account.tail}` },
          { text: `잔액 ${won(this.account.balance)}` },
          ...(this.account.kind === "bank" ? [{ text: "보내기", tap: () => { this.form = { to: "", amount: "", qty: "" }; this.go("transfer"); }, button: true }] : []),
          { text: `거래내역 ${this.account.txns.length}건 (최신순, 위로 밀어 더 보기)` },
          ...this.account.txns.map((t) => ({ text: `${t.at} | ${t.desc} | ${t.amount > 0 ? "+" : "-"}${won(Math.abs(t.amount))} | 잔액 ${won(t.balance)}` })),
        ];
      case "securities":
        return [
          { text: "토스증권 계좌 (데모)" },
          { text: `총 평가금액 ${won(stockValue)}` },
          { text: `주문가능 예수금 ${won(deposit)}` },
          ...stocks.map((s) => ({
            text: `${s.name} (${s.symbol}) · ${s.qty}주 · 평가 ${won(s.price * s.qty)} · 평단 ${won(s.avg)} · 현재가 ${won(s.price)}`,
            tap: () => { this.stock = s; this.form = { to: "", amount: "", qty: "" }; this.go("stock"); },
          })),
        ];
      case "stock":
        return [
          { text: `${this.stock.name} (${this.stock.symbol})` },
          { text: `현재가 ${won(this.stock.price)}` },
          { text: `보유 ${this.stock.qty}주 · 주문가능 예수금 ${won(deposit)}` },
          { text: this.form.qty ? `수량: ${this.form.qty}주` : "수량 입력", input: "qty" },
          { text: "구매하기", button: true, tap: () => {
            const qty = Number(this.form.qty);
            if (!qty || qty < 1) return;
            const cost = qty * this.stock.price;
            if (cost > this.s.deposit) { this.doneMessage = `예수금이 부족합니다 (필요 ${won(cost)}).`; this.go("done"); return; }
            this.go("buyConfirm");
          } },
        ];
      case "buyConfirm": {
        const qty = Number(this.form.qty);
        return [
          { text: `${this.stock.name} ${qty}주를 ${won(qty * this.stock.price)}에 구매할까요?` },
          { text: "구매 주문", button: true, tap: () => {
            const stock = this.stock;
            this.authAction = () => {
              const cost = qty * stock.price;
              stock.avg = Math.round((stock.avg * stock.qty + cost) / (stock.qty + qty));
              stock.qty += qty;
              this.s.deposit -= cost;
              return `${stock.name} ${qty}주 구매 완료 (${won(cost)})`;
            };
            this.go("auth");
          } },
          { text: "취소", button: true, tap: () => this.go("stock") },
        ];
      }
      case "transfer":
        return [
          { text: `${this.account.name}에서 보내기 · 잔액 ${won(this.account.balance)}` },
          { text: this.form.to ? `받는 분: ${this.form.to}` : "받는 분 계좌번호 또는 이름 입력", input: "to" },
          { text: this.form.amount ? `보낼 금액: ${won(Number(this.form.amount))}` : "보낼 금액 입력", input: "amount" },
          { text: "최근 보낸 분: 토스뱅크 모으기 9930", tap: () => { this.form.to = "토스뱅크 모으기 9930"; } },
          { text: "최근 보낸 분: 박지민", tap: () => { this.form.to = "박지민"; } },
          { text: "다음", button: true, tap: () => { if (this.form.to && Number(this.form.amount) > 0) this.go("transferConfirm"); } },
        ];
      case "transferConfirm": {
        const amount = Number(this.form.amount);
        return [
          { text: `${this.form.to}님에게 ${won(amount)}을 보낼까요?` },
          { text: `출금 계좌: ${this.account.name} ${this.account.tail}` },
          { text: "보내기", button: true, tap: () => {
            const from = this.account, to = this.form.to;
            this.authAction = () => {
              if (amount > from.balance) return "잔액이 부족해 송금하지 못했습니다.";
              const at = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
              from.balance -= amount;
              from.txns.unshift({ at, amount: -amount, desc: to, balance: from.balance });
              const own = this.s.accounts.find((a) => a !== from && to.includes(a.name));
              if (own) { own.balance += amount; own.txns.unshift({ at, amount, desc: `${from.name}에서 입금`, balance: own.balance }); }
              return `${to}님에게 ${won(amount)} 송금 완료`;
            };
            this.go("auth");
          } },
          { text: "취소", button: true, tap: () => this.go("transfer") },
        ];
      }
      case "auth":
        return [{ text: "비밀번호를 입력해 주세요" }, { text: "(데모: 앱의 '폰에서 인증 완료' 버튼을 누르면 통과합니다)" }];
      case "done":
        return [{ text: this.doneMessage }, { text: "확인", button: true, tap: () => this.go("home") }];
      default:
        return [{ text: "알 수 없는 화면" }];
    }
  }

  private layout(): { node: UiNode; el: El }[] {
    const els = this.elements();
    const head = els.slice(0, 1);
    const body = els.slice(1).slice(this.scroll, this.scroll + PAGE);
    return [...head, ...body].map((el, i) => ({
      el,
      node: {
        id: i + 1, label: el.text, cls: el.input ? "EditText" : el.button ? "Button" : "TextView",
        clickable: !!el.tap || !!el.input, editable: !!el.input,
        bounds: [40, TOP + i * ROW, W - 40, TOP + i * ROW + ROW - 20] as UiNode["bounds"],
      },
    }));
  }

  async observe(): Promise<Screen> {
    if (!this.open) return { app: "com.sec.android.app.launcher", width: W, height: H, nodes: [{ id: 1, label: "홈 화면", cls: "TextView", clickable: false, editable: false, bounds: [0, 0, W, 200] }] };
    return { app: TOSS_PACKAGE, width: W, height: H, nodes: this.layout().map((l) => l.node) };
  }

  async screenshot() {
    return null;
  }

  async tap(x: number, y: number) {
    const hit = this.layout().find(({ node: n }) => x >= n.bounds[0] && x <= n.bounds[2] && y >= n.bounds[1] && y <= n.bounds[3]);
    if (!hit) return;
    if (hit.el.input) { this.focus = hit.el.input; return; }
    hit.el.tap?.();
  }

  async type(text: string) {
    const inputs = this.elements().filter((e) => e.input).map((e) => e.input!);
    const target = this.focus ?? (inputs.length === 1 ? inputs[0] : null);
    if (!target) throw new Error("입력칸을 먼저 탭해서 선택하세요.");
    this.form[target] = target === "to" ? text : text.replace(/\D/g, "");
  }

  async swipe(direction: "up" | "down" | "left" | "right") {
    const total = this.elements().length - 1;
    if (direction === "up") this.scroll = Math.min(Math.max(0, total - PAGE), this.scroll + PAGE - 2);
    if (direction === "down") this.scroll = Math.max(0, this.scroll - (PAGE - 2));
  }

  async back() {
    const parent: Record<string, string> = {
      account: "home", securities: "home", stock: "securities", buyConfirm: "stock", transfer: "account",
      transferConfirm: "transfer", auth: "home", done: "home",
    };
    if (this.screen === "home") this.open = false;
    else this.go(parent[this.screen] ?? "home");
  }
}
