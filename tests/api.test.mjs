// FeedUp 로컬 통합 테스트 (로컬 wrangler dev, 가짜 D1/R2). 운영 서버에 연결하지 않음.
const BASE = process.env.BASE || 'http://localhost:8788/api';
let pass = 0, failN = 0; const fails = [];
const ok = (c, m) => { if (c) pass++; else { failN++; fails.push(m); console.log('FAIL', m); } };
let ipN = 100;
async function call(sess, path, body, opt = {}) {
  const h = { 'cf-connecting-ip': opt.ip || sess?.ip || '10.9.9.9' };
  if (body) h['content-type'] = 'application/json';
  if (sess?.cookie) h.cookie = sess.cookie;
  if (opt.origin) h.origin = opt.origin;
  const r = await fetch(BASE + path, { method: opt.method || (body ? 'POST' : 'GET'), headers: h, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc && sess) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const agree = { terms: 1, privacy: 1, overseas: 1, age: '14+' };
const RUN = Date.now().toString(36);
// 실행할 때마다 새로 만드는 임시 비밀번호(저장소에 비밀번호를 두지 않음)
const PW = 'pw-' + crypto.randomUUID();
async function user(name, email) {
  const sess = { ip: '10.1.' + Math.floor(ipN / 250) + '.' + (ipN++ % 250) };
  email = email || (name.toLowerCase() + '.' + RUN + '@test.local');
  const r = await call(sess, '/auth/signup', { email, password: PW, name, space: 'academy', agree });
  if (r.s !== 200) throw new Error('signup ' + name + ' ' + JSON.stringify(r.j));
  sess.me = r.j.me; sess.email = email; sess.name = name;
  return sess;
}
const doc = (s, col, id, data, op = 'set') => call(s, '/docs', { op, col, id, data });
async function connect(coach, player) {
  const st = (await call(coach, '/state')).j;
  const code = st.profiles[coach.me].codes.golf;
  const j = await call(player, '/join', { code });
  return j;
}
async function approve(coach, player) { return doc(coach, 'links', coach.me + '__' + player.me, { status: 'active' }); }

const admin = await user('Admin', 'admin@test.local'); // 새 로컬 DB 전제

/* 0. 배포 기본 상태: 유료 운영 스위치 꺼짐, 요금제 표시, PG 없음 */
{
  const ab = await call(admin, '/admin/billing');
  ok(ab.s === 200 && ab.j.enforce === false, 'fresh DB: billing enforce is OFF by default');
  const c0 = await user('Default');
  await call(c0, '/code', { sport: 'golf' }); // 코치가 되면 요금제가 보임
  const st = (await call(c0, '/state')).j;
  ok(st.billing && st.billing.enforce === false, 'fresh DB: /state billing.enforce false');
  ok(st.billing && Array.isArray(st.billing.plans) && st.billing.plans.length === 8, 'fresh DB: 8 plans shown');
  ok(!/pay_url|checkout|pg_/i.test(JSON.stringify(st.billing)), 'no PG checkout fields in billing state');
}

/* 1. 로그인 시도 제한 */
{
  const u = await user('Lock');
  const bad = { ip: '10.3.0.1' };
  let last;
  for (let i = 0; i < 5; i++) last = await call(bad, '/auth/login', { email: u.email, password: 'wrong' + i });
  ok(last.s === 401, 'login 5th failure is 401');
  const r6 = await call(bad, '/auth/login', { email: u.email, password: PW });
  ok(r6.s === 429, 'login locked after 5 failures even with correct pw: ' + r6.s);
  const other = await user('Other');
  const r7 = await call({ ip: '10.3.0.2' }, '/auth/login', { email: other.email, password: PW });
  ok(r7.s === 200, 'other account unaffected');
  // 성공하면 실패 횟수 초기화
  const u2 = await user('Reset');
  for (let i = 0; i < 4; i++) await call({ ip: '10.3.0.3' }, '/auth/login', { email: u2.email, password: 'x' });
  ok((await call({ ip: '10.3.0.3' }, '/auth/login', { email: u2.email, password: PW })).s === 200, 'login ok after 4 failures');
  for (let i = 0; i < 4; i++) await call({ ip: '10.3.0.3' }, '/auth/login', { email: u2.email, password: 'x' });
  ok((await call({ ip: '10.3.0.3' }, '/auth/login', { email: u2.email, password: PW })).s === 200, 'counter reset after success');
  // 가입 시도 제한 (같은 IP 10회)
  let sr;
  for (let i = 0; i < 11; i++) sr = await call({ ip: '10.4.0.1' }, '/auth/signup', { email: 'sp' + i + RUN + '@t.local', password: PW, name: 'S', space: 'academy', agree });
  ok(sr.s === 429, 'signup limited after 10 per hour per IP: ' + sr.s);
}

/* 2. 개인 코치 요금제 */
const coach = await user('CoachA');
await call(coach, '/code', { sport: 'golf' });
const players = [];
for (let i = 0; i < 22; i++) players.push(await user('P' + i));
{
  // 요금제 없음 + 유료 운영 꺼짐 → 기존처럼 제한 없음
  await call(admin, '/admin/billing/enforce', { on: false });
  for (let i = 0; i < 3; i++) { await connect(coach, players[i]); ok((await approve(coach, players[i])).s === 200, 'approve without sub when enforce off #' + i); }
  let st = (await call(coach, '/state')).j;
  ok(st.billing && st.billing.sub.state === 'none' && st.billing.used === 3, 'billing state none, used 3');
  ok(st.billing.plans.length === 8 && st.billing.plans.some((p) => p.id === 'c40y' && p.price === 500000 && p.players === 40 && p.months === 12), '8 confirmed plans incl. c40y 500000');
  // 비코치는 요금제 신청 불가
  ok((await call(players[5], '/billing/request', { plan: 'c20m' })).s === 403, 'non-coach cannot request plan');
  ok((await call(coach, '/billing/request', { plan: 'a20m' })).s === 403, 'non-owner cannot request academy plan');
  ok((await call(coach, '/billing/request', { plan: 'zzz' })).s === 400, 'unknown plan rejected');
  ok((await call(coach, '/billing/request', { plan: 'c20m' })).s === 200, 'coach requests c20m');
  st = (await call(coach, '/state')).j;
  ok(st.billing.sub.state === 'requested' && st.billing.sub.requested.plan === 'c20m', 'state requested');
  // 코치가 직접 구독을 쓰거나 관리자 API 를 부를 수 없음
  ok((await doc(coach, 'subs', 'c_' + coach.me, { status: 'active', plan: 'c40m', start: '2026-01-01', end: '2099-01-01' })).s === 403, 'coach cannot write subs via /docs');
  ok((await call(coach, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'approve' })).s === 403, 'coach cannot call admin approve');
  ok((await call(coach, '/admin/billing')).s === 403, 'coach cannot read admin billing');
  // 관리자 승인
  const ap = await call(admin, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'approve' });
  ok(ap.s === 200 && ap.j.sub.state === 'active' && ap.j.sub.limit === 20, 'admin approve → active 20');
  ok(ap.j.sub.start && ap.j.sub.end && ap.j.sub.daysLeft >= 27, 'approve sets 1 month period: ' + ap.j.sub.start + '~' + ap.j.sub.end);
  // 인원 제한: 20명까지만
  for (let i = 3; i < 21; i++) { await connect(coach, players[i]); }
  let res = [];
  for (let i = 3; i < 21; i++) res.push((await approve(coach, players[i])).s);
  ok(res.slice(0, 17).every((s) => s === 200), 'approve up to 20 players');
  ok(res[17] === 402, '21st player blocked by limit: ' + res[17]);
  st = (await call(coach, '/state')).j;
  ok(st.billing.used === 20, 'used 20');
  // 기간 변경 (만료 처리) → 유료 운영 꺼짐이면 쓰기 가능, 켜짐이면 차단
  ok((await call(admin, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'set', plan: 'c20m', start: '2026-01-01', end: '2026-01-31' })).s === 200, 'admin set expired period');
  st = (await call(coach, '/state')).j;
  ok(st.billing.sub.state === 'expired', 'state expired');
  const hw = (pid) => doc(coach, 'homework', 'h' + Math.random().toString(36).slice(2, 10), { playerId: pid, homework: '퍼팅 30개', date: '2026-12-10' });
  ok((await hw(players[0].me)).s === 200, 'expired + enforce off: homework still allowed');
  await call(admin, '/admin/billing/enforce', { on: true });
  ok((await hw(players[0].me)).s === 402, 'expired + enforce on: homework blocked');
  ok((await doc(coach, 'feedback', coach.me + '__log__x', { playerId: players[0].me, kind: 'log', ref: 'x', text: 'hi' })).s === 402, 'feedback blocked');
  ok((await call(coach, '/state')).s === 200, 'reading still allowed when expired');
  // 플레이어 쪽 쓰기는 영향 없음
  ok((await doc(players[0], 'logs', players[0].me + '__2026-12-15', { checks: { a: true }, minutes: 45 })).s === 200, 'player log write ok when coach expired');
  // 연장 승인: 기간 다시 활성
  await call(coach, '/billing/request', { plan: 'c40m' });
  const ap2 = await call(admin, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'approve' });
  ok(ap2.j.sub.state === 'active' && ap2.j.sub.limit === 40, 'renew to c40m');
  ok((await approve(coach, players[20])).s === 200, '21st player ok after upgrade to 40');
  ok((await hw(players[0].me)).s === 200, 'homework ok after renewal');
  // 남은 기간 이어서 연장
  await call(coach, '/billing/request', { plan: 'c20y' });
  const before = ap2.j.sub.end;
  const ap3 = await call(admin, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'approve' });
  // 남은 기간이 있으면 시작일은 그대로, 만료일만 1년 뒤로 → 연장해도 이용이 끊기지 않음
  ok(ap3.j.sub.ok === true && ap3.j.sub.start === ap2.j.sub.start && ap3.j.sub.end > before && ap3.j.sub.limit === 20, 'renewal keeps access and extends end: ' + ap3.j.sub.state + ' ' + ap3.j.sub.start + '~' + ap3.j.sub.end + ' (prev end ' + before + ')');
  // 원래대로 c40m 현재 기간
  await call(admin, '/admin/billing/sub', { subject: 'c_' + coach.me, action: 'set', plan: 'c40m', start: ap2.j.sub.start, end: ap2.j.sub.end });
  // 입금 기록
  ok((await call(admin, '/admin/billing/payment', { subject: 'c_' + coach.me, amount: 70000, date: '2026-12-16' })).s === 200, 'record payment');
  ok((await call(admin, '/admin/billing/payment', { subject: 'c_' + coach.me, amount: -5 })).s === 400, 'reject bad amount');
  // 만료 상태에서 연결 요청(유료 운영 켜짐)
  const nc = await user('CoachNoSub'); await call(nc, '/code', { sport: 'golf' });
  const r = await connect(nc, players[21]);
  ok(r.s === 402, 'join blocked for coach without sub when enforce on: ' + r.s);
  await call(admin, '/admin/billing/enforce', { on: false });
}

