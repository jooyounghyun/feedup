// 비로그인 공개 정보 점검 (결제대행사 심사용): 서비스 소개·요금 8종·사업자 정보·고객센터 이메일·정책 링크.
// 화면 파일을 직접 읽어요. 서버·DB 에 연결하지 않아요. BASE 가 있으면 로컬 서버 응답 헤더도 확인해요.
import { readFileSync } from 'node:fs';
import { PLANS } from '../src/billing.js';

let pass = 0, failN = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓ ' + m); } else { failN++; console.log('  ✗ ' + m); } };
const read = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const won = (n) => n.toLocaleString('en-US') + '원';
const EMAIL = 'feedup@feedup.kr';
const ids = Object.keys(PLANS);

const about = read('about.html'), index = read('index.html'), terms = read('terms.html');
// index.html 에서 스크립트를 뺀 정적 HTML (JS 를 실행하지 않는 수집기가 보는 내용)
const staticIndex = index.replace(/<script[\s\S]*?<\/script>/g, '');

ok(ids.length === 8, 'PLANS 8종');
for (const [name, html] of [['about.html', about], ['index.html (정적)', staticIndex]]) {
  for (const id of ids) {
    const p = PLANS[id];
    const m = html.match(new RegExp('data-plan="' + id + '"[^>]*>([\\s\\S]*?)</(tr|li)>'));
    const row = m ? m[1] : '';
    ok(row.includes(won(p.price)) && row.includes(p.players + '명') && row.includes(p.months === 12 ? '연간' : '월간'),
      name + ' ' + id + ' 가격·인원·기간 표시 = ' + won(p.price));
  }
  ok(html.includes('mailto:' + EMAIL), name + ' 고객센터 이메일 ' + EMAIL);
  for (const a of ['/terms#terms', '/terms#paid', '/terms#privacy']) ok(html.includes('href="' + a + '"'), name + ' 정책 링크 ' + a);
  ok(/사업자등록번호/.test(html) && /통신판매업/.test(html) && /대표자/.test(html), name + ' 사업자 정보 항목');
  ok(/자동 갱신/.test(html) && /1회 결제/.test(html), name + ' 결제 방식(기간마다 1회, 자동 갱신 없음) 안내');
}
ok(/대표 포함 프로 최대 4명/.test(about) && /대표 포함 프로 최대 4명/.test(staticIndex), '아카데미 프로 인원 안내');
ok(/<meta name="description"/.test(index) && /<meta name="description"/.test(about), '검색·점검용 설명(meta description)');
ok(staticIndex.includes('id="pubinfo"') && index.includes("classList.toggle('authed'"), '비로그인 공개 영역 + 로그인 후 숨김');
ok(staticIndex.includes('href="/about"'), '첫 화면에서 서비스 소개 링크');

