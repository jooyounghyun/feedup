# 배포 전 백업 · 배포 후 복구 절차 (요금제·아카데미 1차 배포)

> 이 문서는 **절차서**예요. 이 문서를 쓰는 동안 운영 DB·R2·Worker 에는 아무 명령도 실행하지 않았어요.
> 아래 명령은 대표 승인 후 배포 당일에, 운영 Cloudflare 계정에 로그인된 PC 에서 실행해요.

## 0. 이번 배포의 범위

| 항목 | 상태 |
|---|---|
| 요금제 표시 · 신청(관리자 수동 승인) | 제공 |
| 아카데미(생성·참여·프로 최대 4명·담당 변경·대표 화면) | 제공 |
| 유료 운영 스위치 (`sys/billing.enforce`) | **꺼짐 유지** — 문서가 없으면 꺼짐. 켜지 않아요 |
| PG 결제 연동 | **없음** (결제 SDK·결제 URL 없음) |
| AI 분석 | 비활성 유지 |
| DB 스키마 변경 | **없음** (`schema.sql`, `wrangler.jsonc` 은 main 과 동일. 기존 `docs` 테이블에 새 col 값만 추가) |

새로 생기는 col 값: `subs`, `payments`, `academies`, `amember`, `acodes`, `ratelimit`, `verify`, `sys`(billing).
기존 main 코드는 이 col 들을 읽지 않으므로, 코드만 되돌려도 화면·기존 데이터에 영향이 없어요.

## 1. 배포 전 확인 (D-1 ~ 배포 직전)

1. 개발 브랜치 테스트 통과 확인 (운영과 무관한 로컬 가짜 DB)
   ```bash
   cd tests && npm install && npm test
   ```
   기대값: `결과: 통과 120 / 실패 0`, `cron OK`, `경쟁 테스트 결과: 통과 71 / 실패 0`
2. 배포할 커밋 SHA 와 현재 운영 main SHA(되돌릴 지점)를 기록
   ```bash
   git rev-parse origin/main
   ```
3. 현재 운영 Worker 버전 ID 기록 (롤백 대상)
   ```bash
   npx wrangler deployments list
   ```
4. 트래픽이 적은 시간대로 배포 시각 결정 (예: 새벽, cron 05:00 UTC = 14:00 KST 는 피함)

## 2. 운영 D1(feedup-db) 백업

D1 은 두 가지 방법을 **둘 다** 써요.

### 2-1. Time Travel 시점 기록 (즉시 · 필수)

D1 은 항상 시점 복구(Time Travel)를 지원해요. 보관 기간: 유료 플랜 30일, 무료 플랜 7일.
배포 **직전**에 현재 시점 북마크를 받아 기록해 둬요.

```bash
npx wrangler d1 time-travel info feedup-db
```

출력되는 `bookmark` 값과 시각(UTC)을 배포 기록에 적어 둬요.

### 2-2. SQL 파일 내보내기 (보관용 사본)

```bash
npx wrangler d1 export feedup-db --remote --output=feedup-db-YYYYMMDD-HHMM.sql
```

- 내보내는 동안 DB 요청이 잠시 지연될 수 있어 트래픽 적은 시간에 실행해요.
- 파일에는 회원 정보가 들어 있으므로 **GitHub 에 올리지 않아요**. 암호화된 저장소(개인 보관함)에만 보관하고, 보관 기간이 지나면 삭제해요.
- 확인: 파일 크기가 0 이 아니고 `CREATE TABLE` 과 `INSERT INTO docs` 가 들어 있는지 확인.

## 3. 운영 R2(feedup-media) 백업

R2 에는 Time Travel 같은 시점 복구가 없어요. 이번 배포는 R2 를 쓰는 코드를 **바꾸지 않았지만**, 만약을 위해 사본을 받아 둬요.

1. Cloudflare 대시보드 → R2 → API 토큰에서 **feedup-media 읽기 전용** 토큰 발급 (사용 후 삭제)
2. rclone 으로 로컬/별도 저장소에 복사
   ```bash
   rclone copy r2:feedup-media ./feedup-media-YYYYMMDD --checksum
   rclone check r2:feedup-media ./feedup-media-YYYYMMDD --one-way
   ```
3. 사본도 회원 사진·영상이므로 GitHub·공유 드라이브에 올리지 않아요.
4. 작업이 끝나면 읽기 전용 토큰을 삭제해요.

## 4. 배포 (대표 승인 후)

main 에 병합되면 Workers Builds 가 자동으로 운영 배포해요.
개발 브랜치 미리보기 빌드는 꺼져 있어요(개발 브랜치 push 시 빌드 0건 확인).

## 5. 배포 직후 점검 (10분 이내)

