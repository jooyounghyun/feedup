// 포트원 결제 연동 테스트. 포트원 서버는 이 파일 안의 가짜 응답으로 대신해요(실제 포트원·운영 DB 에 연결하지 않음).
// 설정값(상점 ID·API 비밀·웹훅 비밀)도 실행할 때마다 무작위로 만들어요.
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest } = await import(pathToFileURL(SRC + '/api.js').href);
const { PLANS, planEnd, addDays, kstDay } = await import(pathToFileURL(SRC + '/billing.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/pay/v3' } });

const rnd = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('hex');
const PW = 'pw-' + crypto.randomUUID();
const RUN = Date.now().toString(36);
const WH_RAW = crypto.getRandomValues(new Uint8Array(24));
const CFG = {
  PORTONE_STORE_ID: 'store-' + rnd(4), PORTONE_CHANNEL_KEY: 'channel-key-' + rnd(4),
  PORTONE_API_SECRET: rnd(16), PORTONE_WEBHOOK_SECRET: 'whsec_' + Buffer.from(WH_RAW).toString('base64'),
};
let hookBatch = null;
const DB = {
  prepare: (sql) => env.DB.prepare(sql),
  async batch(stmts) { if (hookBatch) { const f = hookBatch; hookBatch = null; await f(); } return env.DB.batch(stmts); },
};
const ADMINS = 'admin@test.local,admin2@test.local';
let E = { DB, MEDIA: env.MEDIA, ADMIN_EMAILS: ADMINS, ...CFG };

/* ----- 가짜 포트원 서버 (fetch 가로채기) ----- */
const PG = new Map(); // paymentId → 결제 건
let pgCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (u.host !== 'api.portone.io') return realFetch(input, init);
  pgCalls++;
  const auth = (init.headers && (init.headers.Authorization || init.headers.authorization)) || '';
  if (auth !== 'PortOne ' + CFG.PORTONE_API_SECRET) return new Response(JSON.stringify({ type: 'UNAUTHORIZED' }), { status: 401 });
  const m = u.pathname.match(/^\/payments\/([^/]+)$/);
  if (!m || u.searchParams.get('storeId') !== CFG.PORTONE_STORE_ID) return new Response('{}', { status: 400 });
  const p = PG.get(decodeURIComponent(m[1]));
  return p ? new Response(JSON.stringify(p), { status: 200 }) : new Response(JSON.stringify({ type: 'PAYMENT_NOT_FOUND' }), { status: 404 });
};
const paid = (id, amount, over = {}) => PG.set(id, {
  status: 'PAID', id, transactionId: 'tx' + rnd(6), merchantId: 'm', storeId: CFG.PORTONE_STORE_ID,
  channel: { type: 'TEST', pgProvider: 'TOSSPAYMENTS', pgMerchantId: 'tosstest' }, orderName: 'x',
  amount: { total: amount, taxFree: 0, discount: 0, paid: amount, cancelled: 0, cancelledTaxFree: 0 }, currency: 'KRW',
  paidAt: new Date().toISOString(), ...over,
});

/* ----- 웹훅 서명 (Standard Webhooks) ----- */
async function signed(body, tsOff = 0, secretRaw = WH_RAW) {
  const id = 'msg_' + rnd(6), ts = String(Math.floor(Date.now() / 1000) + tsOff);
  const key = await crypto.subtle.importKey('raw', secretRaw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id + '.' + ts + '.' + body))).toString('base64');
  return { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': 'v1,' + sig };
}
async function hook(type, paymentId, opt = {}) {
  const body = JSON.stringify({ type, timestamp: new Date().toISOString(), data: { paymentId, storeId: opt.storeId || CFG.PORTONE_STORE_ID, transactionId: 'tx' } });
  const h = new Headers({ 'content-type': 'application/json', ...(opt.headers || (await signed(body, opt.tsOff || 0, opt.secret))) });
  const r = await onRequest({ request: new Request('https://feedup.test/api/pay/webhook', { method: 'POST', headers: h, body }), env: E, params: { path: ['pay', 'webhook'] } });
  return { s: r.status, j: await r.json().catch(() => ({})) };
}