// 약관: 실제 결제 방식과 맞는지
ok(!/자동 갱신·결제됩니다|정기결제로 제공/.test(terms), '약관에 자동 갱신·정기결제 문구 없음 (실제는 기간마다 1회 결제)');
ok(/KG이니시스/.test(terms) && !/\[결제대행사명\]/.test(terms), '약관·처리방침 결제대행사 = KG이니시스');
ok(/휴대전화번호/.test(terms), '처리방침에 결제창 전달 항목(휴대전화번호) 기재');
// 2026-12-19 대표 결정: 골프·PT 동시 출시, 현재 결제는 신청 후 계좌이체, 카드는 PG 심사 후. AI·국외 이전·접속 기록은 실제 운영과 일치
ok(/골프/.test(about) && /PT\(퍼스널 트레이닝\)/.test(about) && /href="\/pt"/.test(about) && /골프 코치 · PT 트레이너 공통/.test(about), '서비스 소개: 골프·PT 함께 소개, 같은 요금');
ok(/이용권 신청 → 관리자 확인 → 계좌이체/.test(about) && /결제대행사\(PG\) 심사가 끝난 뒤 제공할 예정/.test(about) && !/결제 수단: 신용카드/.test(about), '서비스 소개: 현재 결제 방법 = 신청 후 계좌이체, 카드는 PG 심사 후');
ok(/입금\(계좌이체\)하는 방식/.test(terms) && /결제대행사 심사가 끝난 뒤 제공/.test(terms) && !/신용카드로 합니다/.test(terms), '유료 약관: 현재 계좌이체, 카드는 심사 후');
ok(!/Anthropic/.test(terms) && !/AI 정리 요청 시/.test(terms) && /외부 AI 사업자에게 개인정보 처리를 위탁하거나 개인정보를 이전하지 않습니다/.test(terms), '처리방침: 현재 외부 AI 위탁·국외 이전 없음');
ok(!/통신비밀보호법/.test(terms) && /원래 값으로 저장하지 않습니다/.test(terms) && !/접속 기록을 보관합니다/.test(terms), '처리방침: 접속 IP·기록 문구가 실제와 일치 (3개월 보관 주장 없음)');
ok(/PT: 운동 기록, 식단/.test(terms) && /선택\(PT 건강정보\)<\/td>\s*<td>통증·컨디션 기록/.test(terms) && /건강정보 기능을 처음 이용할 때 별도 동의/.test(terms), '처리방침: PT 기록 항목 + 건강정보는 선택·최초 이용 시 별도 동의');
ok(/회원이 항목\(통증·컨디션, 인바디, 비포·애프터 사진\)별로 공유에 동의한 경우에만/.test(terms) && /열람 기록은 1년간 보관/.test(terms) && /건강정보 처리에 대한 동의를 따로 확인/.test(terms), '처리방침: 건강정보 공유 범위·접근기록 보관·만 14세 미만 법정대리인 확인');
ok(terms.includes('mailto:' + EMAIL) && terms.includes('이메일: <a href="mailto:' + EMAIL + '" data-biz="email">'), '약관 사업자 정보·개인정보 보호책임자 이메일');

