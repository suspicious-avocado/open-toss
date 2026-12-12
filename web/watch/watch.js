const video = document.querySelector("video");
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
if (!reducedMotion()) video.play().catch(() => { /* 자동 재생이 차단되면 기본 재생 버튼을 쓴다. */ });
