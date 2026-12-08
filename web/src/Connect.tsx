import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { Mark } from "./ui.tsx";

/** 연결 코드는 4글자씩 끊어 보여 준다. 헷갈리는 0·1·O·I는 쓰지 않는다. */
const tidy = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12).replace(/(.{4})(?=.)/g, "$1-");

/** 아직 연결되지 않은 기기에 보이는 화면. 컴퓨터에 뜬 코드를 넣으면 이 기기만의 열쇠를 받는다. */
export function Connect({ onPaired, initialError }: { onPaired: () => void; initialError?: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");
  // QR 주소의 코드가 거절되면 그 이유가 나중에 도착한다.
  useEffect(() => { if (initialError) setError(initialError); }, [initialError]);
  const ready = code.replace(/-/g, "").length === 12;

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true); setError("");
    try {
      await api("/pair/claim", { body: { code } });
      onPaired();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="view plain">
      <div className="scroll" style={{ paddingInline: 24 }}>
        <div className="welcome" style={{ paddingTop: 48 }}>
          <span style={{ display: "block", width: 52, height: 52, marginBottom: 20 }}><Mark /></span>
          <h2>이 기기를<br />open-toss에 연결할게요</h2>
          <p>open-toss를 켠 컴퓨터에서 <strong>설정 → 폰에서 쓰기 → 폰 연결하기</strong>를 누르면 연결 코드가 나와요. QR을 찍거나 아래에 코드를 입력하세요.</p>
        </div>
        <label className="field" style={{ marginTop: 28 }}>
          <span>연결 코드</span>
          <input className="input mono" style={{ background: "var(--fill)", fontSize: 20, height: 58, letterSpacing: "0.06em", textAlign: "center" }}
            value={code} placeholder="XXXX-XXXX-XXXX" autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} inputMode="text"
            aria-label="연결 코드" onChange={(e) => setCode(tidy(e.target.value))} onKeyDown={(e) => { if (e.key === "Enter") void submit(); }} />
        </label>
        {error && <div className="err" style={{ marginTop: 12 }}>{error}</div>}
        <button className="btn primary block" style={{ marginTop: 16 }} disabled={!ready || busy} onClick={() => void submit()}>{busy ? "연결하는 중…" : "연결하기"}</button>
        <p className="note" style={{ marginTop: 20 }}>코드는 10분 동안 한 번만 쓸 수 있어요. 연결한 뒤에는 컴퓨터의 설정에서 이 기기를 언제든 끊을 수 있습니다.</p>
      </div>
    </div>
  );
}