let pass = 0, failN = 0;
const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1;
async function call(sess, path, body, method) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip });
  if (body) h.set('content-type', 'application/json');
  if (sess.cookie) h.set('cookie', sess.cookie);
  const req = new Request('https://feedup.test/api' + path, { method: method || (body ? 'POST' : 'GET'), headers: h, body: body ? JSON.stringify(body) : undefined });
  const r = await onRequest({ request: req, env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
async function user(name, email) {
  const s = { ip: '10.60.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250) };
  const r = await call(s, '/auth/signup', { email: email || name.toLowerCase() + ipn + RUN + '@pay.local', password: PW, name, space: 'academy', agree: { terms: 1, privacy: 1, overseas: 1, age: '14+' } });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me; await call(s, '/code', { sport: 'golf' }); return s;
}
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const sub = async (subject) => { const r = await q("SELECT data FROM docs WHERE col='subs' AND id=?", subject); return r[0] ? JSON.parse(r[0].data) : null; };
const payRows = async (subject) => q("SELECT id, data FROM docs WHERE col='payments' AND json_extract(data,'$.subject')=?", subject);
const today = kstDay();

const PH = '010-1234-5678'; // KG이니시스 결제창용 테스트 번호 (가짜)
const admin = await user('Admin', 'admin@test.local');
const admin2 = await user('Admin2', 'admin2@test.local');
const coach = await user('Coach');

/* P1. 설정이 없으면 결제 기능 꺼짐 (지금 운영 상태) */
{
  const save = E; E = { DB, MEDIA: env.MEDIA, ADMIN_EMAILS: ADMINS };
  const c = await call(admin, '/pay/config');
  ok(c.s === 200 && c.j.enabled === false, 'P1 no PortOne settings → payment disabled even for admin');
  ok((await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' })).s === 403, 'P1 prepare blocked without settings');
  const w = await hook('Transaction.Paid', 'fuxxxxxxxx');
  ok(w.s === 503, 'P1 webhook refused without secret (' + w.s + ')');
  E = save;
}
/* P2. 테스트 모드: 관리자에게만 결제 버튼 */
{
  const a = await call(admin, '/pay/config'), c = await call(coach, '/pay/config');
  ok(a.j.enabled === true && a.j.test === true, 'P2 admin sees test payment');
  ok(c.j.enabled === false, 'P2 normal coach does not see payment in test mode');
  ok((await call(coach, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' })).s === 403, 'P2 normal coach cannot prepare in test mode');
}
/* P3~P7. 개인 코치 요금제 결제 → 즉시 활성, 중복 없음, 연장 */
const S1 = 'c_' + admin.me;
let first;
{
  const pr = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m', totalAmount: 1, amount: 1 });
  first = pr.j.paymentId;
  ok(pr.s === 200 && pr.j.totalAmount === 50000 && pr.j.currency === 'KRW' && pr.j.storeId === CFG.PORTONE_STORE_ID && /^fu[a-z0-9]+$/.test(first), 'P3 server sets amount 50,000 (client amount ignored)');
  ok(!JSON.stringify(pr.j).includes(CFG.PORTONE_API_SECRET), 'P3 API secret never sent to browser');
  ok((await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'zzz' })).s === 400, 'P3 unknown plan rejected');
  ok((await call(admin, '/pay/prepare', { phone: PH, plan: 'c20m' })).s === 400, 'P31 pre-payment notice agreement required');
  const od = JSON.parse((await q("SELECT data FROM docs WHERE col='orders' AND id=?", first))[0].data);
  ok(od.notice && od.notice.agreed === true && /^2026-12-pay/.test(od.notice.version) && od.notice.at > 0, 'P31 order keeps pre-payment notice record');
  ok((await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'a20m' })).s === 403, 'P3 academy plan needs academy owner');
  ok((await call(admin, '/pay/prepare', { agree: true, plan: 'c20m' })).s === 400, 'P23 phone number required (KG Inicis)');
  ok((await call(admin, '/pay/prepare', { agree: true, phone: '02-123-4567', plan: 'c20m' })).s === 400, 'P23 non-mobile phone rejected');
  const cu = pr.j.customer || {};
  ok(cu.phoneNumber === '01012345678' && cu.fullName === 'Admin' && cu.email === 'admin@test.local' && cu.customerId === admin.me, 'P23 customer name·email·phone passed to payment window');
  ok((await q("SELECT id FROM docs WHERE data LIKE '%01012345678%'")).length === 0, 'P23 phone number not stored on server');

  const c0 = await call(admin, '/pay/complete', { paymentId: first });
  ok(c0.s === 404 && !(await sub(S1)), 'P4 complete before payment → not found, no subscription');

  paid(first, 50000);
  const c1 = await call(admin, '/pay/complete', { paymentId: first });
  const s1 = await sub(S1);
  ok(c1.s === 200 && c1.j.state === 'paid' && c1.j.sub && c1.j.sub.ok, 'P5 paid → subscription active immediately');
  ok(s1 && s1.plan === 'c20m' && s1.start === today && s1.end === planEnd(today, 1), 'P5 period today ~ +1 month (' + (s1 && s1.start + '~' + s1.end) + ')');
  const rows = await payRows(S1);
  ok(rows.length === 1 && JSON.parse(rows[0].data).test === true && JSON.parse(rows[0].data).method === 'portone', 'P5 one test payment record');
  const ab = await call(admin, '/admin/billing');
  ok(ab.s === 200 && ab.j.totals && ab.j.totals.paidTotal === 0, 'P5 test payment excluded from revenue (' + (ab.j.totals && ab.j.totals.paidTotal) + ')');
  const st = (await call(admin, '/state')).j;
  ok(st.billing && st.billing.enforce === false, 'P5 enforce stays OFF after payment');

  const c2 = await call(admin, '/pay/complete', { paymentId: first });
  const w2 = await hook('Transaction.Paid', first);
  ok(c2.s === 200 && w2.s === 200 && (await payRows(S1)).length === 1 && (await sub(S1)).end === s1.end, 'P6 repeated complete + webhook → applied once');

  // P7 남은 기간이 있을 때 연장: 시작일 유지, 만료일만 뒤로 (이용 끊김 없음)
  const pr2 = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c40y' });
  paid(pr2.j.paymentId, 500000);
  const c3 = await call(admin, '/pay/complete', { paymentId: pr2.j.paymentId });
  const s2 = await sub(S1);
  ok(c3.s === 200 && c3.j.sub.ok && s2.plan === 'c40y' && s2.start === today && s2.end === planEnd(addDays(s1.end, 1), 12), 'P7 renewal extends end, keeps access (' + s2.start + '~' + s2.end + ')');
}
/* P8~P10. 금액·채널·상점 불일치 → 적용 안 함 */
{
  const before = JSON.stringify(await sub(S1));
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 100);
  const r = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  ok(r.s === 409 && JSON.stringify(await sub(S1)) === before, 'P8 amount mismatch → rejected, subscription unchanged');
  const o = await q("SELECT data FROM docs WHERE col='orders' AND id=?", a.j.paymentId);
  ok(JSON.parse(o[0].data).status === 'mismatch', 'P8 order marked mismatch');
  const b = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(b.j.paymentId, 50000, { channel: { type: 'LIVE', pgProvider: 'TOSSPAYMENTS', pgMerchantId: 'x' } });
  ok((await call(admin, '/pay/complete', { paymentId: b.j.paymentId })).s === 409 && JSON.stringify(await sub(S1)) === before, 'P9 LIVE payment rejected in test mode');
  const c = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(c.j.paymentId, 50000, { currency: 'USD' });
  ok((await call(admin, '/pay/complete', { paymentId: c.j.paymentId })).s === 409, 'P9 currency mismatch rejected');
  const d = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(d.j.paymentId, 50000, { storeId: 'other-store' });
  ok((await call(admin, '/pay/complete', { paymentId: d.j.paymentId })).s === 409 && JSON.stringify(await sub(S1)) === before, 'P10 other store rejected');
  const e = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(e.j.paymentId, 50000, { status: 'READY' });
  const re = await call(admin, '/pay/complete', { paymentId: e.j.paymentId });
  ok(re.s === 200 && re.j.state === 'ready' && JSON.stringify(await sub(S1)) === before, 'P10 unpaid (READY) not applied');
}
/* P11. 결제창 완료·웹훅 동시 도착 → 정확히 한 번 */
{
  const s0 = await sub(S1);
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  const rs = await Promise.all([call(admin, '/pay/complete', { paymentId: a.j.paymentId }), hook('Transaction.Paid', a.j.paymentId), call(admin, '/pay/complete', { paymentId: a.j.paymentId }), hook('Transaction.Paid', a.j.paymentId)]);
  const s1 = await sub(S1);
  const n = (await payRows(S1)).filter((r) => JSON.parse(r.data).paymentId === a.j.paymentId).length;
  ok(rs.every((r) => r.s === 200) && n === 1 && s1.end === planEnd(addDays(s0.end, 1), 1), 'P11 concurrent complete/webhook applied once (' + rs.map((r) => r.s) + ', rows ' + n + ')');
}
/* P12. 웹훅 서명 확인 */
{
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  const s0 = JSON.stringify(await sub(S1));
  ok((await hook('Transaction.Paid', a.j.paymentId, { secret: crypto.getRandomValues(new Uint8Array(24)) })).s === 401, 'P12 wrong signature → 401');
  ok((await hook('Transaction.Paid', a.j.paymentId, { tsOff: -600 })).s === 401, 'P12 old timestamp (10 min) → 401');
  ok((await hook('Transaction.Paid', a.j.paymentId, { headers: {} })).s === 401, 'P12 missing headers → 401');
  ok(JSON.stringify(await sub(S1)) === s0, 'P12 nothing applied by bad webhooks');
  ok((await hook('Transaction.Paid', a.j.paymentId, { storeId: 'other' })).j.ignored === true, 'P12 other store webhook ignored');
  const g = await hook('Transaction.Paid', a.j.paymentId);
  ok(g.s === 200 && g.j.state === 'paid' && JSON.stringify(await sub(S1)) !== s0, 'P12 valid webhook alone applies payment');
  ok((await hook('Transaction.Paid', 'fu' + rnd(6))).j.ignored === true, 'P12 unknown order ignored');
}
/* P13. 포트원 콘솔에서 취소 → 기록만 취소 표시, 매출 제외 (구독 중지는 관리자 판단) */
{
  const s0 = JSON.stringify(await sub(S1));
  PG.set(first, { ...PG.get(first), status: 'CANCELLED' });
  const w = await hook('Transaction.Cancelled', first);
  const row = JSON.parse((await q("SELECT data FROM docs WHERE col='payments' AND id=?", 'pay' + first))[0].data);
  ok(w.s === 200 && row.cancelled === 'CANCELLED' && JSON.stringify(await sub(S1)) === s0, 'P13 cancel marks record, subscription untouched');
}
/* P14. 다른 사람 주문 확인 불가, /docs 로 결제 기록 쓰기 불가 */
{
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  ok((await call(coach, '/pay/complete', { paymentId: a.j.paymentId })).s === 404, 'P14 other user cannot complete my order');
  ok((await call(coach, '/pay/complete', { paymentId: '../x' })).s === 400, 'P14 bad paymentId rejected');
  ok((await call(coach, '/docs', { op: 'set', col: 'payments', id: 'payfuhack', data: { subject: 'c_' + coach.me, amount: 1 } })).s >= 400, 'P14 cannot write payments via /docs');
  ok((await call(coach, '/docs', { op: 'set', col: 'orders', id: 'fuhack', data: { status: 'paid' } })).s >= 400, 'P14 cannot write orders via /docs');
}
/* P15. 아카데미 요금제 (대표만) */
{
  const ac = await call(admin2, '/academy/create', { name: '결제테스트' + RUN });
  ok((await call(admin2, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' })).s === 409, 'P15 academy owner cannot buy coach plan');
  const a = await call(admin2, '/pay/prepare', { agree: true, phone: PH, plan: 'a40m' });
  ok(a.s === 200 && a.j.totalAmount === 120000, 'P15 academy plan amount 120,000');
  paid(a.j.paymentId, 120000);
  const r = await call(admin2, '/pay/complete', { paymentId: a.j.paymentId });
  const s = await sub('a_' + ac.j.id);
  ok(r.s === 200 && s && s.plan === 'a40m' && s.status === 'active', 'P15 academy subscription active');
  const ov = await call(admin2, '/academy');
  ok(ov.s === 200 && ov.j.sub && ov.j.sub.ok, 'P15 academy dashboard shows active plan');
}
/* P16. 저장 직전 구독이 바뀌어도(동시 수정) 기록 하나로 다시 시도해 적용 */
{
  const s0 = await sub(S1);
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  hookBatch = async () => { await env.DB.prepare("UPDATE docs SET data=json_set(data,'$.note','admin-edit') WHERE col='subs' AND id=?").bind(S1).run(); };
  const r = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  const s1 = await sub(S1);
  const n = (await payRows(S1)).filter((x) => JSON.parse(x.data).paymentId === a.j.paymentId).length;
  ok(r.s === 200 && n === 1 && s1.note === 'admin-edit' && s1.end === planEnd(addDays(s0.end, 1), 1), 'P16 retry after concurrent edit: applied once, edit kept');
}
/* P17. 관리자 승인 연장도 이용이 끊기지 않음 (기존 버그 수정 확인) */
{
  const c = await user('Renew');
  const subj = 'c_' + c.me;
  await call(admin, '/admin/billing/sub', { subject: subj, action: 'set', plan: 'c20m', start: today, end: planEnd(today, 1) });
  const before = await sub(subj);
  const r = await call(admin, '/admin/billing/sub', { subject: subj, action: 'approve', plan: 'c20m' });
  const after = await sub(subj);
  ok(r.s === 200 && r.j.sub.ok === true && after.start === before.start && after.end === planEnd(addDays(before.end, 1), 1), 'P17 admin renewal keeps access (' + (r.j.sub && r.j.sub.state) + ')');
}
/* P18. 결제 처리 중 취소가 먼저 도착 → 늦게 끝난 결제 처리가 구독을 늘리지 않음 */
{
  const s0 = JSON.stringify(await sub(S1));
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  hookBatch = async () => { PG.set(a.j.paymentId, { ...PG.get(a.j.paymentId), status: 'CANCELLED', amount: { ...PG.get(a.j.paymentId).amount, cancelled: 50000 } }); await hook('Transaction.Cancelled', a.j.paymentId); };
  const r = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  const row = JSON.parse((await q("SELECT data FROM docs WHERE col='payments' AND id=?", 'pay' + a.j.paymentId))[0].data);
  ok(r.s === 200 && r.j.state === 'cancelled' && JSON.stringify(await sub(S1)) === s0, 'P18 cancel first → subscription not extended (' + r.j.state + ')');
  ok(row.cancelled === 'CANCELLED' && row.applied === false && row.cancelledAmount === 50000, 'P18 cancelled marker recorded');
  ok((await call(admin, '/pay/complete', { paymentId: a.j.paymentId })).j.state === 'cancelled' && JSON.stringify(await sub(S1)) === s0, 'P18 later checks stay cancelled');
}
/* P19. 부분 취소 → 취소 금액 기록, 두 번째 부분 취소도 반영, 구독은 관리자 판단(그대로) */
{
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20y' }); paid(a.j.paymentId, 400000);
  await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  const s0 = JSON.stringify(await sub(S1));
  const rowOf = async () => JSON.parse((await q("SELECT data FROM docs WHERE col='payments' AND id=?", 'pay' + a.j.paymentId))[0].data);
  PG.set(a.j.paymentId, { ...PG.get(a.j.paymentId), status: 'PARTIAL_CANCELLED', amount: { ...PG.get(a.j.paymentId).amount, cancelled: 100000 } });
  await hook('Transaction.PartialCancelled', a.j.paymentId);
  let row = await rowOf();
  ok(row.cancelled === 'PARTIAL_CANCELLED' && row.cancelledAmount === 100000 && row.applied === true, 'P19 partial cancel 100,000 recorded');
  PG.set(a.j.paymentId, { ...PG.get(a.j.paymentId), amount: { ...PG.get(a.j.paymentId).amount, cancelled: 250000 } });
  await hook('Transaction.PartialCancelled', a.j.paymentId);
  row = await rowOf();
  ok(row.cancelledAmount === 250000, 'P19 second partial cancel updates amount (' + row.cancelledAmount + ')');
  PG.set(a.j.paymentId, { ...PG.get(a.j.paymentId), status: 'CANCELLED', amount: { ...PG.get(a.j.paymentId).amount, cancelled: 400000 } });
  await hook('Transaction.Cancelled', a.j.paymentId);
  row = await rowOf();
  ok(row.cancelled === 'CANCELLED' && row.cancelledAmount === 400000 && JSON.stringify(await sub(S1)) === s0, 'P19 full cancel after partial; subscription untouched');
  const o = JSON.parse((await q("SELECT data FROM docs WHERE col='orders' AND id=?", a.j.paymentId))[0].data);
  ok(o.status === 'cancelled', 'P19 order status cancelled');
}
/* P20. 실결제 기록의 매출 = 결제액 - 취소액 (테스트 결제는 제외) */
{
  const before = (await call(admin, '/admin/billing')).j.totals.paidTotal;
  const put = (id, d) => env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('payments',?,NULL,NULL,NULL,?,?)").bind(id, JSON.stringify(d), Date.now()).run();
  const base = { subject: S1, date: today, plan: 'c20m', method: 'portone', test: false, at: Date.now(), by: 'portone' };
  await put('payfulive1' + rnd(3), { ...base, amount: 50000 });
  await put('payfulive2' + rnd(3), { ...base, amount: 50000, cancelled: 'PARTIAL_CANCELLED', cancelledAmount: 20000 });
  await put('payfulive3' + rnd(3), { ...base, amount: 50000, cancelled: 'CANCELLED', cancelledAmount: 50000 });
  const after = (await call(admin, '/admin/billing')).j.totals.paidTotal;
  ok(after - before === 80000, 'P20 revenue = 50,000 + (50,000-20,000) + 0 = 80,000 (' + (after - before) + ')');
}
/* P21. 저장 실패 시 남는 기록 없음: 구독 저장 조건이 계속 어긋나면 결제 기록도 남지 않음 (반쯤 저장된 상태 없음) */
{
  const s0 = await sub(S1);
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  let n = 0;
  const orig = DB.batch;
  DB.batch = async (stmts) => { n++; await env.DB.prepare("UPDATE docs SET data=json_set(data,'$.touch',?) WHERE col='subs' AND id=?").bind(n, S1).run(); return env.DB.batch(stmts); };
  const r = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  DB.batch = orig;
  const rows = await q("SELECT id FROM docs WHERE col='payments' AND id=?", 'pay' + a.j.paymentId);
  const s1 = await sub(S1);
  ok(r.s === 409 && rows.length === 0 && s1.end === s0.end, 'P21 always-conflicting save → no payment record, no extension (' + r.s + ', rows ' + rows.length + ')');
  const r2 = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  ok(r2.s === 200 && r2.j.state === 'paid' && (await sub(S1)).end === planEnd(addDays(s0.end, 1), 1), 'P21 retry later applies once');
}
/* P22. 저장 직후 서버가 멈춘 경우(요청 중단) → "결제 기록만 있고 구독은 안 늘어난" 상태가 남지 않음 */
{
  const s0 = await sub(S1);
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' }); paid(a.j.paymentId, 50000);
  const orig = DB.batch;
  DB.batch = async (stmts) => {
    DB.batch = orig;
    await env.DB.prepare("UPDATE docs SET data=json_set(data,'$.touch','x') WHERE col='subs' AND id=?").bind(S1).run(); // 그 사이 구독 변경
    await env.DB.batch(stmts);
    throw new Error('worker stopped'); // 저장 직후 중단 (정리 단계 실행 못 함)
  };
  const r = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  const rows = await q("SELECT data FROM docs WHERE col='payments' AND id=?", 'pay' + a.j.paymentId);
  ok(r.s >= 500 && rows.length === 0 && (await sub(S1)).end === s0.end, 'P22 stop after save → no orphan payment record (rows ' + rows.length + ')');
  const r2 = await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  ok(r2.s === 200 && r2.j.state === 'paid' && (await sub(S1)).end === planEnd(addDays(s0.end, 1), 1), 'P22 next check applies once (' + r2.j.state + ')');
}
/* P24. 부가세 포함 최종 가격 (대표 승인 2026-12-18): 요금표 = 결제창 = 결제 기록, 공급가액·부가세 구분 */
{
  const { PLANS, splitVat } = await import('../src/billing.js');
  const expect = { c20m: [45455, 4545], c20y: [363636, 36364], c40m: [63636, 6364], c40y: [454545, 45455], a20m: [90909, 9091], a20y: [818182, 81818], a40m: [109091, 10909], a40y: [909091, 90909] };
  ok(Object.entries(expect).every(([id, [sup, vat]]) => { const v = splitVat(PLANS[id].price); return v.supplyAmount === sup && v.vatAmount === vat && sup + vat === PLANS[id].price; }), 'P24 8 plans: supply + VAT = final price (VAT = price/11 rounded)');
  const pr = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20m' });
  ok(pr.s === 200 && pr.j.totalAmount === 50000 && pr.j.vatAmount === 4545, 'P24 payment window gets final price 50,000 with VAT 4,545 (no extra VAT)');
  const ord = (await q("SELECT data FROM docs WHERE col='orders' AND id=?", pr.j.paymentId)).map((r) => JSON.parse(r.data))[0];
  ok(ord && ord.amount === 50000 && ord.supplyAmount === 45455 && ord.vatAmount === 4545, 'P24 order stores supply·VAT');
  const before = (await call(admin, '/admin/billing')).j.totals;
  paid(pr.j.paymentId, 50000, { amount: { total: 50000, taxFree: 0, vat: 4545, supply: 45455, discount: 0, paid: 50000, cancelled: 0, cancelledTaxFree: 0 } });
  ok((await call(admin, '/pay/complete', { paymentId: pr.j.paymentId })).j.state === 'paid', 'P24 paid');
  const row = (await q("SELECT data FROM docs WHERE col='payments' AND id=?", 'pay' + pr.j.paymentId)).map((r) => JSON.parse(r.data))[0];
  ok(row && row.amount === 50000 && row.supplyAmount === 45455 && row.vatAmount === 4545 && row.pgVat === 4545, 'P24 payment record: final price 50,000 = supply 45,455 + VAT 4,545 (PG VAT kept)');
  const ab = (await call(admin, '/admin/billing')).j;
  const listed = ab.payments.find((p) => p.paymentId === pr.j.paymentId);
  ok(listed && listed.amount === 50000 && listed.supplyAmount === 45455 && listed.vatAmount === 4545, 'P24 admin payment list shows same final price and split');
  ok(ab.totals.vatTotal === before.vatTotal && ab.totals.paidTotal === before.paidTotal, 'P24 test payment excluded from revenue and VAT totals');
  const man = await call(admin, '/admin/billing/payment', { subject: S1, amount: 70000, date: today, method: 'transfer', memo: 'vat test' });
  const mrow = (await q("SELECT data FROM docs WHERE col='payments' AND id=?", man.j.id)).map((r) => JSON.parse(r.data))[0];
  const ab2 = (await call(admin, '/admin/billing')).j.totals;
  ok(mrow && mrow.supplyAmount === 63636 && mrow.vatAmount === 6364 && ab2.vatTotal - before.vatTotal === 6364 && ab2.supplyTotal - before.supplyTotal === 63636 && ab2.supplyTotal + ab2.vatTotal === ab2.paidTotal, 'P24 manual record split + revenue totals (supply + VAT = revenue)');
  await call(admin, '/admin/billing/payment', { del: true, id: man.j.id });
}
ok(pgCalls > 0, 'mock PortOne server was used');
ok((await q("SELECT id FROM docs WHERE data LIKE '%01012345678%'")).length === 0, 'P23 phone number never stored after all payments');
const sys = await q("SELECT id FROM docs WHERE col='sys' AND id='billing'");
ok(sys.length === 0, 'enforce switch never written by payment flow');

/* P30. 환불 기준(대표 승인 2026-12-18): 포트원 결제는 기간 저장 + 계산 근거만 기록, 실제 취소는 포트원 콘솔 → 웹훅으로 반영 */
{
  const a = await call(admin, '/pay/prepare', { agree: true, phone: PH, plan: 'c20y' }); paid(a.j.paymentId, 400000);
  const sb = await sub(S1);
  await call(admin, '/pay/complete', { paymentId: a.j.paymentId });
  const pid = 'pay' + a.j.paymentId;
  const rowOf = async () => JSON.parse((await q("SELECT data FROM docs WHERE col='payments' AND id=?", pid))[0].data);
  let row = await rowOf();
  const expStart = sb && sb.end >= today ? addDays(sb.end, 1) : today;
  ok(row.period && row.period.start === expStart && row.period.end === planEnd(expStart, 12), 'P30 payment stores its own period (' + JSON.stringify(row.period) + ')');
  ok((await call(coach, '/admin/billing/refund', { id: pid, reason: 'change' })).s === 403, 'P30 non-admin cannot quote refund');
  const qt = await call(admin, '/admin/billing/refund', { id: pid, reason: 'change', requestDate: today, used: true });
  ok(qt.s === 200 && qt.j.quote.start === row.period.start && qt.j.quote.end === row.period.end && qt.j.method === 'portone', 'P30 quote uses stored period');
  ok(JSON.stringify(await rowOf()) === JSON.stringify(row), 'P30 quote writes nothing');
  let calls = 0; const f0 = globalThis.fetch; globalThis.fetch = async (u, o) => { if (String(u).includes('/cancel')) calls++; return f0(u, o); };
  const rec = await call(admin, '/admin/billing/refund', { id: pid, reason: 'company', requestDate: addDays(row.period.start, 29), used: true, start: row.period.start, end: row.period.end, record: true });
  globalThis.fetch = f0;
  row = await rowOf();
  const exp = 400000 - Math.floor(400000 * 30 / (Math.round((Date.parse(row.period.end) - Date.parse(row.period.start)) / 864e5) + 1));
  ok(rec.s === 200 && rec.j.recorded === 'calc' && row.refundCalc && row.refundCalc.refund === exp && row.refundCalc.penalty === 0 && !row.cancelled, 'P30 portone: calc saved (' + exp + '), not cancelled');
  ok(calls === 0, 'P30 no real cancel request sent to PortOne');
  ok(row.refundCalc.refundVatAmount + row.refundCalc.keptVatAmount === 36364, 'P30 refund VAT + kept VAT = original VAT');
  // 대표가 포트원 콘솔에서 같은 금액으로 부분 취소 → 웹훅 → 취소 금액 반영, 매출·부가세 합계는 남는 금액 기준
  const t0 = (await call(admin, '/admin/billing')).j.totals;
  PG.set(a.j.paymentId, { ...PG.get(a.j.paymentId), status: 'PARTIAL_CANCELLED', amount: { ...PG.get(a.j.paymentId).amount, cancelled: exp } });
  await hook('Transaction.PartialCancelled', a.j.paymentId);
  row = await rowOf();
  ok(row.cancelled === 'PARTIAL_CANCELLED' && row.cancelledAmount === exp && row.refundCalc.refund === exp, 'P30 console partial cancel reflected, calc kept');
  ok((await call(admin, '/admin/billing/refund', { id: pid, reason: 'change', record: true })).s === 400, 'P30 no second refund after cancel');
  ok(JSON.stringify((await call(admin, '/admin/billing')).j.totals) === JSON.stringify(t0), 'P30 test payment stays out of revenue totals');
}

console.log(`\n결제 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
globalThis.fetch = realFetch;
await dispose();
process.exit(failN ? 1 : 0);
