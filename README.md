# open-toss

내 컴퓨터에서 돌아가는 오픈소스 개인 금융 에이전트입니다.
기업은행 인터넷뱅킹에 연결된 내 계좌와 오픈뱅킹 계좌를 주기적으로 읽어 로컬 DB에 쌓고, 채팅으로 분석합니다.

- 서버를 켜 두면 3시간마다 최근 3일을 겹쳐 수집합니다. 로그인은 한 번만 시도하고, 같은 거래는 다시 넣지 않습니다.
- 채팅으로 묻습니다. "이번 달 소비 분석해 줘", "지금 퇴사하면 몇 년 버텨?", "3년 안에 15억 아파트 사려면?"
- 송금·주문·가입은 하지 않습니다. 돈은 금융 앱에서 직접 움직입니다.
- AI는 이 컴퓨터에 로그인된 **Claude Code / Codex(ChatGPT) 구독**을 그대로 씁니다. API 키가 필요 없습니다.
- 같은 도구가 **MCP 서버**로도 열려 있어 ChatGPT·Claude 앱 등 다른 AI에서도 쓸 수 있습니다.

토스·기업은행과 무관한 비공식 프로젝트입니다. 아래 [주의할 점](#주의할-점)을 꼭 읽어 주세요.

## 바로 체험하기 (은행 접속 없음)

Node.js 24 이상이 필요합니다.

```bash
npm install
npm run build
npm run demo
```

터미널에 나온 `http://localhost:8787/?token=…` 주소를 엽니다. 데모 모드는 가짜 데이터로 분석·대시보드·목표를 보여 줍니다.
AI는 실제 구독을 쓰므로 `claude` 또는 `codex login`으로 로그인되어 있어야 합니다.

## 기업은행 자동 수집

로컬 Chrome으로 개인 공동인증서 로그인을 한 번 하고, 기업은행 계좌와 오픈뱅킹으로 연결된 계좌의 거래와 잔액을 읽어 같은 SQLite 원장에 저장합니다. 계좌번호는 끝 네 자리만 보관하고, 적요의 긴 숫자도 가립니다. 인터넷뱅킹에 등록된 본인 인증서만 사용합니다. 추가 인증이 뜨거나 로그인이 거부되면 그 실행은 실패로 끝내고, 같은 실행 안에서 다시 로그인하지 않습니다.

1. **인증서** — 기업은행 인터넷뱅킹에서 공동인증서를 등록합니다. 이 컴퓨터의 `~/.open-toss/ibk-npki/`에 `signCert.der`와 `signPri.key`를 두고, 비밀번호는 `~/.open-toss/ibk-cert.json`에 둡니다. 세 파일 모두 소유자만 읽을 수 있어야 합니다.
2. **점검** — `npm run collect:ibk -- --check`는 로그인하지 않고 로그인 화면 구조만 확인합니다.
3. **실행** — `npm start`를 켜 두면 인증서가 있을 때 3시간마다 최근 3일을 수집합니다. 지금 한 번만 돌리려면 `npm run collect:ibk`를 실행합니다. 기간을 메울 때는 `--from YYYYMMDD --to YYYYMMDD`를 줍니다. 한 번에 최대 184일입니다.
4. **예약** — 서버를 계속 켜 두지 않을 때만, 사용자 예약 작업에서 작업 디렉터리를 저장소로 하고 `node`의 절대 경로에 `scripts/collect-ibk.ts`를 인자로 둡니다. 서버의 자동 수집과 예약 작업을 같이 켜 두면 잠금이 겹친 실행을 건너뛰지만, 둘 다 켜지 않는 편이 낫습니다. 앱에서 `OPEN_TOSS_DATA`를 지정했다면 예약 작업에도 같은 디렉터리를 지정하세요.

```sh
mkdir -p ~/.open-toss/ibk-npki
chmod 700 ~/.open-toss ~/.open-toss/ibk-npki
# signCert.der 와 signPri.key 를 ~/.open-toss/ibk-npki/ 에 복사한 뒤
chmod 600 ~/.open-toss/ibk-npki/signCert.der ~/.open-toss/ibk-npki/signPri.key
(umask 077 && printf '%s\n' '{"password":"공동인증서 비밀번호"}' > ~/.open-toss/ibk-cert.json)
```

환경 변수 `OPEN_TOSS_IBK_SIGN_CERT_DER`, `OPEN_TOSS_IBK_SIGN_PRI_KEY`, `OPEN_TOSS_IBK_CERT_PASSWORD`가 모두 있으면 파일 대신 그 값을 씁니다. 인증서 둘은 base64입니다. 비밀번호와 인증서 내용은 로그·DB에 남기지 않습니다.

동시에 두 수집이 로그인하지 않도록 `~/.open-toss/ibk-collect.lock`을 씁니다. 수집이 끝나면 잠금을 지웁니다. 로그인 실패 뒤 같은 실행에서 다시 시도하지 않으며, 다음 자동 수집은 3시간 뒤입니다.

## 서버

```bash
npm start
```

| 환경 변수 | 기본값 | 뜻 |
| --- | --- | --- |
| `OPEN_TOSS_PORT` | `8787` | 포트 |
| `OPEN_TOSS_HOST` | `127.0.0.1` | 바인드 주소 |
| `OPEN_TOSS_DATA` | `./data/main` | DB·설정·수집 상태가 저장되는 폴더 |
| `OPEN_TOSS_DEMO` | 끔 | `1`이면 가짜 데이터만 넣고 은행에는 접속하지 않음 |
| `OPEN_TOSS_COLLECT` | 켬 | `off`면 서버의 자동 수집을 끔 |
| `OPEN_TOSS_IBK_HEADED` | 끔 | `1`이면 수집 중 Chrome 창을 띄움 |

다른 기기에서 쓰려면 `OPEN_TOSS_HOST=0.0.0.0 npm start`로 켜고 같은 주소(토큰 포함)로 접속합니다. Tailscale 같은 사설망을 권합니다.

## 구조

```
기업은행 수집기 ⇄ SQLite 원장 ⇄ 도구 ⇄ MCP 서버 ⇄ Claude / Codex / 외부 AI
                                      │
                              모바일 웹 앱 (채팅 · 내 자산 · 보드 · 알림)
```

| 폴더 | 내용 |
| --- | --- |
| `src/connectors/ibk-openbank` | 기업은행 개인 오픈뱅킹 수집. 인증서 로그인, 계좌·거래 조회, 마스킹 |
| `src/collect` | 원장 적재, 한 번 실행, 3시간 주기 |
| `src/core` | 저장소와 순수 로직. 분류, 시뮬레이션, 대시보드·알림·목표 |
| `src/agent` | 도구 정의, MCP 서버, Claude·Codex 어댑터 |
| `src/server` | HTTP API, 채팅 실행기, 설정 |
| `web` | React 모바일 웹 앱 |

### 도구

| 묶음 | 도구 |
| --- | --- |
| 조회 | `finance_overview` `describe_data` `query_data`(읽기 전용 SQL) `get_profile` `set_profile` |
| 기록 | `save_accounts` `save_transactions` `save_holdings` `save_loans` `finish_sync` |
| 분류 | `get_pending_classifications` `apply_classifications` `set_transaction_category` `add_category` |
| 시뮬레이션 | `simulate_runway` `simulate_retirement` `simulate_home_purchase` `simulate_goal` |
| 목표 | `save_goal` `list_goals` |
| 대시보드·알림 | `save_dashboard` `list_dashboards` `delete_dashboard` `save_alert` `list_alerts` `delete_alert` |

기록 도구는 사용자가 대화에서 직접 불러 준 숫자만 저장합니다. 수집은 서버가 합니다.

### 자동 분류

거래가 들어오면 "분류 대기"로 두고, 에이전트가 거래마다 후보 분류별 확률을 냅니다. 배정 여부는 서버의 규칙이 정합니다.

- 가장 유력한 분류의 확률이 0.8 이상이면 배정합니다.
- 확률이 같은 가지의 상위·하위에 나뉘면(외식 0.5 + 카페 0.4) 합이 0.8을 넘는 가장 가까운 상위 분류(식비)에 배정합니다.
- 근거가 부족하면 배정하지 않고 분류 대기로 둡니다. 개인 간 이체가 대표적입니다.
- 사용자가 직접 정한 분류는 덮어쓰지 않고, 같은 적요의 다음 거래에 그대로 적용하며 분류 예시로 씁니다.
- 모델에 보내는 적요에서 7자리 이상 숫자열은 가립니다.

### 대시보드와 알림

둘 다 "읽기 전용 SQL 한 문장 + 표시 방법"으로 저장됩니다. 채팅에서 말로 설명하면 에이전트가 SQL을 검증해 만들고, 데이터가 바뀌면 자동으로 갱신됩니다. 알림은 조건이 거짓에서 참으로 바뀌는 순간에만 울립니다.

## 안전장치

- 에이전트는 금융 앱을 조작하지 않고, 송금·주문·가입을 실행하지 않습니다.
- 수집 로그인은 한 실행에 한 번입니다. 추가 인증이나 거부, 화면 계약이 바뀌면 우회하지 않고 그 실행을 실패로 닫습니다.
- 계좌번호 전체, 인증서, 비밀번호, 세션 쿠키는 로그와 DB에 남기지 않습니다. 원장에는 끝 4자리만 둡니다.
- 에이전트의 SQL은 읽기 전용 연결로만 실행됩니다. 외부 MCP는 기본적으로 조회·시뮬레이션만 열려 있습니다.
- 모든 데이터는 `OPEN_TOSS_DATA` 폴더의 SQLite 파일에만 저장됩니다. 대화 내용과 도구 결과(거래 적요 포함)는 사용 중인 AI 구독 제공자에게 전송됩니다.

## 다른 AI에서 쓰기 (MCP)

서버를 켜면 나오는 `외부 AI MCP` 주소를 MCP 커넥터로 추가합니다. 클라우드에서 접속하는 AI는 공개 HTTPS 주소가 필요하므로 Tailscale Funnel이나 cloudflared 터널을 앞에 둡니다. 주소에 토큰이 들어 있으니 비밀로 다루세요. 기본은 읽기 전용이고, 설정에서 기록까지 열 수 있습니다.

## 주의할 점

- 수집은 본인 명의의 공동인증서로, 본인 계좌만 조회합니다. 로그인과 조회가 은행 이용약관에 어떻게 적용되는지는 각자 확인하세요.
- 인증서 비밀번호는 로컬 파일에 평문으로 둡니다. 그 파일과 `ibk-npki` 폴더를 다른 사람과 공유하거나 저장소에 넣지 마세요.
- 구독 로그인은 각 사의 공식 CLI·SDK를 로컬에서 실행하는 방식입니다. 구독 약관이 허용하는 범위는 각자 확인하세요.
- 시뮬레이션은 단순화한 가정에 따른 추정이며 투자·세무·대출 자문이 아닙니다.

## 개발

```bash
npm test
npm run typecheck
npm run dev:web   # 웹 앱 개발 서버 (API는 npm start 또는 npm run demo)
```

MIT License