/* 3. 아카데미 */
const owner = await user('Owner');
await call(owner, '/code', { sport: 'golf' });
const pros = [];
for (let i = 0; i < 5; i++) { const p = await user('Pro' + i); await call(p, '/code', { sport: 'golf' }); pros.push(p); }
const ap = [];
for (let i = 0; i < 30; i++) ap.push(await user('AP' + i));
let acId, acCode;
{
  const c = await call(owner, '/academy/create', { name: '테스트 골프 아카데미' });
  ok(c.s === 200 && c.j.code, 'create academy'); acId = c.j.id; acCode = c.j.code;
  ok((await call(owner, '/academy/create', { name: 'dup' })).s === 409, 'cannot create second academy');
  // 프로 가입 요청 + 승인. 대표 포함 4명까지
  for (const p of pros) ok((await call(p, '/academy/join', { code: acCode })).s === 200, 'pro join request');
  ok((await call(pros[0], '/academy/join', { code: acCode })).s === 409, 'duplicate join request');
  ok((await call(pros[0], '/academy/manage', { action: 'approve', id: pros[1].me })).s === 403, 'pro cannot approve');
  const res = [];
  for (const p of pros) res.push((await call(owner, '/academy/manage', { action: 'approve', id: p.me })).s);
  ok(res[0] === 200 && res[1] === 200 && res[2] === 200 && res[3] === 409 && res[4] === 409, 'max 4 pros incl. owner: ' + res.join(','));
  // 대표 포함 4명: 대표 레슨 토글 없음
  ok((await call(owner, '/academy/manage', { action: 'ownerpro', on: false })).s !== 200, 'owner-pro toggle removed (owner always counted)');
  ok((await call(owner, '/academy/manage', { action: 'approve', id: pros[3].me })).s === 409, '5th incl. owner still blocked');
  ok((await call(owner, '/academy/manage', { action: 'remove', id: pros[3].me })).s === 200, 'reject pending pro3');
  ok((await call(owner, '/academy/manage', { action: 'remove', id: pros[4].me })).s === 200, 'reject pending pro4');
  // 다른 아카데미 대표는 이 아카데미 관리 불가
  const owner2 = await user('Owner2');
  const c2 = await call(owner2, '/academy/create', { name: '다른 아카데미' });
  ok((await call(owner2, '/academy/manage', { action: 'approve', id: pros[0].me })).s === 404, 'other academy owner cannot manage our pro');
  ok((await call(owner2, '/academy/transfer', { player: 'x', from: pros[0].me, to: pros[1].me })).s === 400, 'other owner cannot transfer');
  ok((await call(pros[4], '/academy/join', { code: c2.j.code })).s === 200, 'removed pro can join other academy');
  const o2 = (await call(owner2, '/academy')).j;
  ok(o2.players.length === 0 && o2.members.every((m) => m.id !== pros[0].me), 'academy 2 sees no data of academy 1');
  // 선수 연결: 프로0에 선수 3명, 중복 방지
  for (let i = 0; i < 3; i++) { await connect(pros[0], ap[i]); await approve(pros[0], ap[i]); }
  const dup = await connect(pros[1], ap[0]);
  ok(dup.s === 409, 'duplicate registration in same academy blocked: ' + dup.s + ' ' + (dup.j.error || ''));
  // 아카데미 요금제 신청은 대표만, 프로는 개인 요금제 불가
  ok((await call(pros[0], '/billing/request', { plan: 'a20m' })).s === 403, 'pro cannot request academy plan');
  ok((await call(pros[0], '/billing/request', { plan: 'c20m' })).s === 409, 'academy pro cannot request coach plan');
  ok((await call(owner, '/billing/request', { plan: 'a20m' })).s === 200, 'owner requests a20m');
  ok((await call(admin, '/admin/billing/sub', { subject: 'a_' + acId, action: 'set', plan: 'c20m', start: '2026-12-01' })).s === 400, 'coach plan cannot apply to academy');
  const aa = await call(admin, '/admin/billing/sub', { subject: 'a_' + acId, action: 'approve' });
  ok(aa.s === 200 && aa.j.sub.limit === 20, 'academy approved 20');
  // 전체 선수 합산 20명 제한 (프로 여러 명에 나눠도)
  let k = 3; const st = [];
  for (const p of [pros[1], pros[2], owner]) for (let i = 0; i < 6; i++) { await connect(p, ap[k]); st.push((await approve(p, ap[k])).s); k++; }
  // 3 + 18 = 21 → 마지막 하나 차단
  ok(st.slice(0, 17).every((s) => s === 200) && st[17] === 402, 'academy total limit 20 across pros: ' + st.join(','));
  const pst = (await call(pros[1], '/state')).j;
  ok(pst.billing.scope === 'academy' && pst.billing.used === 20 && pst.billing.sub.limit === 20, 'pro sees academy scope usage 20/20');
  // 프로는 다른 프로 선수 기록을 못 봄
  await doc(ap[0], 'logs', ap[0].me + '__2026-12-14', { checks: { a: true }, memo: '비밀 메모', minutes: 30 });
  const p1state = (await call(pros[1], '/state')).j;
  ok(!Object.keys(p1state.logs).some((id) => id.startsWith(ap[0].me)), 'pro1 cannot see pro0 player logs');
  ok((await doc(pros[1], 'homework', 'hzzzzzz1', { playerId: ap[0].me, homework: 'x' })).s === 403, 'pro1 cannot assign homework to pro0 player');
  ok((await call(pros[1], '/academy')).j.players === undefined, 'pro gets no academy-wide player list');
  // 대표 통합 조회
  await doc(pros[0], 'homework', 'htest001', { playerId: ap[0].me, homework: '퍼팅 30개\n어프로치 20개', date: '2026-12-14' });
  await doc(ap[0], 'logs', ap[0].me + '__2026-12-15', { checks: { 'hw:htest001:0': true, 'hw:htest001:1': true }, minutes: 20 });
  await doc(pros[0], 'feedback', pros[0].me + '__log__' + ap[0].me + '__2026-12-14', { playerId: ap[0].me, kind: 'log', ref: ap[0].me + '__2026-12-14', text: '좋아요', date: '2026-12-14' });
  const ov = await call(owner, '/academy');
  ok(ov.s === 200 && ov.j.totalPlayers === 20 && ov.j.members.length === 4, 'owner overview: 20 players, 4 members');
  const s0 = ov.j.players.find((p) => p.id === ap[0].me);
  ok(s0 && s0.stats.minutes === 50 && s0.stats.days === 2 && s0.stats.feedback === 1, 'player stats minutes/days/feedback: ' + JSON.stringify(s0 && s0.stats));
  ok(s0 && s0.stats.hwTot >= 2 && s0.stats.hwDone === 2, 'homework rate computed: ' + JSON.stringify(s0 && s0.stats));
  ok(!JSON.stringify(ov.j).includes('비밀 메모'), 'owner overview does not leak memos');
  ok(!JSON.stringify(ov.j).includes('@test.local'), 'owner overview does not leak emails');
  ok(Array.isArray(ov.j.trend) && ov.j.trend.length >= 1, 'academy trend present');
  // 담당 변경
  const tr = await call(owner, '/academy/transfer', { player: ap[1].me, from: pros[0].me, to: pros[1].me });
  ok(tr.s === 200, 'transfer player pro0 → pro1');
  const p1b = (await call(pros[1], '/state')).j;
  ok(Object.values(p1b.links).some((l) => l.playerId === ap[1].me && l.coachId === pros[1].me && l.status === 'active'), 'pro1 now linked');
  ok((await call(pros[0], '/academy/transfer', { player: ap[2].me, from: pros[0].me, to: pros[1].me })).s === 403, 'pro cannot transfer');
  ok((await call(owner, '/academy/transfer', { player: ap[29].me, from: pros[0].me, to: pros[1].me })).s === 404, 'transfer of non-linked player rejected');
  // 프로 나가기, 대표는 못 나감
  ok((await call(owner, '/academy/manage', { action: 'leave' })).s === 409, 'owner cannot leave');
  ok((await call(owner, '/academy/manage', { action: 'close' })).s === 409, 'cannot close with pros');
}

