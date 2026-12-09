// 비밀번호처럼 화면에 보이면 안 되는 값을 터미널에서 받는다.

/** 터미널에서 한 줄을 받는다. 친 글자를 화면에 되돌려 보여 주지 않는다. */
export function readHidden(question: string): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) {
    // 다른 프로그램이 값을 이어 줄 때(파이프). 첫 줄만 쓴다.
    return new Promise((done, fail) => {
      let text = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk: string) => { text += chunk; });
      stdin.on("end", () => done(text.split(/\r?\n/)[0]));
      stdin.on("error", fail);
    });
  }
  return new Promise((done, fail) => {
    let value = "";
    const finish = (after: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      stderr.write("\n");
      after();
    };
    const onData = (chunk: string) => {
      if (chunk.startsWith("\u001b")) return; // 화살표 같은 조작 키
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish(() => done(value));
        if (ch === "\u0003" || ch === "\u0004") return finish(() => fail(new Error("취소했습니다.")));
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else if (ch >= " ") value += ch;
      }
    };
    stderr.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}
