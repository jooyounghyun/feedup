// FeedUp 포트원(PortOne V2) 결제창 연동 — 기간마다 1회 결제, 결제 확인 즉시 구독 자동 연장
//
// 설정 (Cloudflare 변수·비밀). 하나라도 없으면 결제 기능은 꺼져 있고 기존처럼 "신청 → 관리자 승인"으로 동작해요.
//   PORTONE_STORE_ID, PORTONE_CHANNEL_KEY   공개값 (결제창 호출에 쓰임)
//   PORTONE_API_SECRET                      비밀 (결제 조회)      — wrangler secret put
//   PORTONE_WEBHOOK_SECRET                  비밀 (웹훅 서명 확인) — wrangler secret put
//   PORTONE_LIVE = '1'                      실결제 허용. 없으면 테스트 채널 결제만 인정하고 결제 버튼은 관리자에게만 보여요
//
// 데이터 (기존 docs 표, 스키마 변경 없음)
//   orders/<paymentId>        결제 시도 (대상, 요금제, 서버가 정한 금액, 상태)
//   payments/pay<paymentId>   결제 완료 기록 (관리자 화면 "입금 기록"에 함께 표시, 테스트 결제는 매출 합계에서 제외)
//
// 금액은 항상 서버의 PLANS 기준. 결제창이 돌려준 값은 믿지 않고 포트원 서버에서 결제 건을 직접 조회해 확인해요.
import { PLANS, subView, kstDay, extend, splitVat, payPeriod, PAY_NOTICE_VERSION } from './billing.js';

export function payConfig(env) {
  const storeId = env.PORTONE_STORE_ID || '', channelKey = env.PORTONE_CHANNEL_KEY || '';
  const ok = !!(storeId && channelKey && env.PORTONE_API_SECRET);
  return { ok, storeId, channelKey, live: env.PORTONE_LIVE === '1' };
}