/* 4. 관리자 대시보드 */
{
  const b = await call(admin, '/admin/billing');
  ok(b.s === 200, 'admin billing ok');
  const T = b.j.totals;
  ok(T.mrrCoach === 70000 && T.mrrAcademy === 100000 && T.mrr === 170000 /* before c40y */, 'MRR split: ' + JSON.stringify([T.mrrCoach, T.mrrAcademy, T.mrr]));
  ok(T.paidMonth === 70000 && T.paidMonthCoach === 70000 && T.paidMonthAcademy === 0, 'actual paid split');
  const ac = b.j.academies.find((a) => a.id === acId);
  ok(ac && ac.pros.length === 4 && ac.players === 20, 'admin academy: 4 pros, 20 players');
  ok(!b.j.coaches.some((c) => c.id === pros[0].me), 'academy pro not listed as individual coach');
  ok(b.j.coaches.some((c) => c.id === coach.me && c.players === 21), 'individual coach listed with 21 players');
  // 개인 코치 40명 연간 50만원
  const cy = await user('CoachYear'); await call(cy, '/code', { sport: 'golf' });
  ok((await call(cy, '/billing/request', { plan: 'c40y' })).s === 200, 'coach requests c40y');
  const ay = await call(admin, '/admin/billing/sub', { subject: 'c_' + cy.me, action: 'approve' });
  ok(ay.s === 200 && ay.j.sub.limit === 40 && ay.j.sub.months === 12 && ay.j.sub.price === 500000 && ay.j.sub.monthly === Math.round(500000 / 12), 'c40y approved: 40 players, 12 months, 500000');
  ok(ay.j.sub.daysLeft >= 360, 'c40y period ~1 year');
  ok((await call(admin, '/admin/billing/sub', { subject: 'a_' + acId, action: 'set', plan: 'c40y', start: '2026-12-01' })).s === 400, 'c40y cannot apply to academy');
  // 이메일 확인 표시
  ok((await call(admin, '/admin/verify', { id: coach.me, verified: true })).s === 200, 'admin verify email');
  const b2 = (await call(admin, '/admin/billing')).j;
  ok(b2.coaches.find((c) => c.id === coach.me).verified === true, 'verified flag shown');
  // 연간 요금제 MRR 환산
  const owner3 = await user('Owner3'); const c3 = await call(owner3, '/academy/create', { name: '연간 아카데미' });
  await call(admin, '/admin/billing/sub', { subject: 'a_' + c3.j.id, action: 'set', plan: 'a40y', start: '2026-12-01' });
  const b3 = (await call(admin, '/admin/billing')).j;
  ok(b3.totals.mrrAcademy === 100000 + Math.round(1000000 / 12) && b3.totals.mrrCoach === 70000 + Math.round(500000 / 12), 'yearly plan MRR = price/12 (coach & academy)');
  // 만료 예정 알림 크론 실행 (푸시 구독 없으므로 0건이지만 오류 없어야)
  await call(admin, '/admin/billing/sub', { subject: 'a_' + c3.j.id, action: 'set', plan: 'a40y', start: '2026-01-01', end: b3.today });
  const b4 = (await call(admin, '/admin/billing')).j;
  ok(b4.totals.expiring >= 1, 'expiring counted');
}

