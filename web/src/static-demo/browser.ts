// 정적 데모에서 화면과 가짜 서버를 잇는다. 정적 데모로 빌드했을 때만 불려 온다(web/src/api.ts).
import fixtures from "virtual:open-toss-demo-fixtures";
import { reducedMotion } from "../ui.tsx";
import { createDemoBackend } from "./backend.ts";

// 움직임 줄이기를 켠 기기에서는 답변 글을 조금씩 흘리지 않고 한 번에 보여 준다.
const backend = createDemoBackend(fixtures, { streamed: () => !reducedMotion() });

export const request = backend.request;
export const subscribe = backend.subscribe;
