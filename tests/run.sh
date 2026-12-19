#!/usr/bin/env bash
# FeedUp 로컬 테스트 실행기. 매번 새 로컬 D1(가짜)을 만들고, 운영 서버·운영 DB 에는 연결하지 않아요.
#   cd tests && npm install && npm test
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8788}"
CFG=wrangler.test.jsonc
WR="npx --no-install wrangler"

rm -rf .state && mkdir -p .state
echo "▶ 환불 계산 테스트 (서버 없이)"
node refund.test.mjs
echo "▶ 로컬 DB 준비"
$WR d1 execute DB --local --config "$CFG" --persist-to .state/api  --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/race --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/pay  --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/minor --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/trial --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/core --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/pt --file ../schema.sql >/dev/null
$WR d1 execute DB --local --config "$CFG" --persist-to .state/terms --file ../schema.sql >/dev/null

echo "▶ 로컬 서버 시작 (port $PORT)"
if curl -s -o /dev/null "http://localhost:$PORT/"; then echo "port $PORT 이 이미 사용 중이에요. PORT=다른번호 로 실행해 주세요."; exit 1; fi
setsid $WR dev --config "$CFG" --local --persist-to .state/api --port "$PORT" --test-scheduled > .state/dev.log 2>&1 &
DEV=$!
stop_dev() { kill -- -"$DEV" 2>/dev/null || true; }
trap stop_dev EXIT
for i in $(seq 1 60); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 1; done

echo "▶ 공개 정보(서비스 소개·요금·사업자 정보) 테스트"
BASE="http://localhost:$PORT" node public.test.mjs
echo "▶ API 통합 테스트"
BASE="http://localhost:$PORT/api" node api.test.mjs
echo "▶ 예약 작업(cron) 1회 실행"
curl -sf "http://localhost:$PORT/__scheduled?cron=0+5+*+*+*" >/dev/null && echo "cron OK"
stop_dev

echo "▶ 경쟁 상황 테스트"
node race.test.mjs

echo "▶ 포트원 결제 테스트 (가짜 포트원 응답)"
node pay.test.mjs

echo "▶ 만 14세 미만 보호자 동의 테스트 (기존 회원·소급 확인·증빙)"
node minor.test.mjs

echo "▶ 무료 체험 테스트 (중복·동시 시작·연장·종료·유료 전환·성장 지표)"
node trial.test.mjs

echo "▶ 핵심 기능 회귀 테스트 (로그인·레슨·선수 등록·사진·영상·학부모·보호자 동의, 무료 체험 켬 상태)"
node core.test.mjs

echo "▶ PT 핵심 기능 테스트 (트레이너 코드·연결·기록 권한·사진·영상·연결 해제·골프와 같은 체험·요금·인원 규칙·종목별 지표)"
node pt.test.mjs

echo "▶ 약관 정식 시행(버전 변경) 테스트 (재동의·보호자 재확인·자동 삭제 0건)"
node terms.test.mjs