/* 5. 기타 보안 */
{
  ok((await call({ ip: '10.5.0.1', cookie: admin.cookie }, '/admin/billing/enforce', { on: false }, { origin: 'https://evil.example' })).s === 403, 'cross-origin POST blocked');
  ok((await call({ ip: '10.5.0.2' }, '/academy')).s === 401, 'academy needs login');
  ok((await doc(players[0], 'academies', acId, { ownerId: players[0].me, name: 'hack' })).s === 403, 'cannot write academies via /docs');
  ok((await doc(players[0], 'amember', players[0].me, { academyId: acId, status: 'active' })).s === 403, 'cannot write amember via /docs');
  ok((await doc(players[0], 'payments', 'payx', { amount: 1 })).s === 403, 'cannot write payments via /docs');
  ok((await doc(players[0], 'sys', 'billing', { enforce: false })).s === 403, 'cannot write sys via /docs');
  const ps = (await call(players[0], '/state')).j;
  ok(!('subs' in ps) && !JSON.stringify(ps).includes('pass_hash'), 'state has no subs/pass_hash');
}


/* 6. 동시 요청 (같은 순간에 여러 승인) */
{
  const all = (arr) => Promise.all(arr);
  const count = (rs) => rs.filter((r) => r.s === 200).length;
  await call(admin, '/admin/billing/enforce', { on: false });
  // A. 개인 코치 20명 정원: 19명 활성 + 대기 6명 동시 승인 → 1명만
  const cc = await user('ConcCoach'); await call(cc, '/code', { sport: 'golf' });
  await call(cc, '/billing/request', { plan: 'c20m' }); await call(admin, '/admin/billing/sub', { subject: 'c_' + cc.me, action: 'approve' });
  const cps = await all(Array.from({ length: 25 }, (_, i) => user('CP' + i)));
  for (let i = 0; i < 19; i++) { await connect(cc, cps[i]); await approve(cc, cps[i]); }
  for (let i = 19; i < 25; i++) await connect(cc, cps[i]);
  const ra = await all(cps.slice(19).map((p) => approve(cc, p)));
  ok(count(ra) === 1, 'concurrent coach approvals: exactly 1 of 6 succeeds (' + ra.map((r) => r.s).join(',') + ')');
  ok((await call(cc, '/state')).j.billing.used === 20, 'coach stays at 20/20');
  // B. 아카데미 대표 포함 4명: 대표 + 프로 1명 활성, 대기 4명 동시 승인 → 2명만
  const co = await user('ConcOwner'); await call(co, '/code', { sport: 'golf' });
  const cac = await call(co, '/academy/create', { name: '동시성 아카데미' });
  const cpros = await all(Array.from({ length: 5 }, (_, i) => user('CPro' + i)));
  for (const p of cpros) { await call(p, '/code', { sport: 'golf' }); await call(p, '/academy/join', { code: cac.j.code }); }
  await call(co, '/academy/manage', { action: 'approve', id: cpros[0].me });
  const rb = await all(cpros.slice(1).map((p) => call(co, '/academy/manage', { action: 'approve', id: p.me })));
  ok(count(rb) === 2, 'concurrent pro approvals: exactly 2 of 4 succeed (' + rb.map((r) => r.s).join(',') + ')');
  const ov = (await call(co, '/academy')).j;
  ok(ov.members.filter((m) => m.status === 'active').length === 4, 'academy has exactly 4 active incl. owner');
  const activePros = ov.members.filter((m) => m.status === 'active').map((m) => cpros.find((p) => p.me === m.id) || co);
  // C. 아카데미 20명 정원: 프로들에 19명 활성, 서로 다른 프로 3명이 동시에 1명씩 승인 → 1명만
  await call(co, '/billing/request', { plan: 'a20m' }); await call(admin, '/admin/billing/sub', { subject: 'a_' + cac.j.id, action: 'approve' });
  const aps = await all(Array.from({ length: 24 }, (_, i) => user('CAP' + i)));
  for (let i = 0; i < 19; i++) { const pr = activePros[i % 4]; await connect(pr, aps[i]); await approve(pr, aps[i]); }
  for (let i = 19; i < 22; i++) await connect(activePros[i - 19], aps[i]);
  const rc = await all([19, 20, 21].map((i) => approve(activePros[i - 19], aps[i])));
  ok(count(rc) === 1, 'concurrent academy approvals across pros: exactly 1 of 3 (' + rc.map((r) => r.s).join(',') + ')');
  ok((await call(co, '/academy')).j.totalPlayers === 20, 'academy stays at 20 players');
  // D. 같은 선수가 두 프로에게 동시에 가입 요청 → 동시에 승인해도 활성 연결은 1개
  await call(admin, '/admin/billing/sub', { subject: 'a_' + cac.j.id, action: 'set', plan: 'a40m', start: '2026-12-01' });
  const dp = aps[22];
  const stA = (await call(activePros[1], '/state')).j, stB = (await call(activePros[2], '/state')).j;
  await all([call(dp, '/join', { code: stA.profiles[activePros[1].me].codes.golf }), call(dp, '/join', { code: stB.profiles[activePros[2].me].codes.golf })]);
  const rd = await all([approve(activePros[1], dp), approve(activePros[2], dp)]);
  const dl = Object.values((await call(dp, '/state')).j.links).filter((l) => l.playerId === dp.me && l.status === 'active');
  ok(dl.length <= 1 && count(rd) <= 1, 'duplicate player in same academy: at most 1 active link (' + rd.map((r) => r.s).join(',') + ', active ' + dl.length + ')');
  // E. 한 사람이 두 아카데미에 동시에 가입 요청 → 1곳만
  const o2 = await user('ConcOwner2'); const c2 = await call(o2, '/academy/create', { name: '두번째' });
  const lone = await user('LonePro');
  const re = await all([call(lone, '/academy/join', { code: cac.j.code }), call(lone, '/academy/join', { code: c2.j.code })]);
  ok(count(re) === 1, 'concurrent joins to two academies: exactly 1 (' + re.map((r) => r.s).join(',') + ')');
  // F. 아카데미 만들기 동시 2번 → 1개만
  const dbl = await user('DoubleCreate');
  const rf = await all([call(dbl, '/academy/create', { name: 'A1' }), call(dbl, '/academy/create', { name: 'A2' })]);
  ok(count(rf) === 1, 'concurrent academy create: exactly 1 (' + rf.map((r) => r.s).join(',') + ')');
  const ab = (await call(admin, '/admin/billing')).j;
  ok(ab.academies.filter((a) => a.ownerName === 'DoubleCreate').length === 1, 'only one academy record for double create');
  // G. 같은 선수를 두 프로로 동시에 담당 변경 → 활성 연결은 1개
  const tp = aps[0], from = activePros[0];
  const rg = await all([call(co, '/academy/transfer', { player: tp.me, from: from.me, to: activePros[1].me }), call(co, '/academy/transfer', { player: tp.me, from: from.me, to: activePros[2].me })]);
  const tl = Object.values((await call(tp, '/state')).j.links).filter((l) => l.playerId === tp.me && l.status === 'active');
  ok(count(rg) >= 1 && tl.length === 1, 'concurrent transfers: player ends with exactly 1 active link (' + rg.map((r) => r.s).join(',') + ', active ' + tl.length + ')');
}

