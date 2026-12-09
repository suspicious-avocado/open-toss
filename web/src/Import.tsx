// 거래 파일 가져오기: 은행·카드사에서 내려받은 엑셀·CSV를 골라, 읽은 내용을 확인한 뒤 원장에 넣는다.
// 단계는 고르기 → 읽는 중 → 확인 → 결과. 단계가 바뀔 때 앞 단계가 옅어진 뒤 다음 단계가 떠오른다.
import { useEffect, useRef, useState } from "react";
import {
  api, num, previewImportFile, won,
  type ImportColumn, type ImportKind, type ImportMapping, type ImportPreview, type ImportResult,
} from "./api.ts";
import { Avatar, CountUp, Icon, Sheet, useLeaving } from "./ui.tsx";

type Step = "pick" | "reading" | "preview" | "done";
type Account = { id: string; institution: string; kind: string; name: string; number_tail: string | null };
type Form = { institution: string; accountName: string; kind: ImportKind; numberTail: string; balance: string };

const KINDS: [ImportKind, string][] = [["bank", "입출금"], ["savings", "저축"], ["card", "카드"], ["securities", "증권"], ["other", "기타"]];
// 사용자가 고칠 수 있는 열. 한 줄에 둘씩 놓는다.
const COLUMNS: [ImportColumn, string][] = [
  ["date", "날짜"], ["time", "시간"], ["out", "나간 돈"], ["in", "들어온 돈"], ["amount", "금액 (한 열일 때)"],
  ["cancelAmount", "취소 금액"], ["type", "입금·출금·취소 구분"], ["description", "내용"], ["counterparty", "상대"], ["balance", "잔액"],
];
const ACCEPT = ".csv,.tsv,.txt,.xls,.xlsx,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const EMPTY: Form = { institution: "", accountName: "", kind: "bank", numberTail: "", balance: "" };

const count = (n: number) => `${num(Math.round(n))}건`;
const day = (date: string) => date.replaceAll("-", ".");
/** 엑셀처럼 열을 A, B, … 로 부른다. */
const columnName = (index: number) => (index >= 26 ? String.fromCharCode(64 + Math.floor(index / 26)) : "") + String.fromCharCode(65 + (index % 26));
const digits = (text: string, length: number) => text.replace(/[^0-9]/g, "").slice(0, length);

/** 설정 화면의 들머리. 누르면 가져오기 시트가 올라온다. */
export function ImportCard() {
  const [open, setOpen] = useState(false);
  return (
    <div className="card">
      <button className="row" style={{ textAlign: "left", paddingBlock: 2 }} onClick={() => setOpen(true)}>
        <Avatar name="파일" icon={<Icon.file />} tone="teal" />
        <div className="main">
          <div className="title">거래 파일 가져오기</div>
          <div className="sub" style={{ whiteSpace: "normal" }}>다른 은행·카드사는 내려받은 엑셀·CSV로 넣어요</div>
        </div>
        <span className="chev"><Icon.chevron /></span>
      </button>
      {open && <ImportSheet onClose={() => setOpen(false)} />}
    </div>
  );
}

