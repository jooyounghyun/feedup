// 환불 계산 단위 테스트 (서버 없이 src/billing.js 의 계산 함수만 확인). 대표 승인 기준 2026-12-18
import { refundQuote, refundVat, splitVat, PLANS, planEnd, addDays } from '../src/billing.js';
let pass = 0, failN = 0; const fails = [];
const ok = (c, m) => { if (c) pass++; else { failN++; fails.push(m); console.log('FAIL', m); } };
const Q = (o) => refundQuote({ reason: 'change', used: true, ...o });
const Y = { amount: 400000, paidDate: '2026-01-01', start: '2026-01-01', end: '2026-12-31' };
const M = { amount: 50000, paidDate: '2026-01-01', start: '2026-01-01', end: '2026-01-31' };

// 1. 결제 후 7일 이내 미사용 → 전액
let r = Q({ ...M, requestDate: '2026-01-05', used: false });
ok(r.mode === 'full' && r.refund === 50000 && r.penalty === 0 && r.usedAmount === 0, '7일 이내 미사용 전액 환불');
r = Q({ ...M, requestDate: '2026-01-08', used: false });
ok(r.mode === 'full' && r.refund === 50000, '결제 7일째(1/1 → 1/8)까지 미사용 전액');
r = Q({ ...M, requestDate: '2026-01-09', used: false });
ok(r.mode === 'change' && r.refund < 50000 && r.penalty > 0, '7일 지나면 미사용이어도 중도 해지 공식');
// 이용 시작 전(연장분)
r = Q({ amount: 50000, paidDate: '2026-01-20', start: '2026-02-01', end: '2026-02-28', requestDate: '2026-01-25' });
ok(r.mode === 'full' && r.refund === 50000 && r.usedDays === 0, '7일 이내 + 이용 시작 전 연장분 = 미사용 전액 (이용 체크와 무관)');
r = Q({ amount: 50000, paidDate: '2026-01-10', start: '2026-02-01', end: '2026-02-28', requestDate: '2026-01-25' });
ok(r.mode === 'change' && r.usedAmount === 0 && r.penalty === 5000 && r.refund === 45000, '7일 이후 시작 전 연장분: 사용 0, 위약금 = 결제금액 10%');

// 2. 7일 이후 고객 변심: 결제금액 − 사용금액 − 잔여 이용금액의 10% (약관 예시와 같은 값)
r = Q({ ...Y, requestDate: '2026-04-10' });
ok(r.totalDays === 365 && r.usedDays === 100 && r.usedAmount === 109589 && r.remaining === 290411 && r.penalty === 29041 && r.refund === 261370, '연간 예시 261,370원 (약관 예시)');
r = Q({ ...M, requestDate: '2026-01-10' });
ok(r.totalDays === 31 && r.usedDays === 10 && r.usedAmount === 16129 && r.remaining === 33871 && r.penalty === 3387 && r.refund === 30484, '월간 예시 30,484원 (약관 예시)');
ok(r.refund === r.amount - r.usedAmount - r.penalty && r.penalty === Math.floor(r.remaining * 0.1), '공식 그대로');
// 연간 이용권을 월간 정상가로 소급하지 않음: 3개월 이용해도 50,000×3 공제가 아니라 일할
r = refundQuote({ reason: 'change', used: true, amount: 400000, paidDate: '2026-01-01', start: '2026-01-01', end: '2026-12-31', requestDate: '2026-03-31' });
ok(r.usedAmount === Math.floor(400000 * 90 / 365) && r.usedAmount !== 150000, '연간 이용권 월간 정상가 소급 없음 (일할)');
// 만료 뒤 요청
r = Q({ ...M, requestDate: '2026-02-15' });
ok(r.refund === 0 && r.usedDays === 31, '이용 기간이 끝난 뒤에는 환불 0');
// 7일 이내 이용 후 변심 → 법정 청약철회 검토 (자동 금액 없음)
r = Q({ ...M, requestDate: '2026-01-05' });
ok(r.mode === 'review' && r.refund === null && r.reference === 50000 - Math.floor(50000 * 5 / 31), '7일 이내 이용 후 변심: 대표 확인 대상, 참고값만');

// 3. 회사 귀책: 위약금 없음
r = refundQuote({ ...Y, reason: 'company', used: true, requestDate: '2026-04-10' });
ok(r.mode === 'company' && r.penalty === 0 && r.refund === 290411, '회사 귀책: 위약금 없이 잔여 이용금액');
r = refundQuote({ ...M, reason: 'company', used: true, requestDate: '2026-01-03' });
ok(r.mode === 'company' && r.refund === 50000 - Math.floor(50000 * 3 / 31), '회사 귀책은 7일 이내 이용이어도 위약금 없음');
r = refundQuote({ ...M, reason: 'company', used: false, requestDate: '2026-01-03' });
ok(r.mode === 'full' && r.refund === 50000, '회사 귀책 + 7일 이내 미사용 = 전액');
// 법정 청약철회
r = refundQuote({ ...Y, reason: 'legal', used: true, requestDate: '2026-04-10' });
ok(r.mode === 'legal' && r.refund === null, '법정 청약철회: 법령 기준, 금액 직접 결정');

// 4. 입력 검사
ok(!!Q({ ...M, requestDate: '2025-12-31' }).error, '결제일 이전 해지 신청일 거부');
ok(!!Q({ ...M, end: '2025-12-01', requestDate: '2026-01-10' }).error, '종료일 < 시작일 거부');
ok(!!refundQuote({ ...M, reason: 'x', requestDate: '2026-01-10' }).error, '사유 없음 거부');
ok(!!Q({ ...M, amount: 0, requestDate: '2026-01-10' }).error && !!Q({ ...M, requestDate: '2026-1-10' }).error, '금액·날짜 형식 거부');

// 5. 부가세 정산: 부가세 포함 최종 결제 금액 기준, 환불 + 남는 매출 = 원래 금액·공급가액·부가세
for (const p of Object.values(PLANS)) {
  const full = refundVat(p.price, p.price), sv = splitVat(p.price);
  ok(full.refundVatAmount === sv.vatAmount && full.refundSupplyAmount === sv.supplyAmount && full.keptAmount === 0, p.id + ' 전액 환불 부가세 = 결제 부가세 (' + sv.vatAmount + ')');
  const per = { start: '2026-03-15', end: planEnd('2026-03-15', p.months) };
  let bad = 0;
  for (let d = 0; d <= 400; d += 7) {
    const q = refundQuote({ reason: 'change', used: true, amount: p.price, paidDate: '2026-03-15', start: per.start, end: per.end, requestDate: addDays('2026-03-15', d) });
    if (q.refund == null) continue;
    const kept = splitVat(q.keptAmount);
    if (q.refund < 0 || q.refund > p.price || q.refundVatAmount + q.keptVatAmount !== sv.vatAmount || q.refundSupplyAmount + q.keptSupplyAmount !== sv.supplyAmount ||
      q.refundVatAmount + q.refundSupplyAmount !== q.refund || kept.vatAmount !== q.keptVatAmount) bad++;
  }
  ok(bad === 0, p.id + ' 부분 환불 부가세 합계 일치 (기간 전체)');
}
r = refundVat(400000, 261370);
ok(r.refundVatAmount === 23761 && r.keptVatAmount === 12603 && r.refundVatAmount + r.keptVatAmount === 36364, '부분 환불 부가세 예시 (23,761 + 12,603 = 36,364)');

console.log(`\n환불 계산 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
if (failN) { console.log(fails.join('\n')); process.exit(1); }