/* 7. 개인 선수 무료 (코치 없이 혼자, 유료 운영 켜져도) */
{
  await call(admin, '/admin/billing/enforce', { on: true });
  const solo = await user('SoloPlayer');
  const st = (await call(solo, '/state')).j;
  ok(st.billing === null, 'solo player has no billing block');
  ok((await doc(solo, 'logs', solo.me + '__2026-12-16', { checks: { a: true }, minutes: 30, memo: '혼자 연습' })).s === 200, 'solo player log ok with enforce on');
  ok((await doc(solo, 'rounds', 'r' + RUN + 'solo', { date: '2026-12-16', holes: [{ par: 4, score: 5 }] })).s === 200, 'solo player round ok');
  ok((await doc(solo, 'drills', solo.me, { list: [{ id: 'd1', name: '퍼팅', target: '30개' }] })).s === 200, 'solo player drills ok');
  ok((await call(solo, '/billing/request', { plan: 'c20m' })).s === 403, 'no player plan exists (player cannot request)');
  await call(admin, '/admin/billing/enforce', { on: false });
}

/* 9. run_worker_first 영향: 정적 파일·PWA·API·결제 복귀 주소가 그대로인지 */
{
  const ROOT = BASE.replace(/\/api$/, '');
  const g = (p, o) => fetch(ROOT + p, { redirect: 'manual', ...o });
  for (const [p, ct] of [['/sw.js', 'javascript'], ['/manifest.webmanifest', 'manifest'], ['/pay.js', 'javascript'], ['/i18n.js', 'javascript'], ['/icons/icon-192.png', 'image/png'], ['/academy', 'text/html'], ['/admin', 'text/html'], ['/pt', 'text/html']]) {
    const r = await g(p); ok(r.status === 200 && (r.headers.get('content-type') || '').includes(ct), 'route: ' + p + ' ' + r.status + ' ' + r.headers.get('content-type'));
  }
  const h = await g('/', { method: 'HEAD' }); ok(h.status === 200 && /charset=utf-8/.test(h.headers.get('content-type') || ''), 'route: HEAD / ok');
  const q = await (await g('/?paydone=1&paymentId=fuabc123')).text(); ok(q.includes('id="pubinfo"') && q.includes('/pay.js'), 'route: payment return URL (/?paydone=1) serves app');
  const ix = await g('/index.html'); ok([200, 307, 308].includes(ix.status), 'route: /index.html ' + ix.status);
  const c = await g('/', { headers: { 'if-none-match': '"x"', 'if-modified-since': new Date().toUTCString() } }); ok(c.status === 200, 'route: conditional request still gets fresh page');
  ok((await g('/api/me')).status === 401 && (await g('/api/media/x.jpg')).status === 401, 'route: API·media still go to server (login required)');
  ok((await g('/nope-' + RUN)).status === 404, 'route: unknown path 404');
}