// 2026-12-18 대표 지시: 확정 사업자 정보, 한곳 관리(data-biz), 통신판매업 번호 임의 기재 금지, 부가세 포함, 무료 체험 없음
const BIZ = { company: '좋은하루', service: 'Feedup', ceo: '현주영', bizNo: '365-35-01306', address: '경기도 용인시 수지구 상현로 142, 1007동 1702호 (상현동, 성복역 아이파크)', phone: '010-5471-8114', email: 'feedup@feedup.kr', mailOrder: '발급 대기 중 (2026년 12월 18일 신고 접수)' };
const { BIZ_FIXED, BIZ_EDITABLE, bizText } = await import('../src/biz.js');
const T = bizText({ ...BIZ_FIXED, ...BIZ_EDITABLE });
ok(Object.entries(BIZ).every(([k, v]) => T[k] === v), 'src/biz.js 값 = 확정 사업자 정보');
for (const [name, html] of [['about.html', about], ['index.html (정적)', staticIndex], ['terms.html', terms]]) {
  for (const [k, v] of Object.entries(BIZ)) ok(new RegExp('data-biz="' + k + '"[^>]*>' + v.replace(/[()]/g, '\\$&') + '<').test(html), name + ' ' + k + ' = ' + v + ' (data-biz 로 한곳 관리)');
  ok(!/통신판매업 신고번호:? ?(<\/th><td>)?[0-9제]/.test(html), name + ' 통신판매업 신고번호 임의 기재 없음');
}
ok(/data-biz="privacyOfficer">현주영</.test(terms) && /연락처: <a href="tel:01054718114" data-biz="phone">/.test(terms), '개인정보 보호책임자 성명·연락처');
ok(index.includes("function bizv(k)") && !index.includes('대표자 [ ]'), '앱 내 정보 화면도 같은 값 사용 (빈칸 없음)');
ok(/부가가치세(\(10%\))? 포함/.test(about) && /부가세 포함/.test(staticIndex) && /부가가치세 10% 포함/.test(terms) && /가격\(부가세 포함\)/.test(about), '가격 부가세 포함 표시');
ok(/부가세를 별도로 청구하지 않습니다/.test(about) && /부가가치세를 별도로 청구하지 않음/.test(terms), '부가세 별도 청구 없음 (대표 승인 2026-12-18)');
const paid0 = (t) => t.slice(t.indexOf('id="paid"'), t.indexOf('id="privacy"'));
// 2026-12-19 대표 지시: 무료 체험 도입 (30일·선수 20명·아카데미 프로 4명·카드 없음·자동 결제/전환 없음·최초 1회·시작일 기준·기록 유지)
ok(!/무료 체험(은|을) 제공하지 않습니다/.test(terms + about) && !/\[14일/.test(terms), '무료 체험 없음 문구 삭제');
{
  const t4 = paid0(terms).slice(paid0(terms).indexOf('제4조 (무료 체험)'), paid0(terms).indexOf('<strong>제5조'));
  const tr = about.slice(about.indexOf('id="trial"'), about.indexOf('id="pay"'));
  for (const [nm, x] of [['약관 제4조', t4], ['서비스 소개', tr]]) {
    ok(/체험 시작일부터 30일/.test(x) && /선수(·회원)? 20명/.test(x) && /프로 4명/.test(x), nm + ': 기본 조건 30일·20명·프로 4명');
    ok(/카드 등록/.test(x) && /자동(으로)? ?(결제|유료)/.test(x), nm + ': 카드 등록 없음·자동 결제/전환 없음');
    ok(/가입일이 아니라 체험을 시작한 날부터/.test(x) && /최초 1회/.test(x), nm + ': 시작일 기준·최초 1회');
    ok(/기록은 그대로/.test(x) && /열람/.test(x), nm + ': 종료 후 기록 유지·열람');
  }
  ok(/제17조 및 같은 법 시행령 제21조의2/.test(t4) && /청약철회와 환불\(제5조·제6조\)을 제한하지 않습니다/.test(t4), '약관 제4조: 전자상거래법 제17조·시행령 제21조의2, 청약철회 제한 없음');
  ok(/이미 시작한 체험의 기간을 줄이지 않습니다/.test(t4) && /남은 체험 기간은 종료/.test(t4) && /안내 확인 기록/.test(t4), '약관 제4조: 조건 변경 시 기존 체험 단축 없음·결제 시 체험 종료·기록 보관');
  ok(/function trialBox/.test(index) && /function trialSignupNote/.test(index) && /data-act="trialstart"/.test(index) && /남은 체험 기간은 끝나요/.test(index), '앱: 체험 안내·가입 화면·결제 전 안내');
}
// 2026-12-19 대표 결정: 만 14세 미만 법정대리인 동의 (이메일 회신 확인, 신규 가입 5일 기한, 거부·미확인 시 취소·파기, 기존 회원 일괄 자동 삭제 없음, 시행 시점 기준 기존·신규 구분)
{
  const pv = terms.slice(terms.indexOf('제6조 (만 14세 미만'), terms.indexOf('제7조 (정보주체'));
  ok(!/법률 검토 후 확정/.test(terms) && pv.length > 100, '처리방침: [법률 검토 후 확정] 문구 제거');
  ok(/이메일로 동의 안내를 보내고 법정대리인의 회신으로 동의 여부를 확인/.test(pv), '처리방침: 보호자 이메일 회신 확인 방식');
  ok(/동의 확인 기한은 개인정보를 수집한 날\(가입 신청일\)부터 5일/.test(pv) && /동의가 확인되면 정상적으로 이용/.test(pv), '처리방침: 수집일부터 5일, 확인 후 정상 이용');
  ok(/거부하거나 기한 안에 동의가 확인되지 않으면 가입 신청을 취소/.test(pv) && /복구할 수 없는 방법으로 파기/.test(pv), '처리방침: 신규 가입 거부·미확인 시 가입 취소·파기');
  // 2026-12-19 적용 대상 변경: 시행 전 가입 = 기존 회원, 권한·기록 유지, 기한·자동 취소 미적용, 재로그인·재동의해도 신규 아님
  ok(/시행되기 전에 가입한 만 14세 미만 회원\(기존 회원\)은 가입 시점을 기준으로 구분/.test(pv) && /다시 로그인하거나 약관에 다시 동의해도 신규 가입으로 보지 않습니다/.test(pv), '처리방침: 시행 시점 기준 기존·신규 구분, 재로그인·재동의해도 기존 회원');
  ok(/기록과 이용 권한은 이 방식의 시행으로 바뀌지 않으며/.test(pv) && /확인 기한과 제4항의 가입 취소·파기는 기존 회원에게 적용하지 않습니다/.test(pv) && /별도로 관리/.test(pv), '처리방침: 기존 회원 권한 유지·기한·자동 취소 미적용·별도 관리');
  ok(/시행된 뒤 새로 가입하는 만 14세 미만/.test(pv), '처리방침: 신규 가입부터 적용');
  // 최종 보완 지시: 명시적 거부 기존 회원 작성·수정 제한·조회·탈퇴 유지·확인 시 재개, 미확인 기존 회원은 새 처리만 동의 확인 후
  ok(/명시적으로 동의를 거부한 경우에는 법정대리인 정보를 파기하고, 동의가 확인될 때까지 새 기록 작성·수정을 제한/.test(pv) && /기존 기록의 열람과 탈퇴는 할 수 있습니다/.test(pv) && /동의가 확인되면 정상 이용이 재개/.test(pv), '처리방침: 기존 회원 명시적 거부 시 작성·수정 제한·열람·탈퇴 유지·확인 시 재개');
  ok(/동의 범위에 없던 새로운 처리\(유료 이용 신청·결제, 무료 체험 시작, 앱 알림 새로 켜기\)를 동의 확인 후에 이용/.test(pv) && /일괄 자동 삭제하지 않습니다/.test(pv), '처리방침: 미확인 기존 회원 새 처리 제한·일괄 삭제 없음');
  ok(/기존 회원은 확인 전에도 지금처럼 이용할 수 있고/.test(index), '재동의 화면: 기존 회원 안내');
  ok(/일괄 자동 삭제하지 않습니다/.test(pv) && /보유 근거가 없는 개인정보는 관련 법령에 따라 처리/.test(pv), '처리방침: 기존 회원 소급 확인·일괄 자동 삭제 없음');
  ok(/5일 안에 확인되지 않거나 보호자가 동의하지 않으면 가입 신청이 취소/.test(index), '가입 화면: 5일 기한 안내');
}
// 2026-12-18 대표 승인 환불 기준: 약관·서비스 소개·결제 전 안내에 같은 기준
const paid = terms.slice(terms.indexOf('id="paid"'), terms.indexOf('id="privacy"'));
ok(/관련 법령에 따른 청약철회에 해당하는 경우[^<]*관련 법령에서 정한 바에 따라 환불/.test(paid), '약관: 법정 청약철회는 법령에 따라');
ok(/결제일로부터 7일 이내[^<]*이용하지 않은 경우, 결제 금액 전액을 환불/.test(paid), '약관: 7일 이내 미사용 전액 환불');
ok(paid.includes('환불액 = 결제금액 − 사용금액 − 잔여 이용금액의 10%') && /7일이 지난 뒤 구매자의 단순 변심/.test(paid), '약관: 7일 이후 변심 중도 해지 공식');
ok(/실제 결제 금액과 전체 이용 기간 일수를 기준으로 일할/.test(paid) && /월간 이용권의 정상가격으로 소급하여 계산하지 않습니다/.test(paid), '약관: 일할 계산·연간 월간가 소급 없음');
ok(/회사의 귀책 사유[^<]*10%를 공제하지 않으며, 관련 법령에 따른 환불 및 배상 기준/.test(paid), '약관: 회사 귀책 위약금 없음');
ok(/부가가치세를 포함한 최종 결제 금액을 기준/.test(paid) && /소비자분쟁해결기준」, 계속거래에 관한 법령[^<]*유리한 경우에는 관련 법령을 따릅니다/.test(paid), '약관: 부가세 포함 기준·법령 우선');
ok(/261,370원/.test(paid) && /30,484원/.test(paid), '약관: 계산 예시 (환불 계산 함수와 같은 값, refund.test.mjs)');
ok(!/법률 검토 후 게시/.test(terms + about), '"세부 환불 기준은 법률 검토 후 게시" 문구 제거');
ok(/7일 이내에 이용하지 않았다면 전액 환불/.test(about) && about.includes('결제금액 − 사용금액 − 잔여 이용금액의 10%') && /월간 가격으로 소급 계산하지 않음/.test(about) && /회사 귀책 사유로 해지하면 잔여 이용금액의 10%를 공제하지 않고/.test(about), '서비스 소개: 같은 환불 기준');
ok(/const REFUND_NOTE='환불: 결제 후 7일 이내 미사용 시 전액, 7일 이후 중도 해지 시 결제금액에서 사용금액\(일할\)과 남은 금액의 10%를 빼고/.test(index) && /\+REFUND_NOTE\+' <a href="\/terms#paid"/.test(index) && /실제 출금 없음\)':''\)\+[^\n]*남은 체험 기간은 끝나요[^\n]*\+' '\+REFUND_NOTE/.test(index), '결제 전 안내(요금 화면·결제 확인 창)에 환불 기준');

// 약관 동의 버전은 서버·골프 앱·PT 앱 세 곳이 같아야 함 (다르면 동의해도 동의 창이 계속 뜨는 장애)
{
  const v = (f, re) => (readFileSync(new URL('../' + f, import.meta.url), 'utf8').match(re) || [])[1];
  const sv = v('src/api.js', /const TERMS_VERSION = '([^']+)'/), gv = v('public/index.html', /const TERMS_VERSION='([^']+)'/), pv = v('src/pt.html', /const TERMS_VERSION='([^']+)'/);
  ok(sv && sv === gv && sv === pv, '약관 동의 버전 세 곳 일치 (' + [sv, gv, pv].join(' / ') + ')');
}

