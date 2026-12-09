// 빌드할 때 정해지는 값 (vite.config.ts).

/** 설치 없이 보는 정적 데모로 빌드했으면 true. 평소 빌드에서는 false라서 데모용 코드가 통째로 빠진다. */
declare const __STATIC_DEMO__: boolean;

/** 정적 데모의 가짜 데이터. `npm run demo:fixtures`가 만든 파일을 빌드가 끼워 넣는다. */
declare module "virtual:open-toss-demo-fixtures" {
  const fixtures: import("./backend.ts").DemoFixtures;
  export default fixtures;
}