/* 8. 사업자·고객센터 정보 한곳 관리: 관리자가 바꾸면 첫 화면·소개·약관에 함께 반영 */
{
  const ROOT = BASE.replace(/\/api$/, '');
  const page = async (p) => (await fetch(ROOT + p)).text();
  const coachB = await user('BizCoach');
  ok((await call(null, '/admin/biz')).s === 401, 'biz: login required');
  ok((await call(coachB, '/admin/biz')).s === 403 && (await call(coachB, '/admin/biz', { save: true, phone: '010-1111-2222', email: 'x@feedup.kr' })).s === 403, 'biz: non-admin cannot read/change');
  const g = await call(admin, '/admin/biz');
  ok(g.s === 200 && g.j.editable.phone === '010-5471-8114' && g.j.editable.email === 'feedup@feedup.kr' && g.j.editable.mailOrderNo === '' && g.j.fixed.bizNo === '365-35-01306' && g.j.fixed.company === '좋은하루', 'biz: defaults');
  ok((await call(admin, '/admin/biz', { save: true, phone: '12345', email: 'feedup@feedup.kr' })).s === 400, 'biz: bad phone rejected');
  ok((await call(admin, '/admin/biz', { save: true, phone: '010-5471-8114', email: 'not-mail' })).s === 400, 'biz: bad email rejected');
  ok((await call(admin, '/admin/biz', { save: true, phone: '010-5471-8114', email: 'a?bcc=x@feedup.kr' })).s === 400, 'biz: email with mailto parameters rejected');
  ok((await call(admin, '/admin/biz', { save: true, phone: '<b>010</b>', email: 'feedup@feedup.kr' })).s === 400, 'biz: markup in phone rejected');
  ok((await doc(coachB, 'sys', 'bizinfo', { phone: '000' })).s === 403 && (await doc(admin, 'sys', 'bizinfo', { phone: '000' })).s === 403, 'biz: generic /docs write to sys refused (even admin)');
  ok((await call(admin, '/admin/biz', { save: true, phone: '010-5471-8114', email: 'feedup@feedup.kr' }, { origin: 'https://evil.example' })).s === 403, 'biz: cross-site save refused');
  ok((await call(admin, '/admin/biz', { save: true, phone: '010-5471-8114', email: 'feedup@feedup.kr', mailOrderNo: '아무거나' })).s === 400, 'biz: bad mail-order number rejected');
  for (const p of ['/', '/about', '/terms']) {
    const t = await page(p);
    ok(t.includes('010-5471-8114') && t.includes('feedup@feedup.kr') && t.includes('365-35-01306') && t.includes('발급 대기 중 (2026년 12월 18일 신고 접수)'), 'biz: ' + p + ' shows default business info');
  }
  const sv = await call(admin, '/admin/biz', { save: true, phone: '02-123-4567', email: 'help@feedup.kr', mailOrderNo: '제2026-용인수지-0001호' });
  ok(sv.s === 200 && sv.j.editable.phone === '02-123-4567', 'biz: admin saves phone·email·number');
  for (const p of ['/', '/about', '/terms']) {
    const t = await page(p);
    ok(t.includes('02-123-4567') && t.includes('mailto:help@feedup.kr') && t.includes('제2026-용인수지-0001호') && !t.includes('010-5471-8114') && !t.includes('발급 대기 중'), 'biz: ' + p + ' reflects change everywhere');
  }
  const ab = await page('/about');
  ok(ab.includes('href="tel:021234567"'), 'biz: tel link updated');
  const back = await call(admin, '/admin/biz', { save: true, phone: '010-5471-8114', email: 'feedup@feedup.kr', mailOrderNo: '' });
  ok(back.s === 200 && (await page('/')).includes('발급 대기 중'), 'biz: restore defaults');
}