export function makePay(h) {
  const { J, fail, getDoc, putDoc, rand, str } = h;

  // 이 사용자에게 결제 버튼을 보여 줄지: 설정 완료 + (실결제 허용 또는 관리자)
  function visible(cfg, admin) { return cfg.ok && (cfg.live || admin); }
  function config(env, admin) { const c = payConfig(env); return J({ enabled: visible(c, admin), test: !c.live }); }

  /* ----- 1. 결제 준비: 서버가 금액을 정하고 주문을 만들어요 ----- */
  async function prepare(env, ME, user, admin, b, B) {
    const cfg = payConfig(env);
    if (!visible(cfg, admin)) return fail('결제 기능이 아직 열리지 않았어요. 요금제 신청을 이용해 주세요.', 403);
    const plan = PLANS[b.plan];
    if (!plan) return fail('요금제를 골라 주세요.');
    const prof = (await getDoc(env, 'profiles', ME)) || {};
    const who = await B.planSubject(env, ME, plan, prof);
    if (who.err) return who.err;
    // KG이니시스 결제창은 구매자 이름·이메일·휴대전화번호가 필요해요. 휴대전화번호는 결제창에만 넘기고 저장하지 않아요
    const phone = String(b.phone || '').replace(/[^0-9]/g, '');
    if (!/^01[016789][0-9]{7,8}$/.test(phone)) return fail('결제에 필요한 휴대전화번호를 확인해 주세요.');
    // 결제 전 안내(금액·기간·부가세·환불 규정·체험 중 결제 시 체험 종료) 확인을 받아요. 확인 기록은 주문에 남겨요
    if (b.agree !== true) return fail('결제 전 안내를 확인하고 동의해 주세요.');
    const fullName = str(prof.name, 40);
    if (!fullName || !user.email) return fail('내 정보에서 이름과 이메일을 확인해 주세요.');
    const paymentId = 'fu' + Date.now().toString(36) + rand(6);
    const vat = splitVat(plan.price);
    const cur = await B.subFor(env, who.subject);
    const notice = { version: PAY_NOTICE_VERSION, at: Date.now(), agreed: true, trial: cur.state === 'trial' ? { end: cur.trial.end, daysLeft: cur.trial.daysLeft } : null };
    await putDoc(env, 'orders', paymentId, { subject: who.subject, plan: plan.id, amount: plan.price, ...vat, by: ME, status: 'ready', test: !cfg.live, at: Date.now(), notice }, { owner: ME });
    return J({
      storeId: cfg.storeId, channelKey: cfg.channelKey, paymentId, orderName: 'Feedup ' + plan.name,
      totalAmount: plan.price, vatAmount: vat.vatAmount, currency: 'KRW', payMethod: 'CARD', test: !cfg.live,
      customer: { customerId: ME, fullName, email: user.email, phoneNumber: phone },
    });
  }

  /* ----- 포트원 결제 건 조회 ----- */
  async function fetchPayment(env, cfg, paymentId) {
    const u = new URL('https://api.portone.io/payments/' + encodeURIComponent(paymentId));
    u.searchParams.set('storeId', cfg.storeId);
    const r = await fetch(u, { headers: { Authorization: 'PortOne ' + env.PORTONE_API_SECRET } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('portone ' + r.status);
    return r.json();
  }

  /* ----- 2. 결제 확인 후 구독 연장 (결제창 완료·웹훅 어느 쪽이 먼저 와도 한 번만 적용) ----- */
  async function sync(env, paymentId) {
    const cfg = payConfig(env);
    if (!cfg.ok) return { code: 503, error: '결제 설정이 없어요.' };
    const order = await getDoc(env, 'orders', paymentId);
    if (!order) return { code: 404, error: '결제 정보를 찾지 못했어요.' };
    const p = await fetchPayment(env, cfg, paymentId);
    if (!p) return { code: 404, error: '결제 내역이 아직 없어요.' };
    if (p.id !== paymentId || p.storeId !== cfg.storeId) return { code: 409, error: '결제 정보가 맞지 않아요.' };
    const pid = 'pay' + paymentId;
    if (p.status === 'CANCELLED' || p.status === 'PARTIAL_CANCELLED') {
      // 환불은 포트원 콘솔에서. 여기서는 기록에 취소 상태·취소 금액만 표시하고, 구독 중지는 관리자가 판단해요
      const cAmt = p.status === 'CANCELLED' ? order.amount : Math.max(0, Math.min(order.amount, +(p.amount && p.amount.cancelled) || 0));
      // 아직 적용 전이면 "취소된 결제" 기록을 먼저 남겨, 늦게 도착한 결제 완료 처리가 구독을 늘리지 못하게 해요
      await env.DB.prepare('INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES(?,?,NULL,NULL,NULL,?,?) ON CONFLICT(col,id) DO NOTHING')
        .bind('payments', pid, JSON.stringify({ ...payRow(order, paymentId, p), applied: false, cancelled: p.status, cancelledAmount: cAmt, cancelledAt: Date.now() }), Date.now()).run();
      const row = await getDoc(env, 'payments', pid);
      if (row && (row.cancelled !== p.status || row.cancelledAmount !== cAmt)) await putDoc(env, 'payments', pid, { ...row, cancelled: p.status, cancelledAmount: cAmt, cancelledAt: Date.now() }, {});
      await putDoc(env, 'orders', paymentId, { ...order, status: p.status === 'CANCELLED' ? 'cancelled' : 'partial_cancelled' }, { owner: order.by });
      return { code: 200, state: 'cancelled' };
    }
    if (p.status !== 'PAID') return { code: 200, state: String(p.status || 'unknown').toLowerCase() };
    const total = p.amount && p.amount.total, testCh = !(p.channel && p.channel.type === 'LIVE');
    const bad = total !== order.amount ? 'amount' : p.currency !== 'KRW' ? 'currency' : (testCh && !order.test) || (!testCh && !cfg.live) ? 'channel' : null;
    if (bad) {
      await putDoc(env, 'orders', paymentId, { ...order, status: 'mismatch', why: bad, seenAmount: total }, { owner: order.by });
      console.error('pay mismatch', paymentId, bad);
      return { code: 409, error: '결제 내용이 주문과 달라 적용하지 않았어요. 관리자에게 문의해 주세요.' };
    }
    const r = await apply(env, order, paymentId, p);
    if (r.code !== 200) return r;
    if (order.status !== 'paid') await putDoc(env, 'orders', paymentId, { ...order, status: 'paid', paidAt: Date.now() }, { owner: order.by });
    return r;
  }

  function payRow(order, paymentId, p) {
    const pgVat = p.amount && Number.isFinite(+p.amount.vat) ? +p.amount.vat : undefined;
    return { subject: order.subject, amount: order.amount, ...splitVat(order.amount), pgVat, date: kstDay(Date.parse(p.paidAt) || Date.now()), plan: order.plan, method: 'portone', test: !!order.test,
      memo: order.test ? '포트원 테스트 결제' : '포트원 결제', paymentId, txId: str(p.transactionId, 80), at: Date.now(), by: 'portone' };
  }

  // 구독 연장과 결제 기록을 한 트랜잭션(batch)으로: 둘 다 되거나 둘 다 안 돼요
  //   1) 이 결제 기록이 아직 없고 구독이 읽은 그대로일 때만 구독 연장
  //   2) 구독이 방금 만든 값일 때만 결제 기록 추가
  async function apply(env, order, paymentId, p) {
    const plan = PLANS[order.plan], subject = order.subject, pid = 'pay' + paymentId;
    const meta = subject.startsWith('c_') ? { owner: subject.slice(2) } : { coach: subject.slice(2) };
    const ch = (x) => (x && x.meta && x.meta.changes) || 0;
    for (let i = 0; i < 5; i++) {
      await env.DB.prepare('INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES(?,?,?,NULL,?,?,?) ON CONFLICT(col,id) DO NOTHING')
        .bind('subs', subject, meta.owner || null, meta.coach || null, JSON.stringify({ subject, status: 'none', history: [] }), Date.now()).run();
      const raw = (await env.DB.prepare("SELECT data FROM docs WHERE col='subs' AND id=?").bind(subject).first()).data;
      const cur = JSON.parse(raw), today = kstDay();
      const ext = extend(cur, plan, today), period = payPeriod(cur, plan, today); // period: 이 결제가 산 이용 기간 (환불 일할 계산 기준)
      const next = JSON.stringify({ ...cur, ...ext, status: 'active', requested: null, updatedAt: Date.now(),
        history: [...(cur.history || []).slice(-49), { what: 'paid', plan: plan.id, start: ext.start, end: ext.end, paymentId, at: Date.now(), by: 'portone' }] });
      const res = await env.DB.batch([
        env.DB.prepare("UPDATE docs SET data=?, owner=?, coach=?, updated=? WHERE col='subs' AND id=? AND data=? AND NOT EXISTS (SELECT 1 FROM docs WHERE col='payments' AND id=?)")
          .bind(next, meta.owner || null, meta.coach || null, Date.now(), subject, raw, pid),
        env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) SELECT 'payments',?,NULL,NULL,NULL,?,? WHERE EXISTS (SELECT 1 FROM docs WHERE col='subs' AND id=? AND data=?) ON CONFLICT(col,id) DO NOTHING")
          .bind(pid, JSON.stringify({ ...payRow(order, paymentId, p), period, applied: true }), Date.now(), subject, next),
      ]);
      if (ch(res[0]) && ch(res[1])) return { code: 200, state: 'paid', sub: subView(JSON.parse(next), today) };
      const row = await getDoc(env, 'payments', pid);
      if (row) return { code: 200, state: row.cancelled ? 'cancelled' : 'paid', already: true, sub: subView(await getDoc(env, 'subs', subject), today) }; // 이미 처리됨
      // 그 사이 구독이 바뀜 → 아무것도 저장되지 않았으니 다시 읽고 시도
    }
    return { code: 409, error: '구독 적용이 잠시 막혔어요. 잠시 뒤 다시 확인해 주세요.' };
  }

  async function complete(env, ME, b) {
    const paymentId = str(b.paymentId, 60);
    if (!/^fu[a-z0-9]{6,40}$/.test(paymentId)) return fail('잘못된 결제 번호예요.');
    const order = await getDoc(env, 'orders', paymentId);
    if (!order || order.by !== ME) return fail('결제 정보를 찾지 못했어요.', 404);
    try {
      const r = await sync(env, paymentId);
      return r.code === 200 ? J({ ok: true, state: r.state, sub: r.sub || null }) : fail(r.error, r.code);
    } catch (e) { console.error(e); return fail('결제 확인이 잠시 안 돼요. 잠시 뒤 다시 확인해 주세요.', 502); }
  }

  /* ----- 3. 웹훅 (포트원 → 서버). 서명이 맞을 때만 처리 ----- */
  async function webhook(req, env) {
    const secret = env.PORTONE_WEBHOOK_SECRET;
    if (!secret) return fail('웹훅이 설정되지 않았어요.', 503);
    const payload = await req.text();
    if (!(await verifySig(secret, payload, req.headers))) return fail('서명이 맞지 않아요.', 401);
    let ev; try { ev = JSON.parse(payload); } catch { return fail('잘못된 요청이에요.'); }
    const d = ev && ev.data, cfg = payConfig(env);
    if (!d || !String(ev.type || '').startsWith('Transaction.') || d.storeId !== cfg.storeId || !/^fu[a-z0-9]{6,40}$/.test(String(d.paymentId || ''))) return J({ ok: true, ignored: true });
    if (!(await getDoc(env, 'orders', d.paymentId))) return J({ ok: true, ignored: true });
    try { const r = await sync(env, d.paymentId); return J({ ok: true, state: r.state || null }); }
    catch (e) { console.error(e); return fail('잠시 뒤 다시 보내 주세요.', 500); } // 포트원이 다시 보내요
  }

  return { config, prepare, complete, webhook, sync };
}

/* 포트원 웹훅 서명 (Standard Webhooks: HMAC-SHA256, "id.timestamp.body", 허용 오차 5분) */
export async function verifySig(secret, payload, headers, nowSec) {
  const id = headers.get('webhook-id'), ts = headers.get('webhook-timestamp'), sig = headers.get('webhook-signature');
  if (!id || !ts || !sig) return false;
  const t = parseInt(ts, 10), now = nowSec || Math.floor(Date.now() / 1000);
  if (isNaN(t) || Math.abs(now - t) > 300) return false;
  let raw;
  try { raw = Uint8Array.from(atob(secret.startsWith('whsec_') ? secret.slice(6) : secret), (c) => c.charCodeAt(0)); } catch { return false; }
  if (!raw.length) return false;
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const exp = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(id + '.' + ts + '.' + payload)));
  for (const part of sig.split(' ')) {
    const [ver, s] = part.split(',');
    if (ver !== 'v1' || !s) continue;
    let got; try { got = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { continue; }
    if (got.length !== exp.length) continue;
    let diff = 0; for (let i = 0; i < got.length; i++) diff |= got[i] ^ exp[i];
    if (!diff) return true;
  }
  return false;
}
