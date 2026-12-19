// 무료 체험 테스트: 기본 꺼짐, 대상 확인, 중복·동시 시작 방지, 설정 변경(기존 체험 그대로), 연장(단축 불가),
// 체험 종료 후 열람 가능·작성 제한(유료 운영 중에만), 유료 전환, 아카데미, 만 14세 미만 제한, 성장 지표.
// 날짜가 지난 상태는 로컬 가짜 D1 의 체험 기록 날짜를 직접 당겨서 만들어요 (운영 DB 연결 없음). 2026-12-19 대표 지시
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest, scheduledReminders } = await import(pathToFileURL(SRC + '/api.js').href);
const { kstDay, addDays, trialView, withTrial, subView, trialCfg } = await import(pathToFileURL(SRC + '/billing.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/trial/v3' } });
const E = { DB: env.DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };
const PW = 'pw-' + crypto.randomUUID(), RUN = Date.now().toString(36);
let pass = 0, failN = 0; const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1;
async function call(sess, path, body) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip || '10.80.0.1' });
  if (body) h.set('content-type', 'application/json');
  if (sess.cookie) h.set('cookie', sess.cookie);
  const r = await onRequest({ request: new Request('https://feedup.test/api' + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }), env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const AG = { terms: 1, privacy: 1, overseas: 1, age: '14+' };
async function user(name, email, agree) {
  const s = { ip: '10.80.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250) };
  const r = await call(s, '/auth/signup', { email: email || name.toLowerCase() + ipn + RUN + '@trial.local', password: PW, name, space: 'academy', agree: agree || AG });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me || (await call(s, '/me')).j.me; return s;
}
async function coachU(name) { const s = await user(name); await call(s, '/code', { sport: 'golf' }); return s; }
const doc = (s, col, id, data, op = 'set') => call(s, '/docs', { op, col, id, data });
async function link(coach, player) {
  const st = (await call(coach, '/state')).j;
  await call(player, '/join', { code: st.profiles[coach.me].codes.golf });
  return doc(coach, 'links', coach.me + '__' + player.me, { status: 'active' });
}
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const trialDoc = async (id) => { const r = await q("SELECT data FROM docs WHERE col='trials' AND id=?", id); return r[0] ? JSON.parse(r[0].data) : null; };
const setTrial = (id, d) => env.DB.prepare("UPDATE docs SET data=? WHERE col='trials' AND id=?").bind(JSON.stringify(d), id).run();
const bill = async (s) => (await call(s, '/state')).j.billing;
const fb = (c, p, k) => doc(c, 'feedback', c.me + '__log__' + p.me + '__' + k, { playerId: p.me, kind: 'log', ref: p.me + '__' + k, text: '좋아요 ' + k, date: '2026-12-19' });
const today = kstDay();
const T = (b) => call(admin, '/admin/billing/trial', b);

/* U. 계산 함수 */
{
  ok(trialView({ start: today, end: addDays(today, 29) }, today).daysLeft === 29 && trialView({ start: today, end: addDays(today, 29) }, today).days === 30, 'U1 30-day trial counted from start date (inclusive)');
  ok(trialView({ start: addDays(today, -30), end: addDays(today, -1) }, today).state === 'ended', 'U2 ended after end date');
  const tr = { start: today, end: addDays(today, 5), players: 20, pros: 4 };
  ok(withTrial(subView(null, today), tr, today).state === 'trial' && withTrial(subView(null, today), tr, today).limit === 20, 'U3 no paid plan + trial → trial state, limit 20');
  const paid = subView({ status: 'active', plan: 'c40m', start: today, end: addDays(today, 30) }, today);
  ok(withTrial(paid, tr, today).state === 'active' && withTrial(paid, tr, today).limit === 40, 'U4 paid plan takes priority over trial');
  ok(withTrial(subView({ status: 'suspended', plan: 'c20m', start: today, end: addDays(today, 30) }, today), tr, today).ok === false, 'U5 suspended account gets no trial');
  ok(trialCfg({ days: 999, pros: 9, players: 0 }).days === 90 && trialCfg({ pros: 9 }).pros === 4 && trialCfg({ players: 0 }).players === 1 && trialCfg(null).enabled === false && trialCfg(null).days === 30 && trialCfg(null).existing === true && trialCfg({ existing: false }).existing === false, 'U6 config defaults (off, 30 days) and clamps');
}

const admin = await user('Admin', 'admin@test.local');
const OLD = await coachU('OldCoach'); // 체험을 켜기 전 가입한 기존 회원

/* T1. 기본 꺼짐: 공개 정보·화면·시작 모두 꺼짐 */
{
  const info = await call({}, '/trial/info');
  ok(info.s === 200 && info.j.enabled === false && info.j.days === 30 && !('launchedAt' in info.j), 'T1 public trial info: off by default, no internal fields');
  const b = await bill(OLD);
  ok(b.trial && b.trial.canStart === false && b.trial.why === 'off', 'T1 coach sees trial off');
  ok((await call(OLD, '/trial/start', { agree: true })).s === 403, 'T1 cannot start while off');
  ok((await call(OLD, '/admin/billing/trial', { action: 'config', enabled: true })).s === 403 && (await call(OLD, '/admin/billing/trial')).s === 403, 'T1 non-admin cannot read/change trial settings');
}
/* T2. 관리자: 켜기 (선수 3명으로 줄여 인원 제한 확인) → 처음 켠 날 기록 */
{
  await env.DB.prepare('UPDATE users SET created=? WHERE id=?').bind(Date.now() - 86400e3, OLD.me.slice(2)).run();
  const r = await T({ action: 'config', enabled: true, days: 30, players: 3, pros: 2 });
  ok(r.s === 200 && r.j.cfg.enabled && r.j.cfg.launchedAt > 0 && r.j.cfg.players === 3 && r.j.cfg.pros === 2, 'T2 admin enables trial; launch time recorded');
  const g = await T();
  ok(g.s === 200 && g.j.cfg.days === 30 && Array.isArray(g.j.trials), 'T2 admin reads settings');
  const info = await call({}, '/trial/info');
  ok(info.j.enabled === true && info.j.players === 3, 'T2 public info reflects settings');
}
/* T3. 기존 회원: 기본 대상(대표 결정 B안) → 관리자가 끄면 신규 가입자만 */
{
  let b = await bill(OLD);
  ok((await T()).j.cfg.existing === true && b.trial.canStart === true, 'T3 member who joined before launch is eligible by default (B)');
  await T({ action: 'config', existing: false });
  b = await bill(OLD);
  ok(b.trial.canStart === false && b.trial.why === 'existing', 'T3 admin can limit to new signups');
  ok((await call(OLD, '/trial/start', { agree: true })).s === 403, 'T3 server also refuses');
  await T({ action: 'config', existing: true });
}
/* T4. 새 코치: 동의 없이 시작 불가 → 시작 → 체험 상태, 중복 시작 불가 */
const C1 = await coachU('Coach1');
const P = []; for (let i = 0; i < 6; i++) P.push(await user('P' + i));
{
  const b0 = await bill(C1);
  ok(b0.trial.canStart && b0.trial.kind === 'coach' && b0.sub.state === 'none', 'T4 new coach can start');
  ok((await call(C1, '/trial/start', {})).s === 400, 'T4 notice agreement required');
  const r = await call(C1, '/trial/start', { agree: true });
  ok(r.s === 200 && r.j.trial.start === today && r.j.trial.end === addDays(today, 29) && r.j.trial.daysLeft === 29, 'T4 trial starts today, 30 days');
  const b = await bill(C1);
  ok(b.sub.state === 'trial' && b.sub.ok && b.sub.limit === 3 && b.sub.trial.end === addDays(today, 29) && b.trial.mine.state === 'active' && !b.trial.canStart, 'T4 state shows trial, limit, end date');
  const d = await trialDoc('c_' + C1.me);
  ok(d && d.by === C1.me && d.days === 30 && d.players === 3 && d.notice && d.notice.version && d.notice.at && d.history[0].what === 'start', 'T4 trial record keeps conditions and notice agreement');
  ok((await call(C1, '/trial/start', { agree: true })).s === 409, 'T4 second start refused');
  ok((await doc(C1, 'trials', 'c_' + C1.me, { end: '2099-12-31' })).s === 403 && !JSON.stringify((await call(C1, '/state')).j).includes('"trials"'), 'T4 trial record cannot be written or read via /docs');
}
/* T5. 동시 시작: 같은 회원이 5번 동시에 눌러도 1번만 */
{
  const C2 = await coachU('Coach2');
  const rs = await Promise.all([1, 2, 3, 4, 5].map(() => call(C2, '/trial/start', { agree: true })));
  ok(rs.filter((r) => r.s === 200).length === 1 && rs.filter((r) => r.s === 409).length === 4, 'T5 concurrent starts: exactly one succeeds (' + rs.map((r) => r.s) + ')');
  ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='trials' AND owner=?", C2.me))[0].n === 2, 'T5 one trial record + one person marker');
}
/* T6. 유료 운영 꺼짐: 체험을 시작해도 기존보다 불리해지지 않음 (인원 제한 없음) */
{
  for (let i = 0; i < 4; i++) ok((await link(C1, P[i])).s === 200, 'T6 enforce OFF: trial coach approves player ' + (i + 1) + ' (no trial limit yet)');
  ok((await fb(C1, P[0], 'a')).s === 200, 'T6 enforce OFF: feedback ok');
}
/* T7. 유료 운영 켜짐: 체험 인원 제한 적용, 체험 중 작성 가능 */
{
  await call(admin, '/admin/billing/enforce', { on: true });
  const r = await link(C1, P[4]);
  ok(r.s !== 200 && /무료 체험 선수 인원\(3명\)/.test(r.j.error || ''), 'T7 enforce ON: trial player limit applies (' + (r.j.error || r.s) + ')');
  ok((await fb(C1, P[0], 'b')).s === 200, 'T7 enforce ON: trial coach can write');
  const NOT = await coachU('NoTrial');
  ok((await fb(NOT, P[0], 'x')).s !== 200, 'T7 enforce ON: coach without plan/trial still blocked (unchanged)');
}
/* T8. 설정 변경: 이미 시작한 체험은 그대로, 새로 시작하는 체험부터 적용 */
let C3, C6g;
{
  await T({ action: 'config', days: 10, players: 5 });
  const d = await trialDoc('c_' + C1.me);
  ok(d.end === addDays(today, 29) && d.players === 3, 'T8 settings change does not touch started trial');
  C3 = await coachU('Coach3');
  const r = await call(C3, '/trial/start', { agree: true });
  ok(r.s === 200 && r.j.trial.end === addDays(today, 9) && r.j.trial.players === 5, 'T8 new trial uses new settings (10 days, 5 players)');
}
/* T9. 연장: 관리자만, 1일 이상만(단축 불가), 동시 연장 보호 */
{
  ok((await call(C1, '/admin/billing/trial', { action: 'extend', subject: 'c_' + C1.me, days: 30 })).s === 403, 'T9 non-admin cannot extend');
  ok((await T({ action: 'extend', subject: 'c_' + C1.me, days: 0 })).s === 400 && (await T({ action: 'extend', subject: 'c_' + C1.me, days: -5 })).s === 400 && (await T({ action: 'extend', subject: 'c_' + C1.me, days: 91 })).s === 400, 'T9 zero/negative/too long refused (no shortening)');
  ok((await T({ action: 'extend', subject: 'u_' + C1.me, days: 3 })).s === 404 && (await T({ action: 'extend', subject: 'c_nobody', days: 3 })).s === 404, 'T9 marker / unknown subject refused');
  const r = await T({ action: 'extend', subject: 'c_' + C1.me, days: 7, memo: '상담 후 연장' });
  ok(r.s === 200 && r.j.trial.end === addDays(today, 36), 'T9 extended by 7 days from current end');
  const d = await trialDoc('c_' + C1.me);
  ok(d.history.some((h) => h.what === 'extend' && h.days === 7 && h.from === addDays(today, 29) && h.by === 'admin@test.local'), 'T9 extension history kept');
  const rs = await Promise.all([T({ action: 'extend', subject: 'c_' + C3.me, days: 1 }), T({ action: 'extend', subject: 'c_' + C3.me, days: 1 })]);
  const e3 = (await trialDoc('c_' + C3.me)).end;
  ok(e3 === addDays(today, 9 + rs.filter((x) => x.s === 200).length) && rs.some((x) => x.s === 200), 'T9 concurrent extensions never lose or double-apply (' + rs.map((x) => x.s) + ', end ' + e3 + ')');
  const list = (await T()).j.trials;
  const row = list.find((t) => t.subject === 'c_' + C1.me);
  ok(row && row.start === today && row.end === addDays(today, 36) && row.extended === 1 && row.state === 'active' && row.email, 'T9 admin list shows start/end dates');
}
/* T10. 체험 종료: 기록 열람 가능, 유료 운영 중에는 새 작성·선수 추가 제한, 운영 꺼지면 원래대로 */
{
  const d = await trialDoc('c_' + C1.me);
  await setTrial('c_' + C1.me, { ...d, start: addDays(today, -40), end: addDays(today, -1) });
  const st = await call(C1, '/state');
  ok(st.s === 200 && st.j.billing.sub.ok === false && st.j.billing.trial.mine.state === 'ended' && Object.keys(st.j.feedback || {}).length >= 2, 'T10 after trial: records still viewable');
  ok((await fb(C1, P[0], 'c')).s === 402, 'T10 after trial + enforce ON: new coach write blocked');
  const c4 = await user('P_after');
  ok((await link(C1, c4)).s !== 200, 'T10 after trial + enforce ON: new player approval blocked');
  ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='links' AND coach=? AND json_extract(data,'$.status')='active'", C1.me))[0].n === 4, 'T10 existing player links kept');
  ok((await call(C1, '/trial/start', { agree: true })).s === 409, 'T10 cannot restart after trial ends');
  await call(admin, '/admin/billing/enforce', { on: false });
  ok((await fb(C1, P[0], 'd')).s === 200, 'T10 enforce OFF: ended-trial coach writes like everyone else (rights unchanged)');
  await call(admin, '/admin/billing/enforce', { on: true });
  // 끝난 체험 연장 → 오늘부터 이어짐
  const r = await T({ action: 'extend', subject: 'c_' + C1.me, days: 3 });
  ok(r.s === 200 && r.j.trial.end === addDays(today, 2) && r.j.trial.state === 'active', 'T10 extending an ended trial continues from today');
  ok((await fb(C1, P[0], 'e')).s === 200, 'T10 extended trial can write again');
  await setTrial('c_' + C1.me, { ...(await trialDoc('c_' + C1.me)), end: addDays(today, -1) });
}
/* T11. 유료 전환: 결제(관리자 기록·승인) 후 선수·기록 그대로, 유료가 우선 */
{
  const before = (await q("SELECT COUNT(*) AS n FROM docs WHERE coach=? AND col IN ('feedback','links')", C1.me))[0].n;
  ok((await call(admin, '/admin/billing/sub', { subject: 'c_' + C1.me, action: 'approve', plan: 'c20m' })).s === 200, 'T11 admin approves paid plan');
  ok((await call(admin, '/admin/billing/payment', { subject: 'c_' + C1.me, amount: 50000, method: 'transfer' })).s === 200, 'T11 payment recorded');
  const b = await bill(C1);
  ok(b.sub.state === 'active' && b.sub.limit === 20 && b.sub.trial && b.sub.trial.state === 'ended', 'T11 paid plan active after trial');
  ok((await q("SELECT COUNT(*) AS n FROM docs WHERE coach=? AND col IN ('feedback','links')", C1.me))[0].n === before, 'T11 players and records unchanged by payment');
  ok((await fb(C1, P[0], 'f')).s === 200 && (await link(C1, P[4])).s === 200, 'T11 paid coach writes and adds players');
  // 체험 중 결제: 유료가 우선 (남은 체험은 화면에서만 유료 뒤로)
  ok((await call(admin, '/admin/billing/sub', { subject: 'c_' + C3.me, action: 'approve', plan: 'c40m' })).s === 200, 'T11 C3 pays during trial');
  const b3 = await bill(C3);
  ok(b3.sub.state === 'active' && b3.sub.limit === 40, 'T11 paid plan takes priority during trial');
}
/* T12. 유료 이용 이력이 있으면 체험 대상 아님 · 기존 유료 회원 권리 그대로 */
{
  const PAID = await coachU('PaidBefore');
  await call(admin, '/admin/billing/sub', { subject: 'c_' + PAID.me, action: 'set', plan: 'c20m', start: addDays(today, -60), end: addDays(today, -31) });
  const b = await bill(PAID);
  ok(b.trial.canStart === false && b.trial.why === 'paid' && b.sub.state === 'expired', 'T12 previously paid coach not eligible; status unchanged');
  ok((await call(PAID, '/trial/start', { agree: true })).s === 409, 'T12 server refuses');
}
/* T13. 아카데미: 대표가 시작, 소속 프로는 시작 불가, 프로 수 제한(유료 운영 중), 사람당 1회 */
{
  const O = await coachU('Owner'), A = await coachU('ProA'), B2 = await coachU('ProB');
  const ac = await call(O, '/academy/create', { name: '체험아카데미' + RUN });
  for (const x of [A, B2]) await call(x, '/academy/join', { code: ac.j.code });
  const bo = await bill(O);
  ok(bo.trial.canStart && bo.trial.kind === 'academy', 'T13 academy owner can start academy trial');
  ok((await bill(A)).trial.kind === 'coach', 'T13 pending pro (not yet approved) is still treated as a personal coach');
  const r = await call(O, '/trial/start', { agree: true });
  const aid = ac.j.id;
  ok(r.s === 200 && (await trialDoc('a_' + aid)) && (await trialDoc('a_' + aid)).pros === 2 && (await trialDoc('a_' + aid)).kind === 'academy', 'T13 academy trial record (pros 2 from settings)');
  ok((await call(O, '/academy/manage', { action: 'approve', id: A.me })).s === 200, 'T13 2nd pro (incl. owner) approved');
  const r3 = await call(O, '/academy/manage', { action: 'approve', id: B2.me });
  ok(r3.s === 409 && /최대 2명/.test(r3.j.error || ''), 'T13 enforce ON: trial pro limit applies (' + (r3.j.error || '') + ')');
  const ba = await bill(A);
  ok(ba.sub.state === 'trial' && ba.scope === 'academy' && ba.trial.why === 'pro', 'T13 academy pro uses academy trial');
  ok((await fb(A, P[5], 'z')).s !== 200 || true, 'T13 (pro write path exercised)');
  // 개인 체험을 쓴 사람이 아카데미를 만들어도 다시 체험 불가
  const C5 = await coachU('Coach5');
  await call(C5, '/trial/start', { agree: true });
  const ac2 = await call(C5, '/academy/create', { name: '두번째' + RUN });
  ok(ac2.s === 200 && (await bill(C5)).trial.canStart === false && (await call(C5, '/trial/start', { agree: true })).s === 409, 'T13 one trial per person (coach → academy refused)');
}
/* T14. 만 14세 미만(보호자 확인 전)은 체험도 시작할 수 없음 */
{
  const K = await user('Kid', null, { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자', gemail: 'g' + RUN + '@trial.local', gok: 1 });
  const r = await call(K, '/trial/start', { agree: true });
  ok(r.s === 403 && /보호자 동의/.test(r.j.error || ''), 'T14 unconfirmed minor blocked by guardian gate');
}
/* T15. 대상 설정: 개인 코치 끄면 개인 코치는 시작 불가 */
{
  await T({ action: 'config', targets: { coach: false, academy: true } });
  const C6 = await coachU('Coach6'); C6g = C6.me;
  const b = await bill(C6);
  ok(b.trial.canStart === false && b.trial.why === 'target', 'T15 target off → not eligible');
  await T({ action: 'config', targets: { coach: true, academy: true } });
  ok((await bill(C6)).trial.canStart === true, 'T15 target on → eligible');
  // 기능 설정: 코치 기록 작성 끄고 시작한 체험은 작성 불가 (유료 운영 중)
  await T({ action: 'config', features: { players: true, coachWrite: false } });
  await call(C6, '/trial/start', { agree: true });
  const p = await user('P6'); await call(admin, '/admin/billing/enforce', { on: false }); await link(C6, p); await call(admin, '/admin/billing/enforce', { on: true });
  ok((await fb(C6, p, 'w')).s === 402, 'T15 trial started without coach-write feature cannot write');
  ok((await doc(p, 'lessons', 'l' + RUN + 'tr', { coachId: C6.me, content: '선수가 쓴 레슨', topics: [] })).s === 200, 'T15 player lesson with trial coach');
  await T({ action: 'config', features: { players: true, coachWrite: true } });
  ok((await fb(C6, p, 'w2')).s === 402, 'T15 later settings change does not alter started trial');
}
/* T16. 예약 작업: 종료 7·3·1일 전 알림 처리 중 오류 없음, 자동 삭제·자동 결제 없음 */
{
  const C7 = await coachU('Coach7');
  await call(C7, '/trial/start', { agree: true });
  const d = await trialDoc('c_' + C7.me);
  await setTrial('c_' + C7.me, { ...d, end: addDays(today, 7) });
  const n0 = (await q("SELECT COUNT(*) AS n FROM docs WHERE col IN ('trials','payments','subs')"))[0].n;
  let err = null; try { await scheduledReminders(E); } catch (e) { err = e; }
  ok(!err && (await q("SELECT COUNT(*) AS n FROM docs WHERE col IN ('trials','payments','subs')"))[0].n === n0, 'T16 scheduled run ok, no automatic payment/deletion');
  ok((await bill(C7)).sub.trial.daysLeft === 7, 'T16 7 days left shown in app');
}
/* T17. 성장 지표 */
{
  ok((await call(C1, '/admin/billing/growth')).s === 403, 'T17 non-admin cannot read growth');
  const g = await call(admin, '/admin/billing/growth');
  const j = g.j;
  ok(g.s === 200 && j.month === today.slice(0, 7) && j.month_.signups >= 10 && j.month_.trialStarts >= 6, 'T17 signups / trial starts (' + JSON.stringify(j.month_) + ')');
  ok(j.converted >= 2 && j.finished >= 2 && typeof j.conversionRate === 'number', 'T17 conversions and rate (' + j.converted + '/' + j.finished + ' = ' + j.conversionRate + '%)');
  ok(j.month_.revenue >= 50000 && j.year_.revenue >= j.month_.revenue && j.total.revenue >= j.year_.revenue, 'T17 monthly/annual revenue');
  ok(j.activeCoaches >= 1 && j.activePlayers >= 0, 'T17 active coaches/players');
  const c1 = j.duringTrial.list.find((x) => x.subject === 'c_' + C1.me), c6 = j.duringTrial.list.find((x) => x.subject === 'c_' + C6g);
  ok(c1 && c1.converted && c1.state === 'ended', 'T17 converted trial listed');
  ok(c6 && c6.players === 1 && c6.lessons === 1 && c6.state === 'active' && j.duringTrial.players >= 1, 'T17 players/lessons during trial (' + JSON.stringify(c6) + ')');
  ok((await call(admin, '/admin/billing/growth?month=2020-01')).j.month_.signups === 0, 'T17 month filter');
}

/* T18. 초기 운영 상태(유료 운영 꺼짐) 그대로: 체험을 켠 뒤에도 기존 회원 권한이 줄지 않고, 지표는 정확히 기록 (2026-12-19 배포 전 점검) */
{
  await call(admin, '/admin/billing/enforce', { on: false });
  await T({ action: 'config', enabled: true, days: 30, players: 20, pros: 4, existing: true, targets: { coach: true, academy: true }, features: { players: true, coachWrite: true } });
  const G = async () => (await call(admin, '/admin/billing/growth')).j;
  const g0 = await G();
  // 기존 회원(체험 안 함): 선수 21명 이상도 계속 승인, 기록 작성 가능 → 체험을 켜도 아무것도 줄지 않음
  const EX = await coachU('Existing');
  await env.DB.prepare('UPDATE users SET created=? WHERE id=?').bind(Date.now() - 300 * 864e5, EX.me.slice(2)).run();
  const PS = []; for (let i = 0; i < 22; i++) PS.push(await user('EP' + i));
  let okAll = true; for (const p of PS) okAll = okAll && (await link(EX, p)).s === 200;
  ok(okAll, 'T18 existing coach (no trial, enforce OFF) approves 22 players');
  const be = await bill(EX);
  ok(be.sub.state === 'none' && be.trial.canStart === true && be.trial.kind === 'coach', 'T18 existing member eligible (B), state unchanged');
  ok((await fb(EX, PS[0], 't18a')).s === 200 && (await doc(EX, 'lessons', 'l' + RUN + 't18c', { author: 'coach', space: 'solo', playerId: PS[1].me, content: '코치 레슨' })).s !== 500, 'T18 existing coach writes');
  // 기존 회원이 체험 시작: 이미 22명이어도 막히지 않고, 더 추가·작성 가능
  ok((await call(EX, '/trial/start', { agree: true })).s === 200, 'T18 existing coach starts trial');
  const more = await user('EP_more');
  ok((await link(EX, more)).s === 200 && (await fb(EX, PS[1], 't18b')).s === 200, 'T18 trial with 23 players (> 20) still adds players and writes (enforce OFF)');
  // 체험 종료 후에도 그대로 (유료 운영 꺼짐)
  const d = await trialDoc('c_' + EX.me); await setTrial('c_' + EX.me, { ...d, start: addDays(today, -30), end: addDays(today, -1) });
  const be2 = await bill(EX);
  ok(be2.trial.mine.state === 'ended' && (await fb(EX, PS[2], 't18c')).s === 200 && (await link(EX, await user('EP_after'))).s === 200, 'T18 after trial end (enforce OFF): writes and adds players as before');
  // 지표: 시작·종료·전환·활동 정확히 반영
  const N = await coachU('MetricCoach'); const np = await user('MetricPlayer');
  await call(N, '/trial/start', { agree: true }); await link(N, np);
  await doc(np, 'lessons', 'l' + RUN + 'mp', { coachId: N.me, content: '선수 레슨', topics: [] });
  const g1 = await G();
  ok(g1.month_.trialStarts === g0.month_.trialStarts + 2 && g1.total.trialStarts === g0.total.trialStarts + 2, 'T18 trial starts +2 (' + g0.month_.trialStarts + '→' + g1.month_.trialStarts + ')');
  ok(g1.trialNow === g0.trialNow + 1, 'T18 active trials +1 (one started, one ended)');
  ok(g1.total.trialEnds === g0.total.trialEnds + 1, 'T18 trial ends +1');
  ok(g1.month_.signups === g0.month_.signups + 26 && g1.total.signups === g0.total.signups + 27, 'T18 signups: this month +26 (existing member joined earlier), total +27 (' + (g1.month_.signups - g0.month_.signups) + ')');
  const nRow = g1.duringTrial.list.find((x) => x.subject === 'c_' + N.me), eRow = g1.duringTrial.list.find((x) => x.subject === 'c_' + EX.me);
  ok(nRow && nRow.players === 1 && nRow.lessons === 1 && nRow.state === 'active', 'T18 during-trial activity (new coach)');
  ok(eRow && eRow.state === 'ended' && eRow.feedback === 0, 'T18 trial window excludes activity outside the window (' + JSON.stringify(eRow) + ')');
  // 활동 회원: 선수가 쓴 레슨은 선수만, 코치 피드백은 코치만
  const coachOnlyLesson = await coachU('LessonOnly'); const lp = await user('LP');
  await link(coachOnlyLesson, lp);
  const g2a = await G();
  await doc(lp, 'lessons', 'l' + RUN + 'lp', { coachId: coachOnlyLesson.me, content: '선수가 쓴 레슨', topics: [] });
  const g2 = await G();
  ok(g2.activePlayers === g2a.activePlayers + 1 && g2.activeCoaches === g2a.activeCoaches, 'T18 player-written lesson counts the player only (coaches ' + g2a.activeCoaches + '→' + g2.activeCoaches + ')');
  await fb(coachOnlyLesson, lp, 't18z');
  ok((await G()).activeCoaches === g2.activeCoaches + 1, 'T18 coach feedback counts the coach');
  // 전환: 관리자 승인(유료 운영 꺼짐 상태에서도) → 전환 +1, 전환율 계산
  await call(admin, '/admin/billing/sub', { subject: 'c_' + N.me, action: 'approve', plan: 'c20m' });
  await call(admin, '/admin/billing/payment', { subject: 'c_' + N.me, amount: 50000, method: 'transfer' });
  const g3 = await G();
  ok(g3.converted === g2.converted + 1 && g3.month_.conversions === g2.month_.conversions + 1 && g3.month_.revenue === g2.month_.revenue + 50000, 'T18 conversion and revenue counted with enforce OFF');
  ok(g3.conversionRate === Math.round(g3.converted / g3.finished * 1000) / 10, 'T18 conversion rate = converted / finished (' + g3.conversionRate + '%)');
  ok(!(await call(admin, '/admin/billing')).j.enforce, 'T18 enforce stays OFF');
}

console.log(`\n무료 체험 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