/* 환불 기준 (대표 승인 2026-12-18): 관리자 환불 계산·기록 — 직접 입금 기록. 실제 카드 취소 없음 */
{
  const rc = await user('RefundCoach'); await call(rc, '/code', { sport: 'golf' });
  const S = 'c_' + rc.me;
  await call(admin, '/admin/billing/sub', { subject: S, action: 'set', plan: 'c20y', start: '2026-01-01', end: '2026-12-31' });
  const payId = async (amount, date) => { await call(admin, '/admin/billing/payment', { subject: S, amount, date, method: 'transfer' }); const L = (await call(admin, '/admin/billing')).j.payments; return L.find(p => p.subject === S && p.amount === amount && p.date === date && !p.cancelled).id; };
  const pY = await payId(400000, '2026-01-01');
  ok((await call(rc, '/admin/billing/refund', { id: pY, reason: 'change' })).s === 403, 'refund: non-admin cannot quote');
  ok((await call(admin, '/admin/billing/refund', { id: 'payzzzzzz', reason: 'change' })).s === 404 && (await call(admin, '/admin/billing/refund', { id: '../x', reason: 'change' })).s === 400, 'refund: bad id');
  const T0 = (await call(admin, '/admin/billing')).j.totals;
  const qY = await call(admin, '/admin/billing/refund', { id: pY, reason: 'change', requestDate: '2026-04-10', used: true });
  ok(qY.s === 200 && qY.j.quote.start === '2026-01-01' && qY.j.quote.end === '2026-12-31' && qY.j.quote.refund === 261370 && qY.j.quote.penalty === 29041 && qY.j.quote.refundVatAmount === 23761, 'refund: annual change quote 261,370 (VAT 23,761)');
  ok(JSON.stringify((await call(admin, '/admin/billing')).j.totals) === JSON.stringify(T0), 'refund: quote changes nothing');
  ok((await call(admin, '/admin/billing/refund', { id: pY, reason: 'change', requestDate: '2026-04-10', record: true }, { origin: 'https://evil.example' })).s === 403, 'refund: cross-site record refused');
  const rY = await call(admin, '/admin/billing/refund', { id: pY, reason: 'change', requestDate: '2026-04-10', used: true, record: true, memo: '테스트', amount: 1 });
  ok(rY.s === 200 && rY.j.recorded === 'refund' && rY.j.refund.refund === 261370 && rY.j.refund.manual === false, 'refund: partial refund recorded (formula amount, ignores typed amount)');
  const T1 = (await call(admin, '/admin/billing')).j;
  const rowY = T1.payments.find(p => p.id === pY);
  ok(rowY.cancelled === 'PARTIAL_REFUNDED' && rowY.cancelledAmount === 261370, 'refund: payment marked partial refund');
  ok(T1.totals.paidTotal === T0.paidTotal - 261370 && T1.totals.vatTotal === T0.vatTotal - 23761 && T1.totals.supplyTotal === T0.supplyTotal - (261370 - 23761), 'refund: revenue·VAT·supply totals reduced exactly');
  ok((await call(admin, '/admin/billing/refund', { id: pY, reason: 'change', requestDate: '2026-04-10', record: true })).s === 400, 'refund: second refund refused');
  // 7일 이내 미사용 → 전액 (월간 기간 직접 지정)
  const pM = await payId(50000, '2026-02-01');
  const Tm = (await call(admin, '/admin/billing')).j.totals;
  const rM = await call(admin, '/admin/billing/refund', { id: pM, reason: 'change', requestDate: '2026-02-05', used: false, start: '2026-02-01', end: '2026-02-28', record: true });
  const T2 = (await call(admin, '/admin/billing')).j;
  ok(rM.s === 200 && rM.j.refund.refund === 50000 && rM.j.refund.refundVatAmount === 4545 && T2.payments.find(p => p.id === pM).cancelled === 'REFUNDED', 'refund: within 7 days unused → full refund recorded');
  ok(Tm.paidTotal === T1.totals.paidTotal + 50000 && T2.totals.paidTotal === Tm.paidTotal - 50000 && T2.totals.vatTotal === Tm.vatTotal - 4545, 'refund: full refund removes whole amount and VAT');
  // 7일 이내 이용 후 변심 → 금액 직접 입력 필요
  const pR = await payId(50000, '2026-03-01');
  const qR = await call(admin, '/admin/billing/refund', { id: pR, reason: 'change', requestDate: '2026-03-04', used: true, start: '2026-03-01', end: '2026-03-31' });
  ok(qR.j.quote.mode === 'review' && qR.j.quote.refund === null, 'refund: within 7 days used → review (no automatic amount)');
  ok((await call(admin, '/admin/billing/refund', { id: pR, reason: 'change', requestDate: '2026-03-04', used: true, start: '2026-03-01', end: '2026-03-31', record: true })).s === 400, 'refund: review needs typed amount');
  ok((await call(admin, '/admin/billing/refund', { id: pR, reason: 'change', requestDate: '2026-03-04', used: true, start: '2026-03-01', end: '2026-03-31', record: true, amount: 60000 })).s === 400, 'refund: typed amount over payment refused');
  const rR = await call(admin, '/admin/billing/refund', { id: pR, reason: 'change', requestDate: '2026-03-04', used: true, start: '2026-03-01', end: '2026-03-31', record: true, amount: 45161 });
  ok(rR.s === 200 && rR.j.refund.manual === true && rR.j.refund.refund === 45161 && rR.j.refund.refundVatAmount + rR.j.refund.keptVatAmount === 4545, 'refund: confirmed amount recorded with VAT split');
  // 회사 귀책·법정 청약철회
  const pC = await payId(400000, '2026-05-01');
  const qC = await call(admin, '/admin/billing/refund', { id: pC, reason: 'company', requestDate: '2026-06-01', used: true, start: '2026-05-01', end: '2027-04-30' });
  ok(qC.j.quote.mode === 'company' && qC.j.quote.penalty === 0 && qC.j.quote.refund === 400000 - Math.floor(400000 * 32 / 365), 'refund: company fault no 10% deduction');
  const qL = await call(admin, '/admin/billing/refund', { id: pC, reason: 'legal', requestDate: '2026-06-01', used: true, start: '2026-05-01', end: '2027-04-30' });
  ok(qL.j.quote.mode === 'legal' && qL.j.quote.refund === null, 'refund: legal withdrawal = law-based manual amount');
  // 요금제 정보 없는 기록은 기간을 직접 넣어야
  const nc2 = await user('RefundNoPlan'); await call(nc2, '/code', { sport: 'golf' });
  await call(admin, '/admin/billing/payment', { subject: 'c_' + nc2.me, amount: 70000, date: '2026-02-01' });
  const pN = (await call(admin, '/admin/billing')).j.payments.find(p => p.subject === 'c_' + nc2.me).id;
  ok((await call(admin, '/admin/billing/refund', { id: pN, reason: 'change', requestDate: '2026-03-01' })).s === 400, 'refund: no period → asks for dates');
  ok((await call(admin, '/admin/billing/refund', { id: pN, reason: 'change', requestDate: '2026-03-01', start: '2026-02-01', end: '2026-02-28' })).j.quote.refund === 0, 'refund: after period end → 0');
}

