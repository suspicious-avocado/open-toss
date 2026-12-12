// 미니앱의 계산식. 숫자, 이름, 사칙연산, 비교, 조건, 정해 둔 함수만 아는 작은 계산기다.
// 글자를 그대로 실행(eval)하지 않고 직접 읽어 계산하므로, 식으로는 계산 말고 아무것도 할 수 없다.
// 서버(저장할 때 검사), 화면(입력이 바뀔 때마다 계산), 정적 데모가 같은 코드를 쓴다. DB나 Node 전용 기능은 쓰지 않는다.
import { futureValue, loanPayment, requiredMonthly } from "./simulate.ts";

export class ExprError extends Error {}

/** 이름에 묶인 값. null은 "아직 모르는 값"이고, 식에 하나라도 섞이면 결과도 null이다. */
export type ExprEnv = Record<string, number | null | undefined>;
export type Compiled = {
  /** 식에 나온 이름들 (함수 이름은 빼고). */
  names: string[];
  /** 계산한다. 모르는 값이 섞였거나 0으로 나눈 것처럼 숫자가 되지 않으면 null. */
  evaluate: (env: ExprEnv) => number | null;
};

export const EXPR_LIMITS = { chars: 300, depth: 40 };

type Fn = { args: number | [number, number]; run: (a: number[]) => number };
/** 식에서 부를 수 있는 함수. 여기 없는 이름은 함수로 부를 수 없다. */
export const EXPR_FUNCTIONS: Record<string, Fn & { doc: string }> = {
  min: { args: [1, 8], run: (a) => Math.min(...a), doc: "min(a, b, …) 가장 작은 값" },
  max: { args: [1, 8], run: (a) => Math.max(...a), doc: "max(a, b, …) 가장 큰 값" },
  round: { args: [1, 2], run: ([x, unit = 1]) => Math.round(x / unit) * unit, doc: "round(x, 단위) 반올림. round(x, 10000)은 만원 단위" },
  floor: { args: 1, run: ([x]) => Math.floor(x), doc: "floor(x) 내림" },
  ceil: { args: 1, run: ([x]) => Math.ceil(x), doc: "ceil(x) 올림" },
  abs: { args: 1, run: ([x]) => Math.abs(x), doc: "abs(x) 절댓값" },
  clamp: { args: 3, run: ([x, lo, hi]) => Math.min(hi, Math.max(lo, x)), doc: "clamp(x, 최소, 최대) 범위 안으로" },
  if: { args: 3, run: ([c, a, b]) => (c ? a : b), doc: "if(조건, 참일 때, 거짓일 때)" },
  pmt: { args: 3, run: ([principal, rate, years]) => loanPayment(principal, rate, years), doc: "pmt(원금, 연이율(0.045), 기간(년)) 원리금균등 월 상환액" },
  fv: { args: 4, run: ([present, monthly, rate, months]) => futureValue(present, monthly, rate, months), doc: "fv(지금 가진 돈, 매달 넣는 돈, 연수익률(0.05), 개월) 미래 금액" },
  need: { args: 4, run: ([target, present, rate, months]) => requiredMonthly(target, present, rate, months), doc: "need(목표 금액, 지금 가진 돈, 연수익률(0.05), 개월) 매달 필요한 돈" },
};

type Node =
  | { k: "num"; v: number }
  | { k: "id"; name: string }
  | { k: "un"; op: "-" | "!"; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "cond"; c: Node; a: Node; b: Node }
  | { k: "call"; fn: string; args: Node[] };

const TOKEN = /\s*(\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|<=|>=|==|!=|&&|\|\||[-+*/%()<>,?:!])/y;
const BINARY: [string[], number][] = [[["||"], 1], [["&&"], 2], [["==", "!="], 3], [["<", "<=", ">", ">="], 4], [["+", "-"], 5], [["*", "/", "%"], 6]];
const precedence = (op: string) => BINARY.find(([ops]) => ops.includes(op))?.[1] ?? 0;

function tokenize(source: string): string[] {
  const out: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    if (/^\s*$/.test(source.slice(TOKEN.lastIndex))) break;
    const at = TOKEN.lastIndex, m = TOKEN.exec(source);
    if (!m) throw new ExprError(`계산식의 ${at + 1}번째 글자("${source.slice(at).trim().slice(0, 8)}")를 읽을 수 없습니다. 숫자, 이름, + - * / % ( ) 와 비교(< > == !=), 조건(a ? b : c)만 쓸 수 있습니다.`);
    out.push(m[1]);
  }
  return out;
}

