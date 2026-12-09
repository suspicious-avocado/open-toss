// 기관별 수집을 서로 독립된 단계로 돌린다. 한 기관이 실패해도 다음 기관은 그대로 수집한다.
export type StepResult = {
  /** 상태에 보일 한 줄 요약. */
  summary: string;
  /** 새로 넣은 거래 수. */
  inserted: number;
  /** 원장에 무언가를 적재했는지(점검만 했으면 false). */
  saved: boolean;
};
export type Step = { name: string; run: () => Promise<StepResult> };
export type StepsOutcome = {
  /** 성공한 기관의 요약과 실패한 기관의 표시를 순서대로 이은 글. */
  summary: string;
  inserted: number;
  savedAny: boolean;
  succeeded: string[];
  failed: { name: string; error: string }[];
};

/**
 * 단계를 순서대로 실행한다(로그인이 겹치지 않게 동시에 돌리지 않는다).
 * 실패한 단계는 이유를 적어 두고 넘어간다. 같은 실행 안에서 다시 시도하지 않는다.
 */
export async function runSteps(steps: Step[], describeError: (error: unknown) => string): Promise<StepsOutcome> {
  const parts: string[] = [];
  const succeeded: string[] = [];
  const failed: { name: string; error: string }[] = [];
  let inserted = 0;
  let savedAny = false;
  for (const step of steps) {
    try {
      const result = await step.run();
      parts.push(result.summary);
      inserted += result.inserted;
      savedAny ||= result.saved;
      succeeded.push(step.name);
    } catch (error) {
      parts.push(`${step.name} 수집 실패`);
      failed.push({ name: step.name, error: describeError(error) });
    }
  }
  return { summary: parts.join(" · "), inserted, savedAny, succeeded, failed };
}
