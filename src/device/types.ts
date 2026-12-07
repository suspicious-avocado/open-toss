export type UiNode = {
  id: number;
  label: string;          // 자기 텍스트·접근성 설명. 비어 있으면 하위 텍스트를 이어 붙인 것
  cls: string;            // Button, EditText, TextView ...
  clickable: boolean;
  editable: boolean;
  bounds: [number, number, number, number]; // x1, y1, x2, y2 (기기 픽셀)
};

export type Screen = {
  app: string;            // 현재 포그라운드 패키지
  width: number;
  height: number;
  nodes: UiNode[];
};

export type DeviceStatus = {
  kind: "adb" | "mock";
  connected: boolean;
  model?: string;
  serial?: string;
  detail?: string;        // 연결 안 됨의 이유나 안내
  tossInstalled?: boolean;
};

export interface Device {
  readonly kind: "adb" | "mock";
  status(): Promise<DeviceStatus>;
  openToss(): Promise<void>;
  observe(): Promise<Screen>;
  screenshot(): Promise<Buffer | null>;
  tap(x: number, y: number): Promise<void>;
  type(text: string): Promise<void>;
  swipe(direction: "up" | "down" | "left" | "right"): Promise<void>;
  back(): Promise<void>;
}

export const TOSS_PACKAGE = "viva.republica.toss";

export const center = (n: UiNode): [number, number] => [
  Math.round((n.bounds[0] + n.bounds[2]) / 2),
  Math.round((n.bounds[1] + n.bounds[3]) / 2),
];

/** 에이전트에게 보여 줄 화면 요약. 한 줄에 요소 하나. */
export function renderScreen(s: Screen): string {
  if (!s.nodes.length) return "(화면 구조를 읽지 못했습니다. screenshot: true로 다시 관찰하세요.)";
  return s.nodes
    .map((n) => {
      const [x, y] = center(n);
      const tags = [n.cls, n.clickable ? "탭가능" : "", n.editable ? "입력칸" : ""].filter(Boolean).join(",");
      return `[${n.id}] ${n.label || "(라벨 없음)"}  <${tags}> @${x},${y}`;
    })
    .join("\n");
}