/* 만 14세 미만 보호자 동의 (방식 A: 보호자 이메일 회신 확인) */
{
  const kid = async (name, ag) => { const sess = { ip: '10.7.' + Math.floor(ipN / 250) + '.' + (ipN++ % 250) }; const email = name.toLowerCase() + '.' + RUN + '@test.local';
    const r = await call(sess, '/auth/signup', { email, password: PW, name, space: 'academy', agree: ag }); sess.me = r.j.me; sess.email = email; return { sess, r }; };
  const U14 = { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자', gemail: 'parent.' + RUN + '@test.local', gok: 1 };
  ok((await kid('KidPhone', { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자', gphone: '010-1234-5678', gok: 1 })).r.s === 400, 'minor: phone-only guardian (old form) rejected');
  ok((await kid('KidBadMail', { ...U14, gemail: 'a?bcc=x@t.local' })).r.s === 400, 'minor: bad guardian email rejected');
  ok((await kid('KidNoOk', { ...U14, gok: 0 })).r.s === 400, 'minor: guardian notice consent required');
  const k1 = (await kid('KidOne', U14)).sess, k2 = (await kid('KidTwo', U14)).sess, k3 = (await kid('KidThree', U14)).sess;
  ok(!!k1.me && !!k2.me && !!k3.me, 'minor: u14 signup with guardian email ok');
  const st = await call(k1, '/state');
  ok(st.s === 200, 'minor: pending can read state');
  const c1 = st.j.consents && st.j.consents[k1.me];
  ok(c1 && c1.gstatus === 'pending' && c1.guardian.email === U14.gemail, 'minor: own consent shows pending');
  ok((await call(k1, '/code', { sport: 'golf' })).s === 403, 'minor: pending cannot create code');
  ok((await doc(k1, 'profiles', k1.me, { name: 'X' }, 'merge')).s === 403, 'minor: pending cannot write docs');
  ok((await call(k1, '/consent', { agree: { terms: 1, privacy: 1, overseas: 1, age: '14+' } })).s === 403, 'minor: cannot self-switch to 14+ to skip guardian');
  ok((await call(k1, '/consent', { agree: U14 })).s === 200, 'minor: may resubmit guardian info while pending');
  ok((await call(k1, '/admin/minors')).s === 403 && (await call(k1, '/admin/minors', { action: 'confirm', id: k1.me, method: 'email' })).s === 403, 'minor: non-admin cannot use /admin/minors');
  const L = await call(admin, '/admin/minors');
  const row = id => (L.j.minors || []).find(m => m.id === id);
  ok(L.s === 200 && L.j.deadlineDays === 5 && row(k1.me) && row(k1.me).status === 'pending' && row(k1.me).guardian.email === U14.gemail && row(k1.me).email === k1.email, 'minor: admin list shows pending with guardian email');
  ok(!row(admin.me), 'minor: 14+ members not listed');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: k1.me })).s === 400, 'minor: confirm needs method');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: admin.me, method: 'email' })).s === 404, 'minor: confirm on 14+ member refused');
  ok((await call(admin, '/admin/minors', { action: 'delete', id: k1.me }, { origin: 'https://evil.example' })).s === 403, 'minor: cross-site admin action refused');
  const nowKst = new Date(Date.now() + 9 * 3600e3 - 60e3).toISOString().slice(0, 16), futKst = new Date(Date.now() + 9 * 3600e3 + 3 * 3600e3).toISOString().slice(0, 16);
  ok((await call(admin, '/admin/minors', { action: 'mailsent', id: k1.me })).s === 400 && (await call(admin, '/admin/minors', { action: 'mailsent', id: k1.me, sentAt: futKst })).s === 400, 'minor: mail-sent record needs past send time');
  const ms = await call(admin, '/admin/minors', { action: 'mailsent', id: k1.me, sentAt: nowKst, ref: '보낸편지함', memo: '내부메모-발송' });
  ok(ms.s === 200 && ms.j.minors.find(m => m.id === k1.me).mailSent.to === U14.gemail && ms.j.minors.find(m => m.id === k1.me).mailSent.by === 'admin@test.local', 'minor: mail-sent evidence (time·to·admin) recorded');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: k1.me, method: 'email', memo: 'x' })).s === 400, 'minor: email confirm needs reply time');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: k1.me, method: 'email', replyAt: nowKst, ref: '받은편지함' })).s === 400, 'minor: email confirm needs reply sender');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: k1.me, method: 'email', replyAt: nowKst, replyFrom: U14.gemail })).s === 400, 'minor: email confirm needs mail storage reference');
  const cf = await call(admin, '/admin/minors', { action: 'confirm', id: k1.me, method: 'email', replyAt: nowKst, replyFrom: U14.gemail, ref: "받은편지함 'Re: [Feedup]'", memo: '내부메모-확인' });
  const ce = cf.j.minors.find(m => m.id === k1.me).confirmEv || {};
  ok(ce.replyFrom === U14.gemail && ce.matches === true && ce.ref && ce.by === 'admin@test.local' && Number.isFinite(ce.replyAt) && ce.memo === '내부메모-확인', 'minor: confirm evidence (reply time·sender·storage·admin·method) kept for admin');
  const kst = JSON.stringify((await call(k1, '/state')).j);
  ok(!kst.includes('내부메모') && !kst.includes('admin@test.local') && !kst.includes('받은편지함') && !kst.includes('gproof'), 'minor: child cannot see admin memo·admin email·evidence');
  const kc = (await call(k1, '/state')).j.consents[k1.me];
  ok(kc.gstatus === 'confirmed' && kc.gconfirm && Object.keys(kc.gconfirm).sort().join() === 'at,method,version', 'minor: child consent shows only status·time·method·version');
  ok(cf.s === 200 && cf.j.minors.find(m => m.id === k1.me).status === 'confirmed' && cf.j.minors.find(m => m.id === k1.me).gconfirm.method === 'email', 'minor: admin confirms');
  ok((await call(k1, '/code', { sport: 'golf' })).s === 200, 'minor: confirmed can write');
  ok((await call(admin, '/admin/minors', { action: 'delete', id: k1.me })).s === 400, 'minor: confirmed member cannot be cancelled here');
  const rj = await call(admin, '/admin/minors', { action: 'reject', id: k2.me, memo: '5일 미회신' });
  const r2 = rj.j.minors.find(m => m.id === k2.me);
  ok(rj.s === 200 && r2.status === 'rejected' && r2.guardian === null, 'minor: reject wipes guardian info');
  ok((await call(k2, '/code', { sport: 'golf' })).s === 403, 'minor: rejected still blocked');
  ok((await call(admin, '/admin/minors', { action: 'confirm', id: k2.me, method: 'email', replyAt: nowKst, replyFrom: U14.gemail, ref: 'x' })).s === 400, 'minor: cannot confirm after reject (no guardian)');
  ok((await call(k2, '/consent/guardian', { gname: '보호자', gemail: U14.gemail })).s === 403, 'minor: rejected new signup cannot self-restart (support only)');
  const dl = await call(admin, '/admin/minors', { action: 'delete', id: k2.me });
  ok(dl.s === 200 && !dl.j.minors.find(m => m.id === k2.me), 'minor: admin cancels signup');
  ok((await call(k2, '/state')).s === 401, 'minor: cancelled account session gone');
  const lg = await call({ ip: '10.7.9.9' }, '/auth/login', { email: k2.email, password: PW });
  ok(lg.s !== 200, 'minor: cancelled account cannot log in');
  ok((await call(k3, '/account/delete', { password: PW })).s === 200, 'minor: pending can delete own account');
  ok((await call(admin, '/admin/minors', { action: 'bogus', id: k1.me })).s === 400, 'minor: unknown action refused');
}

console.log(`\n결과: 통과 ${pass} / 실패 ${failN}`);
if (failN) { console.log(fails.join('\n')); process.exit(1); }
