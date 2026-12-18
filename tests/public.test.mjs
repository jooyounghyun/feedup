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
ok(terms.includes('mailto:' + EMAIL) && terms.includes('이메일: ' + EMAIL), '약관 사업자 정보·개인정보 보호책임자 이메일');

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
