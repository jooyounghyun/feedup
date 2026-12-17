# FeedUp 테스트

로컬 가짜 D1·R2(wrangler `--local`)로만 실행해요. **운영 서버·운영 DB·운영 R2 에는 연결하지 않아요.**

```bash
cd tests
npm install     # wrangler(로컬 실행용)만 설치
npm test        # = bash run.sh
```

`run.sh` 는 매번 `tests/.state/` 를 지우고 `../schema.sql` 로 새 로컬 DB 를 만든 뒤 아래를 순서대로 실행해요.

| 파일 | 내용 | 기대 결과 |
|---|---|---|
| `api.test.mjs` | API 통합 테스트 (로컬 `wrangler dev` 에 HTTP 요청). 0) 배포 기본값(유료 스위치 꺼짐·요금제 8개·PG 없음) 1) 로그인 시도 제한 2) 코치 요금제 3) 아카데미 4) 관리자 5) 보안 6) 동시 요청 7) 개인 선수 무료 | 통과 120 / 실패 0 |
| (cron) | `/__scheduled` 로 매일 예약 작업 1회 실행 | `cron OK` |
| `race.test.mjs` | 담당 변경·연결 해제 경쟁 상황 (S1~S12). 실제 로컬 D1 에 붙어 요청 사이에 다른 요청을 끼워 넣어 순서를 확정적으로 재현 | 통과 71 / 실패 0 |
| `pay.test.mjs` | 포트원 결제 연동. 포트원 서버는 가짜 응답(fetch 가로채기), 설정 비밀값은 실행마다 무작위 | 통과 45 / 실패 0 |

- 테스트 계정 비밀번호는 실행할 때마다 무작위로 만들어요(`crypto.randomUUID()`). 저장소에 비밀번호·토큰이 없어요.
- 이메일은 모두 가짜 도메인(`*.local`)이에요. 개인정보·운영 데이터가 없어요.
- `wrangler.test.jsonc` 의 DB ID 는 `00000000-…` 가짜 값이고 `--local` 로만 써요.
- 포트 8788 이 사용 중이면 `PORT=8790 npm test`.
- 다른 버전 코드로 경쟁 테스트만 돌리기: `SRC=/경로/src node race.test.mjs` (먼저 `.state/race` 에 schema 적용 필요).

## 경쟁 테스트 S10~S12 (배포 전 검증)

`transfer()` 는 `DB.batch([INSERT 새 연결, DELETE 기존 연결])` 를 한 트랜잭션으로 실행해요.
INSERT 만 반영되고 DELETE 가 0건이면, 이번 요청의 `transferId` 가 붙은 새 연결만 지우고 409 를 돌려줘요.

- **S10** 실제 D1 문장을 한 문장씩 나눠 실행: INSERT 성공 → 기존 연결 변경 → DELETE 0건. 새 연결만 정리, 기존 연결·다른 선수 연결·기록 유지 확인
- **S11** INSERT 후 같은 자리가 다른 요청의 연결(다른 transferId)로 바뀐 경우, 정리 단계가 남의 연결을 지우지 않음 확인
- **S12** 실제 로컬 D1 batch 가 뒤 문장 실패 시 앞 INSERT 까지 되돌리는지(원자성) 확인

정리 코드를 빼면 S10 이 실패(활성 연결 2개)하는 것을 확인했어요.
