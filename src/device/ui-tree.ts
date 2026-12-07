// `uiautomator dump` XML → 에이전트가 읽기 좋은 평평한 노드 목록.
import type { UiNode } from "./types.ts";

type Raw = { text: string; desc: string; cls: string; clickable: boolean; editable: boolean; bounds: UiNode["bounds"]; children: Raw[] };

const unescape = (s: string) =>
  s.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w-]+)="([^"]*)"/g)) out[m[1]] = unescape(m[2]);
  return out;
}

export function parseUiXml(xml: string): UiNode[] {
  const root: Raw = { text: "", desc: "", cls: "", clickable: false, editable: false, bounds: [0, 0, 0, 0], children: [] };
  const stack: Raw[] = [root];
  for (const m of xml.matchAll(/<node\b[^>]*?(\/?)>|<\/node>/g)) {
    if (m[0] === "</node>") { stack.pop(); continue; }
    const a = attrs(m[0]);
    const b = a.bounds?.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    const cls = (a.class ?? "").split(".").pop() ?? "";
    const node: Raw = {
      text: (a.text ?? "").trim(), desc: (a["content-desc"] ?? "").trim(), cls,
      clickable: a.clickable === "true", editable: cls.includes("EditText"),
      bounds: b ? [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])] : [0, 0, 0, 0], children: [],
    };
    (stack[stack.length - 1] ?? root).children.push(node);
    if (m[1] !== "/") stack.push(node);
  }

  const out: UiNode[] = [];
  const ownLabel = (n: Raw) => n.text || n.desc;
  const deepText = (n: Raw): string[] => [ownLabel(n), ...n.children.flatMap(deepText)].filter(Boolean);
  const visible = (n: Raw) => n.bounds[2] > n.bounds[0] && n.bounds[3] > n.bounds[1];

  // 탭 가능한 노드는 하위 텍스트를 합쳐 한 줄로 내고, 그 하위의 글자 노드는 따로 내지 않는다
  // (같은 글자가 두 번 나오면 에이전트가 어느 쪽을 눌러야 할지 헷갈린다). 하위의 탭·입력 노드는 계속 낸다.
  const walk = (n: Raw, insideClickable: boolean) => {
    const label = ownLabel(n);
    if (visible(n)) {
      if (n.clickable || n.editable) {
        const merged = label || [...new Set(deepText(n))].join(" · ");
        out.push({ id: out.length + 1, label: merged.slice(0, 160), cls: n.cls, clickable: n.clickable, editable: n.editable, bounds: n.bounds });
      } else if (label && !insideClickable) {
        out.push({ id: out.length + 1, label: label.slice(0, 160), cls: n.cls, clickable: false, editable: false, bounds: n.bounds });
      }
    }
    // 탭 가능한 노드가 자기 라벨 없이 하위 글자를 합쳤을 때만 하위 글자 노드를 숨긴다.
    const hideChildText = insideClickable || ((n.clickable || n.editable) && !label);
    for (const c of n.children) walk(c, hideChildText);
  };
  for (const c of root.children) walk(c, false);
  return out;
}
