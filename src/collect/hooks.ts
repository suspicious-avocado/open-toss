// 원장에 새 거래가 들어온 뒤에 할 일(자동 분류 등)을 잇는 자리. 자동 수집과 파일 가져오기가 함께 쓴다.
export type Collected = { inserted: number; finishedAt: string };

const hooks: ((done: Collected) => void)[] = [];

/** 새 거래가 들어왔을 때 할 일을 붙인다. */
export const onCollected = (hook: (done: Collected) => void) => { hooks.push(hook); };

/** 붙여 둔 일을 차례로 부른다. 뒤처리가 실패해도 적재 결과는 바뀌지 않는다. */
export function notifyCollected(done: Collected) {
  for (const hook of hooks) { try { hook(done); } catch { /* 뒤처리 실패가 적재 결과를 바꾸지 않게 */ } }
}