function ImportSheet({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>("pick");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [patch, setPatch] = useState<ImportMapping>({}); // 사용자가 고친 열만 담는다
  const [busy, setBusy] = useState<"" | "remap" | "save">("");
  const [fixOpen, setFixOpen] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const input = useRef<HTMLInputElement>(null);

  // 단계 바꾸기: 지금 단계를 옅게 지운 뒤(useLeaving) 다음 단계를 보여 준다.
  // 지우는 사이에 목적지가 또 바뀌면(파일을 금방 다 읽었을 때) 마지막 목적지로 간다.
  const shown = useRef<Step>(step);
  shown.current = step;
  const target = useRef<Step>(step);
  const moving = useRef(false);
  const { leaving, close } = useLeaving(() => { moving.current = false; setStep(target.current); });
  // 파일을 읽고 난 뒤처럼 한참 뒤에 불려도 지금 화면의 닫기를 쓰도록 늘 최신 것을 가리킨다.
  const leave = useRef(close);
  leave.current = close;
  const go = (to: Step) => {
    target.current = to;
    if (moving.current || to === shown.current) return;
    moving.current = true;
    leave.current();
  };

  // 전에 넣었던 계좌를 고르면 같은 계좌에 이어서 쌓인다 (이름이 달라지면 다른 계좌가 되므로).
  useEffect(() => {
    api<{ accounts: Account[] }>("/overview").then((o) => setAccounts(o.accounts.filter((a) => a.kind !== "loan"))).catch(() => {});
  }, []);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    go("reading");
    try {
      const read = await previewImportFile(file);
      setPreview(read);
      setPatch({});
      setForm({ ...EMPTY, kind: read.kind, institution: read.suggested.institution ?? "", numberTail: read.suggested.numberTail ?? "" });
      setFixOpen(read.parsedRows === 0);
      go("preview");
    } catch (e) {
      setError((e as Error).message);
      go("pick");
    }
  };

  /** 종류나 열을 고치면 서버가 같은 파일을 그 기준으로 다시 읽는다. 그동안 앞의 결과는 흐리게 남겨 둔다. */
  const asked = useRef(0);
  const remap = async (kind: ImportKind, mapping: ImportMapping) => {
    if (!preview) return;
    // 잇달아 고치면 마지막에 고친 것의 결과만 쓴다.
    const mine = ++asked.current;
    setBusy("remap");
    setError("");
    try {
      const read = await api<ImportPreview>("/import/remap", { body: { id: preview.id, kind, mapping } });
      if (mine === asked.current) setPreview(read);
    } catch (e) {
      if (mine === asked.current) setError((e as Error).message);
    }
    if (mine === asked.current) setBusy("");
  };
  const pickKind = (kind: ImportKind, rest: Partial<Form> = {}) => {
    setForm((f) => ({ ...f, ...rest, kind }));
    // 금액의 부호는 카드인지 아닌지에 따라서만 달라진다.
    if (preview && (kind === "card") !== (preview.kind === "card")) void remap(kind, patch);
  };
  const pickColumn = (role: ImportColumn, value: string) => {
    const column = value === "" ? null : Number(value);
    const next: ImportMapping = { ...patch, [role]: column };
    // 한 열은 한 역할만 맡는다. 방금 고른 쪽을 남긴다.
    for (const [other] of COLUMNS) if (other !== role && column !== null && next[other] === column) next[other] = null;
    setPatch(next);
    void remap(form.kind, next);
  };

  const tailOk = form.numberTail === "" || form.numberTail.length === 4;
  const missing = !preview?.parsedRows ? "읽은 거래가 없어요. ‘열 고치기’에서 날짜와 금액 열을 골라 주세요."
    : !form.institution.trim() || !form.accountName.trim() ? "기관과 계좌 이름을 적으면 가져올 수 있어요."
      : !tailOk ? "끝 네 자리는 숫자 4개로 적어 주세요." : "";
  const save = async () => {
    if (!preview || missing) return;
    setBusy("save");
    setError("");
    try {
      const saved = await api<ImportResult>("/import/commit", {
        body: {
          id: preview.id, institution: form.institution, accountName: form.accountName, kind: form.kind, numberTail: form.numberTail || undefined,
          balance: form.kind !== "card" && form.balance ? Number(form.balance) : undefined, mapping: patch,
        },
      });
      setResult(saved);
      go("done");
    } catch (e) { setError((e as Error).message); }
    setBusy("");
  };
  const restart = () => { setError(""); go("pick"); };

  const isCard = form.kind === "card";
  return (
    <Sheet title="거래 파일 가져오기" onClose={onClose}>{(closeSheet) => (
      <div className={`imp-step${leaving ? " leaving" : ""}`} key={step} aria-busy={step === "reading"}>
        {step === "pick" && <>
          <p className="note">은행·카드사 홈페이지의 거래내역 조회에서 엑셀이나 CSV로 내려받은 파일을 골라 주세요. 파일은 open-toss를 켠 컴퓨터에서만 읽고, 넣은 뒤에는 지웁니다.</p>
          <ul className="imp-facts">
            <li>엑셀(.xlsx), CSV, 엑셀 이름으로 내려받은 웹 표(.xls)를 읽어요.</li>
            <li>계좌·카드 번호는 끝 네 자리만 남기고, 내용 속 긴 숫자는 가려요.</li>
            <li>같은 파일을 다시 넣어도 거래가 두 번 들어가지 않아요.</li>
          </ul>
          {error && <div className="err" style={{ marginBottom: 12 }}>{error}</div>}
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn primary block" onClick={() => input.current?.click()}><Icon.file />파일 고르기</button>
          <p className="note" style={{ marginTop: 14 }}>옛 엑셀 형식(.xls)이나 암호가 걸린 파일은 엑셀에서 .xlsx로 다시 저장해서 올려 주세요.</p>
        </>}

        {step === "reading" && <>
          <div className="activity"><span className="spin" />파일을 읽고 있어요…</div>
          {[96, 152, 64].map((h) => <div className="skeleton imp-skel" key={h} style={{ height: h }} />)}
        </>}

        {step === "preview" && preview && <>
          <div className={`imp-read${busy === "remap" ? " busy" : ""}`} aria-busy={busy === "remap"}>
            <p className="small muted imp-name">{preview.name}</p>
            <div className="hero-label" style={{ marginTop: 10 }}>이 파일에서 읽은 거래</div>
            <div className="hero"><CountUp value={preview.parsedRows} format={count} /></div>
            <p className="small muted" style={{ marginTop: 4 }}>
              {preview.dateRange ? `${day(preview.dateRange.from)} ~ ${day(preview.dateRange.to)}` : "읽은 날짜가 없어요"}
              {preview.skippedRows > 0 ? ` · ${num(preview.skippedRows)}줄은 건너뜀` : ""}
            </p>
            <div className="split">
              <div><div className="k">들어온 돈</div><div className="v"><CountUp value={preview.sumIn} format={won} /></div></div>
              <div><div className="k">나간 돈</div><div className="v"><CountUp value={preview.sumOut} format={won} /></div></div>
            </div>
            {preview.warnings.map((w) => <div className="banner" key={w} style={{ marginTop: 12 }}>{w}</div>)}

            {preview.sample.length > 0 && <>
              <div className="section-title">처음 {preview.sample.length}건</div>
              <div className="imp-rows">
                {preview.sample.map((r, i) => (
                  <div className="row money" key={i}>
                    <Avatar name={r.description} />
                    <div className="main">
                      <div className={`title${r.amount > 0 ? " in" : ""}`}>{r.amount > 0 ? "+" : ""}{won(r.amount)}</div>
                      <div className="sub">{day(r.occurredAt.slice(0, 10))}{r.occurredAt.endsWith(" 00:00") ? "" : ` ${r.occurredAt.slice(11)}`} · {r.description}</div>
                    </div>
                  </div>
                ))}
              </div>
              {preview.parsedRows > preview.sample.length && <p className="small muted" style={{ marginTop: 4 }}>그 밖에 {count(preview.parsedRows - preview.sample.length)}이 더 있어요.</p>}
            </>}

            {preview.skippedRows > 0 && (
              <details className="imp-fold">
                <summary>건너뛴 줄 {num(preview.skippedRows)}개</summary>
                {preview.skipped.map((s) => (
                  <div className="imp-skip" key={s.row}>
                    {s.row}번째 줄 · {s.reason}
                    {s.text && <div className="small muted">{s.text}</div>}
                  </div>
                ))}
                {preview.skippedRows > preview.skipped.length && <p className="small muted" style={{ padding: "8px 0" }}>그 밖에 {num(preview.skippedRows - preview.skipped.length)}줄이 더 있어요.</p>}
              </details>
            )}

            <details className="imp-fold" open={fixOpen} onToggle={(e) => setFixOpen(e.currentTarget.open)}>
              <summary>열을 잘못 읽었나요? 열 고치기</summary>
              <p className="note">{preview.headerRow + 1}번째 줄을 제목 줄로 읽었어요. 역할마다 맞는 열을 골라 주세요.</p>
              <div className="imp-cols">
                {COLUMNS.map(([role, label]) => (
                  <label className="field" key={role}><span>{label}</span>
                    <select className="input" value={preview.mapping[role] ?? ""} disabled={busy !== ""} onChange={(e) => pickColumn(role, e.target.value)}>
                      <option value="">없음</option>
                      {preview.headers.map((h, i) => <option key={i} value={i}>{columnName(i)} · {h || "빈 칸"}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </details>
          </div>

          <div className="section-title">어디에 넣을까요</div>
          <div className="seg" role="group" aria-label="계좌 종류">
            {KINDS.map(([kind, label]) => <button key={kind} aria-pressed={form.kind === kind} disabled={busy === "save"} onClick={() => pickKind(kind)}>{label}</button>)}
          </div>
          {accounts.length > 0 && (
            <div className="chips" style={{ marginTop: 12, paddingBottom: 0 }} role="group" aria-label="전에 넣은 계좌에 이어 넣기">
              {accounts.map((a) => {
                const on = a.institution === form.institution && a.name === form.accountName && (a.number_tail ?? "") === form.numberTail;
                return (
                  <button key={a.id} className={`chip${on ? " on" : ""}`} aria-pressed={on}
                    onClick={() => pickKind(KINDS.some(([k]) => k === a.kind) ? (a.kind as ImportKind) : "other", { institution: a.institution, accountName: a.name, numberTail: a.number_tail ?? "" })}>
                    {a.institution} {a.name}{a.number_tail ? ` ${a.number_tail}` : ""}
                  </button>
                );
              })}
            </div>
          )}
          <label className="field"><span>{isCard ? "카드사" : "기관"}</span>
            <input className="input" value={form.institution} maxLength={40} placeholder={isCard ? "예: 삼성카드" : "예: 국민은행"} onChange={(e) => setForm({ ...form, institution: e.target.value })} />
          </label>
          <label className="field"><span>{isCard ? "카드 이름" : "계좌 이름"}</span>
            <input className="input" value={form.accountName} maxLength={40} placeholder={isCard ? "예: 생활비 카드" : "예: 급여 통장"} onChange={(e) => setForm({ ...form, accountName: e.target.value })} />
          </label>
          <label className="field"><span>{isCard ? "카드번호" : "계좌번호"} 끝 네 자리 (선택)</span>
            <input className="input" inputMode="numeric" value={form.numberTail} placeholder="0000" onChange={(e) => setForm({ ...form, numberTail: digits(e.target.value, 4) })} />
          </label>
          {!isCard && (
            <label className="field"><span>지금 잔액 (선택)</span>
              <input className="input" inputMode="numeric" value={form.balance ? Number(form.balance).toLocaleString("ko-KR") : ""} placeholder="0" onChange={(e) => setForm({ ...form, balance: digits(e.target.value, 13) })} />
            </label>
          )}
          <p className="note" style={{ marginTop: 10 }}>
            {isCard ? "카드는 쓴 돈만 쌓고 잔액은 0원으로 둡니다. 통장에서 카드 결제대금이 빠진 거래는 이체로 분류해야 소비가 두 번 잡히지 않아요."
              : preview.latestBalance != null ? `잔액을 비워 두면 파일의 마지막 잔액 ${won(preview.latestBalance)}을 씁니다.`
                : "잔액을 비워 두면 지금 잔액을 그대로 둡니다. 처음 넣는 계좌는 0원이에요."}
          </p>

          <div className="imp-foot">
            {error && <div className="err" style={{ marginBottom: 10 }}>{error}</div>}
            {missing && !error && <p className="small muted" style={{ marginBottom: 10 }} aria-live="polite">{missing}</p>}
            <button className="btn primary block" disabled={!!missing || busy !== ""} onClick={() => void save()}>
              {busy === "save" ? "가져오는 중…" : preview.parsedRows > 0 ? `${count(preview.parsedRows)} 가져오기` : "가져오기"}
            </button>
            <button className="btn block ghost" style={{ marginTop: 4 }} disabled={busy === "save"} onClick={restart}>다른 파일 고르기</button>
          </div>
        </>}

        {step === "done" && result && <>
          <div className="empty" style={{ padding: "20px 8px 4px" }}>
            <h3>{result.inserted > 0 ? `거래 ${count(result.inserted)}을 넣었어요` : "새로 넣을 거래가 없어요"}</h3>
            {result.inserted > 0
              ? `${result.institution} ${result.accountName}에 넣었어요. 홈의 거래내역에서 볼 수 있고, 새 거래는 분류 대기로 들어갑니다.`
              : "이 파일의 거래는 모두 이미 들어 있어요."}
          </div>
          <div className="split">
            <div><div className="k">새로 넣은 거래</div><div className="v"><CountUp value={result.inserted} format={count} /></div></div>
            <div><div className="k">이미 있던 거래</div><div className="v"><CountUp value={result.duplicates} format={count} /></div></div>
          </div>
          <button className="btn primary block" style={{ marginTop: 22 }} onClick={closeSheet}>설정으로 돌아가기</button>
          <button className="btn block ghost" style={{ marginTop: 4 }} onClick={restart}>파일 하나 더 가져오기</button>
        </>}
      </div>
    )}</Sheet>
  );
}
