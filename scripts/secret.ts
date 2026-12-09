// 공동인증서 비밀번호를 운영체제의 비밀 저장소에 두고 꺼낸다. 값은 화면에도 기록에도 남기지 않는다.
//   npm run secret -- set ibk-cert       비밀번호를 물어 저장한다 (입력은 화면에 보이지 않는다)
//   npm run secret -- status ibk-cert    어디에 들어 있는지 본다
//   npm run secret -- migrate ibk-cert   예전 평문 파일(~/.open-toss/ibk-cert.json)의 값을 옮기고 파일을 지운다
//   npm run secret -- delete ibk-cert    저장소에서 지운다
import { existsSync } from "node:fs";
import { CERT_SECRET, credentialPaths, credentialStatus, migrateLegacyPassword } from "../src/collect/credentials.ts";
import { readHidden } from "../src/core/hidden-input.ts";
import { BACKEND_LABEL, defaultSecretStore } from "../src/core/secrets.ts";

const USAGE = `사용법: npm run secret -- <set|status|delete|migrate> ${CERT_SECRET}`;

async function main() {
  const [command, name] = process.argv.slice(2);
  if (!command || name !== CERT_SECRET || !["set", "status", "delete", "migrate"].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const store = defaultSecretStore();
  const legacy = credentialPaths().legacyPassword;
  const legacyLeft = () => store.backend !== "file" && existsSync(legacy);

  if (command === "set") {
    const value = await readHidden("공동인증서 비밀번호: ");
    if (!value) throw new Error("비밀번호가 비어 있어 저장하지 않았습니다.");
    await store.set(CERT_SECRET, value);
    console.log(store.backend === "file"
      ? `이 컴퓨터에는 쓸 수 있는 비밀 저장소가 없어 ${BACKEND_LABEL.file}(${legacy})에 저장했습니다.`
      : `${BACKEND_LABEL[store.backend]}에 저장했습니다.`);
    if (legacyLeft()) console.log(`예전 평문 파일이 남아 있습니다. 이제 쓰지 않으니 지워 주세요: ${legacy}`);
  } else if (command === "status") {
    const status = await credentialStatus();
    if (status.passwordSource === "env") console.log("환경 변수 OPEN_TOSS_IBK_CERT_PASSWORD의 값을 씁니다.");
    else if (status.passwordSource === "file") console.log(`${BACKEND_LABEL.file}에 있습니다: ${legacy}${store.backend === "file" ? "" : `\n\`npm run secret -- migrate ${CERT_SECRET}\`로 ${BACKEND_LABEL[store.backend]}에 옮길 수 있습니다.`}`);
    else if (status.passwordSource) console.log(`${BACKEND_LABEL[status.passwordSource]}에 있습니다.`);
    else console.log(`저장된 비밀번호가 없습니다. \`npm run secret -- set ${CERT_SECRET}\`로 저장하세요.`);
    if (status.passwordSource !== "file" && legacyLeft()) console.log(`예전 평문 파일도 남아 있습니다: ${legacy}`);
  } else if (command === "delete") {
    await store.delete(CERT_SECRET);
    console.log(`${BACKEND_LABEL[store.backend]}에서 지웠습니다.`);
    if (legacyLeft()) console.log(`예전 평문 파일은 그대로 있습니다: ${legacy}`);
  } else {
    const result = await migrateLegacyPassword();
    if (result === "moved") console.log(`비밀번호를 ${BACKEND_LABEL[store.backend]}에 옮기고 ${legacy} 파일을 지웠습니다.`);
    else if (result === "no-file") console.log(`옮길 파일이 없습니다: ${legacy}`);
    else console.log(`이 컴퓨터에는 쓸 수 있는 비밀 저장소가 없어 파일에 그대로 둡니다: ${legacy}`);
  }
}

main().catch((error: Error) => { console.error(error.message); process.exitCode = 1; });
