import { useEffect, useRef, useState } from "react";
import { api, uploadFile, type AppState, type Engine, type UploadInfo } from "./api.ts";
import { DEMO_UNAVAILABLE } from "./static-demo/labels.ts";
import { Icon, Sheet } from "./ui.tsx";

// 고를 수 있는 모델. 빈 값은 "그 AI의 기본 모델"이다. 목록에 없는 모델은 직접 적을 수 있다.
type Model = { id: string; label: string; hint: string };
type Catalog = { defaultModel: string; models: { id: string; label: string }[] };
const CLAUDE_MODELS: Model[] = [
  { id: "", label: "기본", hint: "Claude Code에 설정된 모델" },
  { id: "claude-fable-5-2", label: "Fable 5.2", hint: "가장 깊이 생각해요" },
  { id: "claude-opus-5-5", label: "Opus 5.5", hint: "복잡한 분석에 좋아요" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", hint: "빠르고 균형 잡혀 있어요" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", hint: "가장 빨라요" },
];

function codexOptions(catalog: Catalog | null): Model[] {
  const models = catalog?.models ?? [];
  const name = models.find((m) => m.id === catalog?.defaultModel)?.label || catalog?.defaultModel;
  return [
    { id: "", label: name ? `기본 · ${name}` : "기본", hint: "Codex CLI 설정을 따라요" },
    ...models.map((m) => ({ ...m, hint: m.id })),
  ];
}
const ENGINE_LABEL: Record<Engine, string> = { claude: "Claude", codex: "Codex" };
const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,.csv,.tsv,.txt,.md,.json";
const MAX_FILES = 4;

