// 화면 테마. 기본은 기기 설정을 따르고, 설정에서 밝게·어둡게로 고정할 수 있다.
export type Theme = "system" | "light" | "dark";
const KEY = "ot.theme";

export function getTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch { return "system"; }
}

/** 브라우저 위쪽 띠(상태 표시줄) 색을 지금 화면 바탕색에 맞춘다. */
export function paintChrome(surface: "page" | "card") {
  const color = getComputedStyle(document.documentElement).getPropertyValue(`--${surface}`).trim();
  if (!color) return;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  metas.forEach((m, i) => {
    if (i > 0) return m.remove();
    m.removeAttribute("media");
    m.content = color;
  });
}

export function setTheme(theme: Theme) {
  try {
    if (theme === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, theme);
  } catch { /* 저장하지 못해도 이번 화면에는 적용한다 */ }
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