| 점검 | 방법 | 기대 결과 |
|---|---|---|
| 첫 화면·로그인 | 운영 주소 접속, 기존 계정 로그인 | 정상 |
| 기존 기능 | 숙제·피드백·연습 기록 1건 확인(조회 위주) | 정상 |
| 요금제 표시 | 코치 계정 → 요금제 카드 | 8개 요금, 신청 버튼 |
| 유료 운영 스위치 | 관리자 화면 → 구독·매출 | **꺼짐** |
| 스위치 값 직접 확인(읽기 전용) | 아래 명령 | 결과 없음 또는 `enforce:false` |
| 결제 | 화면에 결제 버튼·결제창 없음 | 신청만 접수 |
| 오류 로그 | 대시보드 → Workers → feedup → Logs | 5xx 급증 없음 |

```bash
npx wrangler d1 execute feedup-db --remote --command "SELECT data FROM docs WHERE col='sys' AND id='billing'"
```

## 6. 문제 발생 시 복구

### 판단 기준
- 로그인·기존 기능 장애, 5xx 급증 → **6-1 코드 롤백** (데이터는 그대로)
- 데이터가 잘못 바뀌거나 지워짐 → **6-1 후 6-2 데이터 복구** (대표 승인 필수)

### 6-1. Worker 코드 롤백 (1~2분)

```bash
npx wrangler rollback <1-3에서 기록한 버전 ID> --message "요금제 배포 롤백"
```
또는 대시보드 → Workers → feedup → Deployments → 이전 버전 → Rollback.

이어서 main 도 되돌려야 다음 자동 배포에서 문제가 다시 나오지 않아요.
```bash
git revert -m 1 <병합 커밋 SHA>   # 대표 승인 후 main 에 push
```

코드만 되돌리면 새 col 데이터(`subs`, `amember` 등)는 남지만 기존 코드가 읽지 않으므로 무해해요.
담당 변경으로 생긴 연결(`links`)은 기존 형식과 같고 `transferId` 등 필드만 추가돼 있어 기존 코드에서 정상 동작해요.

### 6-2. D1 데이터 복구 (되돌릴 수 없음 · 대표 승인 필수)

Time Travel 복구는 **DB 전체**를 그 시점으로 되돌려요. 그 이후 가입·기록도 사라지므로 마지막 수단이에요.

```bash
# 2-1 에서 기록한 북마크로
npx wrangler d1 time-travel restore feedup-db --bookmark=<북마크>
# 또는 시각으로 (UTC, RFC3339)
npx wrangler d1 time-travel restore feedup-db --timestamp=2026-12-XXT00:00:00Z
```
복구 명령은 되돌리기 직전 상태의 북마크를 출력해요. 이것도 기록해 두면 복구를 다시 취소할 수 있어요.

일부만 복구해야 할 때(권장): 2-2 SQL 사본을 **새 임시 DB** 에 넣고 필요한 행만 비교·복사해요.
```bash
npx wrangler d1 create feedup-restore-tmp
npx wrangler d1 execute feedup-restore-tmp --remote --file=feedup-db-YYYYMMDD-HHMM.sql
```
작업이 끝나면 임시 DB 를 삭제해요(`npx wrangler d1 delete feedup-restore-tmp`).

### 6-3. R2 복구

```bash
rclone copy ./feedup-media-YYYYMMDD r2:feedup-media --checksum   # 쓰기 권한 토큰 필요, 대표 승인 후
```

## 7. 배포 기록 양식

```
배포 일시(KST):
배포 커밋 SHA:            이전 main SHA:
이전 Worker 버전 ID:
D1 북마크 / 시각(UTC):
D1 SQL 사본 위치:          R2 사본 위치:
배포 후 점검 결과:
유료 운영 스위치: 꺼짐 확인 (Y/N)
담당자:
```

---

# 최종 체크리스트: 사업자 정보·PG 심사 준비 배포 (확정 2026-12-18)

> 운영 배포·main 병합은 대표 별도 승인 후. 이 체크리스트 작성 중 운영에는 읽기 확인 외에 아무것도 하지 않았어요.
> 백업 파일(개인정보 포함)은 대표 PC 에만 두고 GitHub·Issue 에 올리지 않아요. Issue 에는 성공 여부·건수·크기만.

## 이번 배포의 범위와 데이터 영향
| 항목 | 내용 |
|---|---|
| DB 스키마 | **변경 없음** |
| 기존 데이터 | **변경 없음**. 배포만으로는 D1·R2 에 아무것도 쓰지 않아요 |
| 새 데이터 | `sys/bizinfo` 1행(관리자가 사업자·고객센터 정보를 저장할 때만), 결제 기록의 공급가액·부가세 필드(결제가 생길 때만) |
| `wrangler.jsonc` | `assets.run_worker_first` 6개 경로만 추가 |
| 결제 | 포트원 설정값 없음 → 결제 꺼짐, `PORTONE_LIVE` 없음 |
| 유료 운영 스위치 | `sys/billing.enforce` 꺼짐 유지 |

