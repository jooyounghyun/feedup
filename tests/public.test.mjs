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
ok(terms.includes('mailto:' + EMAIL) && terms.includes('이메일: <a href="mailto:' + EMAIL + '" data-biz="email">'), '약관 사업자 정보·개인정보 보호책임자 이메일');

// 2026-12-18 대표 지시: 확정 사업자 정보, 한곳 관리(data-biz), 통신판매업 번호 임의 기재 금지, 부가세 포함, 무료 체험 없음, 미확정 환불 기준 미게시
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
ok(/무료 체험을 제공하지 않습니다/.test(terms) && !/\[14일/.test(terms), '무료 체험 없음');
ok(!/위약금/.test(terms) && !/일할 계산한 금액을 뺀/.test(terms) && !/960,000/.test(terms), '미확정 환불 기준(위약금·청약철회 제한·일할 공제·예시) 게시 안 함');
ok(/법률 검토/.test(terms) && /관련 법령/.test(terms), '환불은 관련 법령 + 세부 기준 검토 후 게시 안내');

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
