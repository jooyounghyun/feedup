// 사업자·고객센터 정보 한곳 관리.
// - 고정값(사업자등록증 기준)은 여기서만 바꿔요.
// - 고객센터 전화·이메일, 통신판매업 신고번호는 관리자 화면에서 바꿀 수 있어요 (D1 docs: sys/bizinfo).
// - 화면 파일(/, /about, /terms)의 data-biz="키" 요소를 Worker 가 보낼 때 현재 값으로 채워요.
//   화면 파일에도 같은 기본값이 적혀 있어서, JS 를 실행하지 않는 수집기도 정보를 그대로 읽어요.

export const BIZ_FIXED = {
  company: '좋은하루', // 상호
  service: 'Feedup', // 서비스명
  ceo: '현주영', // 대표자
  bizNo: '365-35-01306', // 사업자등록번호
  address: '경기도 용인시 수지구 상현로 142, 1007동 1702호 (상현동, 성복역 아이파크)',
  homepage: 'https://feedup.kr',
  privacyOfficer: '현주영', // 개인정보 보호책임자 (대표)
  pg: 'KG이니시스',
  hosting: 'Cloudflare, Inc.', // 호스팅 서비스 제공자
  mailOrderFiled: '2026년 12월 18일', // 통신판매업 신고 접수일 (번호 발급 전까지 표시)
};
// 관리자가 바꿀 수 있는 값의 기본값
export const BIZ_EDITABLE = { phone: '010-5471-8114', email: 'feedup@feedup.kr', mailOrderNo: '' };

const PHONE = /^0\d{1,2}-\d{3,4}-\d{4}$|^1\d{3}-\d{4}$/;
// 영문·숫자와 . _ % + - 만 (mailto: 주소에 ?·& 로 다른 내용이 붙지 않게)
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
// 예: 제2026-용인수지-1234호, 2026-용인수지-01234
const MAILNO = /^(제\s?)?\d{4}-[가-힣A-Za-z0-9]{2,20}-\d{3,6}(\s?호)?$/;

let cache = null, cacheAt = 0;
const TTL = 60e3;

export async function getBiz(env) {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  let saved = {};
  try {
    const r = env.DB && (await env.DB.prepare("SELECT data FROM docs WHERE col='sys' AND id='bizinfo'").first());
    if (r) saved = JSON.parse(r.data) || {};
  } catch (e) { console.error('bizinfo', e); }
  const v = { ...BIZ_FIXED };
  for (const k of Object.keys(BIZ_EDITABLE)) v[k] = typeof saved[k] === 'string' ? saved[k] : BIZ_EDITABLE[k];
  cache = v; cacheAt = Date.now();
  return v;
}

// 화면에 보이는 글자 (통신판매업: 번호가 없으면 발급 대기 표시만, 번호를 지어내지 않음)
export function bizText(v) {
  return {
    ...v,
    mailOrder: v.mailOrderNo || '발급 대기 중 (' + v.mailOrderFiled + ' 신고 접수)',
  };
}

export async function adminBiz(env, b, J, fail) {
  if (b && b.save) {
    const phone = String(b.phone || '').trim(), email = String(b.email || '').trim(), mailOrderNo = String(b.mailOrderNo || '').trim();
    if (!PHONE.test(phone)) return fail('전화번호 형식을 확인해 주세요. 예: 010-1234-5678');
    if (!EMAIL.test(email)) return fail('이메일 형식을 확인해 주세요.');
    if (mailOrderNo && !MAILNO.test(mailOrderNo)) return fail('통신판매업 신고번호 형식을 확인해 주세요. 예: 제2026-용인수지-0000호 (발급 전에는 비워 두세요)');
    await env.DB.prepare(
      "INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('sys','bizinfo',NULL,NULL,NULL,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data,updated=excluded.updated"
    ).bind(JSON.stringify({ phone, email, mailOrderNo, at: Date.now() }), Date.now()).run();
    cache = null;
  }
  const v = await getBiz(env);
  return J({ fixed: BIZ_FIXED, editable: { phone: v.phone, email: v.email, mailOrderNo: v.mailOrderNo }, defaults: BIZ_EDITABLE });
}

// HTML 응답의 data-biz 요소를 현재 값으로 채워요 (a 태그는 mailto:/tel: 주소도 함께)
export async function fillBiz(res, env) {
  const t = bizText(await getBiz(env));
  const out = new HTMLRewriter().on('[data-biz]', {
    element(el) {
      const k = el.getAttribute('data-biz');
      if (!(k in t) || typeof t[k] !== 'string') return;
      el.setInnerContent(t[k]);
      if (el.tagName === 'a' && k === 'email') el.setAttribute('href', 'mailto:' + t.email);
      if (el.tagName === 'a' && k === 'phone') el.setAttribute('href', 'tel:' + t.phone.replace(/-/g, ''));
    },
  }).transform(res);
  const h = new Headers(out.headers);
  h.set('content-type', 'text/html; charset=utf-8');
  h.set('cache-control', 'no-cache');
  return new Response(out.body, { status: out.status, headers: h });
}