/** 식을 읽어 계산할 준비를 한다. 읽을 수 없으면 무엇이 틀렸는지 적어 거절한다. */
export function compile(source: string): Compiled {
  const text = String(source ?? "").trim();
  if (!text) throw new ExprError("계산식이 비어 있습니다.");
  if (text.length > EXPR_LIMITS.chars) throw new ExprError(`계산식이 너무 깁니다 (${EXPR_LIMITS.chars}자까지).`);
  const tokens = tokenize(text);
  let at = 0, depth = 0;
  const peek = () => tokens[at];
  const take = (want?: string) => {
    const t = tokens[at];
    if (t === undefined || (want !== undefined && t !== want)) throw new ExprError(want ? `계산식에 "${want}"가 있어야 할 자리에 ${t === undefined ? "아무것도 없습니다" : `"${t}"가 있습니다`}.` : "계산식이 중간에 끝났습니다.");
    at++;
    return t;
  };
  const names = new Set<string>();

  const primary = (): Node => {
    if (++depth > EXPR_LIMITS.depth) throw new ExprError("계산식의 괄호가 너무 깊습니다.");
    try {
      const t = take();
      if (/^\d/.test(t)) return { k: "num", v: Number(t) };
      if (t === "(") { const inner = ternary(); take(")"); return inner; }
      if (t === "-" || t === "!") return { k: "un", op: t, a: primary() };
      if (!/^[A-Za-z_]/.test(t)) throw new ExprError(`계산식의 "${t}" 자리에는 숫자나 이름이 와야 합니다.`);
      if (peek() !== "(") { names.add(t); return { k: "id", name: t }; }
      // 물려받은 이름(constructor 등)은 함수가 아니다. 직접 적어 둔 것만 부른다.
      const fn = Object.hasOwn(EXPR_FUNCTIONS, t) ? EXPR_FUNCTIONS[t] : undefined;
      if (!fn) throw new ExprError(`"${t}"라는 함수는 없습니다. 쓸 수 있는 함수: ${Object.keys(EXPR_FUNCTIONS).join(", ")}`);
      take("(");
      const args: Node[] = [];
      if (peek() !== ")") do args.push(ternary()); while (peek() === "," && take(","));
      take(")");
      const [least, most] = typeof fn.args === "number" ? [fn.args, fn.args] : fn.args;
      if (args.length < least || args.length > most) throw new ExprError(`${t}()에는 값을 ${least === most ? `${least}개` : `${least}~${most}개`} 넣어야 합니다 (${args.length}개를 받았습니다).`);
      return { k: "call", fn: t, args };
    } finally { depth--; }
  };
  const binary = (min: number): Node => {
    let left = primary();
    for (let op = peek(); op !== undefined && precedence(op) >= min && precedence(op) > 0; op = peek()) {
      take();
      left = { k: "bin", op, a: left, b: binary(precedence(op) + 1) };
    }
    return left;
  };
  const ternary = (): Node => {
    const c = binary(1);
    if (peek() !== "?") return c;
    take("?");
    const a = ternary();
    take(":");
    return { k: "cond", c, a, b: ternary() };
  };

  const tree = ternary();
  if (at < tokens.length) throw new ExprError(`계산식의 "${tokens[at]}" 뒤를 읽을 수 없습니다. 연산자가 빠졌는지 확인해 주세요.`);

  const run = (n: Node, env: ExprEnv): number | null => {
    switch (n.k) {
      case "num": return n.v;
      case "id": { const v = Object.hasOwn(env, n.name) ? env[n.name] : null; return typeof v === "number" && Number.isFinite(v) ? v : null; }
      case "un": { const a = run(n.a, env); return a === null ? null : n.op === "-" ? -a : a ? 0 : 1; }
      case "cond": { const c = run(n.c, env); return c === null ? null : run(c ? n.a : n.b, env); }
      case "call": {
        // if는 고른 쪽만 계산한다. 고르지 않은 쪽에 모르는 값이 있어도 결과가 나온다.
        if (n.fn === "if") { const c = run(n.args[0], env); return c === null ? null : run(c ? n.args[1] : n.args[2], env); }
        const args = n.args.map((a) => run(a, env));
        return args.some((a) => a === null) ? null : EXPR_FUNCTIONS[n.fn].run(args as number[]);
      }
      case "bin": {
        const a = run(n.a, env);
        if (a === null) return null;
        if (n.op === "&&" && !a) return 0;
        if (n.op === "||" && a) return 1;
        const b = run(n.b, env);
        if (b === null) return null;
        switch (n.op) {
          case "+": return a + b; case "-": return a - b; case "*": return a * b; case "/": return a / b; case "%": return a % b;
          case "<": return +(a < b); case "<=": return +(a <= b); case ">": return +(a > b); case ">=": return +(a >= b);
          case "==": return +(a === b); case "!=": return +(a !== b);
          default: return +(b !== 0); // &&, ||: 앞에서 끝나지 않았으면 뒤의 값이 정한다
        }
      }
    }
  };
  return {
    names: [...names],
    evaluate(env) {
      const v = run(tree, env);
      return v === null || !Number.isFinite(v) ? null : v;
    },
  };
}