## A. 배포 전 (대표 PC, 운영 계정 로그인)
- [ ] **백업 재실행** (마지막 백업 2026-12-17 이후 두 번 배포됨) — 대표 PC 의 읽기 전용 백업 스크립트
  - [ ] D1 Time Travel 북마크 기록 (`npx wrangler d1 time-travel info feedup-db`) — 북마크 값은 Issue 에 올려도 됨(개인정보 아님)
  - [ ] D1 SQL 전체 백업(`wrangler d1 export`) → 로컬 DB 로 복원해 컬렉션 수·행 수 비교, 차이 0
  - [ ] R2 `feedup-media` 사본 → 파일 수·총 크기·내용 해시 일치
  - [ ] 결과 요약(건수·크기·일치 여부)만 Issue #7 에 보고
- [ ] Time Travel 보관 기간 확인 (요금제에 따라 7일 또는 30일 ⚖️ 계정 요금제로 확인) — 배포 후 문제 발견까지 이 기간 안에 복원 가능
- [ ] 롤백 지점 기록: 현재 운영 Worker 버전 ID(`npx wrangler deployments list`), 현재 main SHA (2026-12-18 기준 Worker `686c743a-f83f-4e8d-8e0c-7d0545027c8e`, main `42fa5c8`)
- [ ] 로컬 테스트 전체 통과: 공개 정보 78, API 153, cron OK, 경쟁 71, 결제 70
- [ ] 운영 설정 점검 `npx wrangler deploy --dry-run` 통과 (실제 배포 아님)
- [ ] Cloudflare 변수에 `PORTONE_LIVE` 가 **없는지**, 포트원 비밀값 등록 여부 확인
- [ ] 배포 시각: 이용이 적은 시간, 매일 05:00 UTC(한국 14:00) 예약 작업 시간 피하기

## B. 배포 (대표 승인 후)
- [ ] 검수된 개발 브랜치 커밋만 main 에 병합 → Workers Builds 자동 배포
- [ ] 빌드 성공·새 Worker 버전 ID 기록, 빌드 로그에 `run_worker_first` 경고가 없는지 확인

## C. 배포 직후 확인 (15분 안에)
로그인 없이:
- [ ] `https://feedup.kr/`, `/about`, `/terms` 200, 사업자 정보·고객센터·요금 8종(부가세 포함) 표시
- [ ] `curl -sI https://feedup.kr/` → `content-type: text/html; charset=utf-8`, `cache-control: no-cache` (Worker 가 정보를 채우는 중)
- [ ] `/sw.js`, `/manifest.webmanifest`, `/icons/icon-192.png` 200 / `/api/me` 401 / `/api/pay/webhook` POST 503 (결제 꺼짐)
- [ ] 기존 주소 `https://feedup.hyunjooyoung.workers.dev` 도 같은 결과

대표 확인 (로그인):
- [ ] 기존 계정 로그인, 레슨 기록 열기·저장, 사진·영상 보기
- [ ] 일반 코치 화면에 **결제 버튼 없음**(수동 신청 버튼만)
- [ ] 관리자 페이지: 가입 현황·구독/매출·"사업자·고객센터 정보" 카드 표시 (저장은 필요할 때만)
- [ ] 결과를 Issue #7 에 기록

## D. 롤백 판단 기준 (하나라도 해당하면 즉시 롤백)
- 로그인 실패, 기존 기록이 보이지 않음, 사진·영상 열리지 않음
- 첫 화면·약관이 열리지 않거나 5xx 오류가 반복됨
- 일반 회원에게 결제 버튼이 보이거나 결제가 시도됨
- 유료 운영 스위치가 켜져 있음

## E. 복구 절차
1. **코드 롤백 (우선, 데이터 영향 없음)**: Cloudflare 대시보드 → Workers → feedup → 배포 → 이전 버전으로 롤백, 또는
   ```bash
   npx wrangler rollback 686c743a-f83f-4e8d-8e0c-7d0545027c8e
   ```
2. main 에 되돌리기 커밋(`git revert`) — 다음 자동 배포가 문제 버전을 다시 올리지 않게 (대표 승인)
3. 롤백 후 C 항목의 로그인 없이 확인 가능한 항목 재확인, Issue #7 보고
4. **데이터 복구는 데이터 손상이 확인된 경우에만** (대표 승인): D1 Time Travel 로 A 단계 북마크 시점 복원(그 이후 가입·기록은 사라짐 → 영향 범위 먼저 확인), R2 는 사본에서 해당 파일만 복원
5. `sys/bizinfo` 행은 이전 코드가 읽지 않으므로 롤백 시 지울 필요 없음