// 미확정 항목 (대표 확정 전까지 [ ] 로 남겨 둠) — 개수만 보고, STRICT=1 이면 실패 처리
const holes = (s) => s.replace(/<style[\s\S]*?<\/style>/g, '').match(/\[(?: |[^\]<>\n]*○[^\]<>\n]*|[0-9,]+|[^\]<>\n]*\/[^\]<>\n]*)\]/g) || [];
const left = { 'about.html': holes(about).length, 'index.html': holes(staticIndex).length, 'terms.html': holes(terms).length };
console.log('  · 미확정 [ ] 항목 수:', JSON.stringify(left));
if (process.env.STRICT === '1') ok(Object.values(left).every((n) => n === 0), '미확정 항목 없음 (STRICT)');

if (process.env.BASE) {
  for (const p of ['/', '/about', '/terms', '/academy']) {
    const r = await fetch(process.env.BASE + p);
    const ct = r.headers.get('content-type') || '';
    ok(r.status === 200 && /charset=utf-8/i.test(ct), 'GET ' + p + ' 200, ' + ct);
  }
  const t = await (await fetch(process.env.BASE + '/about')).text();
  ok(t.includes(EMAIL) && t.includes(won(PLANS.a40y.price)), 'GET /about 내용 (로그인 없이)');
}

console.log(`\n공개 정보 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
process.exit(failN ? 1 : 0);