type Attached = { key: string; name: string; preview: string | null; info: UploadInfo | null; error: string | null };
type Recognition = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };
const speech = () => (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition;

type Props = {
  draft: string;
  setDraft: (text: string) => void;
  running: boolean;
  state: AppState | null;
  refreshState: () => void;
  onSend: (text: string, files: UploadInfo[]) => void;
  onStop: () => void;
};

/**
 * 채팅 입력창. 평소에는 한 줄로 접혀 있고, 누르면 펼쳐져 글 칸 아래에 파일 첨부·모델 선택·음성 입력·보내기가 놓인다.
 * 답하는 중에도 보낼 수 있다(줄을 선다). 그때는 멈춤 버튼이 함께 보인다.
 */
export function Composer({ draft, setDraft, running, state, refreshState, onSend, onStop }: Props) {
  const [focused, setFocused] = useState(false);
  const [files, setFiles] = useState<Attached[]>([]);
  const [picking, setPicking] = useState(false);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const spoken = useRef(""); // 음성 입력을 시작할 때 이미 적혀 있던 글

  const engine: Engine = state?.settings.engine ?? "claude";
  const modelId = engine === "claude" ? (state?.settings.claudeModel ?? "") : (state?.settings.codexModel ?? "");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  useEffect(() => {
    if (engine !== "codex" || (!picking && catalog)) return;
    let active = true;
    api<Catalog>("/codex-models").catch(() => ({ defaultModel: "", models: [] }))
      .then((data) => { if (active) setCatalog(data); });
    return () => { active = false; };
  }, [engine, picking]);
  const models = engine === "claude" ? CLAUDE_MODELS : codexOptions(catalog);
  const effective = modelId || (engine === "codex" && catalog?.defaultModel) || "";
  const modelLabel = models.find((m) => m.id === effective)?.label ?? effective;
  const chip = effective ? modelLabel : ENGINE_LABEL[engine];
  const open = focused || draft.length > 0 || files.length > 0 || listening;
  const uploading = files.some((f) => !f.info && !f.error);
  const ready = draft.trim().length > 0 && !uploading && files.every((f) => f.info);

  // 글 칸은 내용만큼 자란다.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft, open]);
  useEffect(() => () => { recognition.current?.stop(); files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () => {
    if (!ready) return;
    recognition.current?.stop();
    onSend(draft.trim(), files.map((f) => f.info!));
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setFiles([]);
    setDraft("");
    setNotice("");
  };

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const room = MAX_FILES - files.length;
    if (list.length > room) setNotice(`파일은 한 번에 ${MAX_FILES}개까지 붙일 수 있어요.`);
    for (const file of [...list].slice(0, Math.max(0, room))) {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      setFiles((prev) => [...prev, { key, name: file.name, preview, info: null, error: null }]);
      uploadFile(file)
        .then((info) => setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, info } : f))))
        .catch((e: Error) => setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, error: e.message } : f))));
    }
    if (picker.current) picker.current.value = "";
    area.current?.focus();
  };
  const removeFile = (key: string) => setFiles((prev) => prev.filter((f) => { if (f.key === key && f.preview) URL.revokeObjectURL(f.preview); return f.key !== key; }));

  const toggleMic = () => {
    if (listening) return recognition.current?.stop();
    const Speech = speech();
    if (!Speech) return;
    const rec = new Speech();
    rec.lang = "ko-KR";
    rec.interimResults = true;
    rec.continuous = true;
    spoken.current = draft ? `${draft.trimEnd()} ` : "";
    rec.onresult = (e) => {
      let heard = "";
      for (let i = 0; i < e.results.length; i++) heard += e.results[i][0].transcript;
      setDraft(spoken.current + heard);
    };
    rec.onend = () => { setListening(false); recognition.current = null; };
    rec.onerror = () => { setNotice("음성을 듣지 못했어요. 마이크 권한을 확인해 주세요."); };
    recognition.current = rec;
    setListening(true);
    try { rec.start(); } catch { setListening(false); }
  };

  return (
    <div className={`composer${open ? " open" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) area.current?.focus(); }}>
      {open && files.length > 0 && (
        <div className="attach-row">
          {files.map((f) => (
            <div className={`attach${f.error ? " failed" : ""}`} key={f.key} title={f.error ?? f.name}>
              {f.preview ? <img src={f.preview} alt="" /> : <span className="avatar"><Icon.file /></span>}
              <span className="attach-name">{f.error ?? (f.info ? f.name : "올리는 중…")}</span>
              <button aria-label={`${f.name} 빼기`} onClick={() => removeFile(f.key)}><Icon.close /></button>
            </div>
          ))}
        </div>
      )}
      {notice && open && <p className="composer-note">{notice}</p>}
      <button className="tool plus" aria-label="파일 첨부" onClick={() => {
        // 정적 데모에는 파일을 받을 서버가 없다. 고르게 하지 않고 바로 알려 준다.
        if (__STATIC_DEMO__) { setNotice(DEMO_UNAVAILABLE); area.current?.focus(); return; }
        picker.current?.click();
      }}><Icon.plus /></button>
      <textarea
        ref={area} rows={1} value={draft} placeholder={listening ? "듣고 있어요…" : "무엇이든 물어보세요"} aria-label="메시지"
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); submit(); } }}
      />
      {open && (
        // 버튼을 눌러도 글 칸의 초점이 풀리지 않게 한다 (풀리면 입력창이 접히면서 버튼이 사라진다).
        <button className="model-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => setPicking(true)} aria-label={`AI 모델: ${ENGINE_LABEL[engine]} ${modelLabel}. 눌러서 바꾸기`}>
          <span className={`dot on`} />{chip}<Icon.chevronDown />
        </button>
      )}
      {speech() && <button className={`tool mic${listening ? " live" : ""}`} aria-label={listening ? "음성 입력 끝내기" : "음성으로 입력"} aria-pressed={listening} onMouseDown={(e) => e.preventDefault()} onClick={toggleMic}><Icon.mic /></button>}
      {running && <button className="send stop" aria-label="중단" onMouseDown={(e) => e.preventDefault()} onClick={onStop}><Icon.stop /></button>}
      {(!running || draft.trim() || files.length > 0) && (
        <button className="send" aria-label={running ? "답이 끝나면 보내기" : "보내기"} disabled={!ready} onMouseDown={(e) => e.preventDefault()} onClick={submit}><Icon.send /></button>
      )}
      <input ref={picker} type="file" hidden multiple accept={ACCEPT} onChange={(e) => addFiles(e.target.files)} />

      {picking && state && <ModelSheet models={models} loading={engine === "codex" && !catalog} state={state} refreshState={refreshState} onClose={() => setPicking(false)} />}
    </div>
  );
}

/** AI와 모델 고르기. 고른 값은 설정에 저장되어 다음 메시지부터 쓰인다. */
function ModelSheet({ models, loading, state, refreshState, onClose }: { models: Model[]; loading: boolean; state: AppState; refreshState: () => void; onClose: () => void }) {
  const s = state.settings;
  const engine = s.engine;
  const current = engine === "claude" ? s.claudeModel : s.codexModel;
  const known = models.some((m) => m.id === current);
  const [typed, setTyped] = useState<Partial<Record<Engine, string>>>({});
  const custom = typed[engine] ?? (known || loading ? "" : current);
  const example = models[1]?.id;
  const patch = async (body: Partial<AppState["settings"]>) => { await api("/settings", { method: "PATCH", body }); refreshState(); };
  const setModel = (id: string) => patch(engine === "claude" ? { claudeModel: id } : { codexModel: id });

  return (
    <Sheet title="AI 고르기" onClose={onClose}>{(close) => (
      <>
        <div className="seg" role="group" aria-label="AI">
          <button aria-pressed={engine === "claude"} onClick={() => void patch({ engine: "claude" })}>Claude</button>
          <button aria-pressed={engine === "codex"} onClick={() => void patch({ engine: "codex" })}>Codex (ChatGPT)</button>
        </div>
        <p className="note" style={{ marginTop: 10 }}>open-toss를 켠 컴퓨터에 로그인된 {engine === "claude" ? "Claude Code" : "Codex CLI"} 구독을 그대로 씁니다.</p>
        <div style={{ marginTop: 8 }}>
          {loading && <p className="note" role="status">모델 목록을 불러오고 있어요…</p>}
          {!loading && models.length === 1 && <p className="note">목록을 불러오지 못했어요. 기본 모델을 쓰거나 이름을 직접 적어 주세요.</p>}
          {models.map((m) => (
            <button className="row" key={m.id} style={{ textAlign: "left" }} onClick={async () => { await setModel(m.id); close(); }}>
              <div className="main"><div className="title">{m.label}</div><div className="sub">{m.hint}</div></div>
              {current === m.id && <span className="tag blue">사용 중</span>}
            </button>
          ))}
        </div>
        <label className="field"><span>다른 모델 이름 직접 적기</span>
          <input className="input" value={custom} placeholder={example ? `예: ${example}` : "Codex CLI의 모델 이름"} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            onChange={(e) => setTyped({ ...typed, [engine]: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && custom.trim()) void setModel(custom.trim()).then(close); }} />
        </label>
        <button className="btn block" style={{ marginTop: 10 }} disabled={!custom.trim()} onClick={() => void setModel(custom.trim()).then(close)}>이 모델 쓰기</button>
      </>
    )}</Sheet>
  );
}
