// 정적 데모에서 화면과 가짜 서버를 잇는다. 정적 데모로 빌드했을 때만 불려 온다(web/src/api.ts).
import fixtures from "virtual:open-toss-demo-fixtures";
import { reducedMotion } from "../ui.tsx";
import { createDemoBackend } from "./backend.ts";
import "./apartments.css";

// 카드를 누를 때만 거래 출처를 연다. 그림은 데모에 포함된 예시 한 장을 나눠 보여 준다.
const trades = "https://apt.zaritalk.com/town/남양주시-다산동-1830/매매/59m2";
const apartments = new URL("./apartments.png", import.meta.url).href;
for (const script of fixtures.demo.scripts) {
  if (script.id !== "namyangju") continue;
  script.cards?.forEach((card, i) => {
    card.url = trades + card.url;
    card.image = apartments + "#sample-" + i;
  });
}

// 움직임 줄이기를 켠 기기에서는 답변 글을 조금씩 흘리지 않고 한 번에 보여 준다.
const backend = createDemoBackend(fixtures, { streamed: () => !reducedMotion() });

export const request = backend.request;
export const subscribe = backend.subscribe;
