// 준비된 답변에 금액을 적을 때 쓰는 표기. 화면(web/src/api.ts)의 won·wonShort와 같은 규칙이다.
// 브라우저 없이 만드는 쪽(scripts/make-static-demo.ts)과 테스트가 같이 쓰려고 따로 둔다.
const nf = new Intl.NumberFormat("ko-KR");

export const won = (n: number) => `${nf.format(Math.round(n))}원`;

/** 큰 금액을 억·만 단위로 줄여 쓴다. */
export function wonShort(n: number): string {
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(Math.round(n));
  if (v >= 100_000_000) {
    const eok = Math.floor(v / 100_000_000), man = Math.round((v % 100_000_000) / 10_000);
    return `${sign}${eok}억${man ? ` ${nf.format(man)}만` : ""}원`;
  }
  if (v >= 10_000) return `${sign}${nf.format(Math.round(v / 10_000))}만원`;
  return `${sign}${nf.format(v)}원`;
}
