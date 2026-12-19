// PT(트레이너·회원) 핵심 기능 회귀 테스트 (2026-12-19 정식 출시 전 점검): 가입, 트레이너 코드·연결 요청·승인, 종목 섞임 차단,
// 회원 기록(운동·식단·통증)·트레이너 기록(수업·일정·피드백·회원권)·인바디 권한, 사진·영상 업로드·열람·차단·삭제, 연결 해제,
// 무료 체험·요금제 적용 범위(현재 동작 기록). 무료 체험 켬·유료 운영 꺼짐 상태. 로컬 가짜 D1·R2 만 사용 (운영 연결 없음)
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest, scheduledReminders } = await import(pathToFileURL(SRC + '/api.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/pt/v3' } });
const E = { DB: env.DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };
const PW = 'pw-' + crypto.randomUUID(), RUN = Date.now().toString(36);
let pass = 0, failN = 0; const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1;
async function raw(sess, path, { method, body, type } = {}) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip || '10.95.0.1' });
  if (type) h.set('content-type', type);
  if (sess.cookie) h.set('cookie', sess.cookie);
  const r = await onRequest({ request: new Request('https://feedup.test/api' + path, { method: method || (body ? 'POST' : 'GET'), headers: h, body }), env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = m[1] ? 'fu_sess=' + m[1] : ''; }
  return r;
}
async function call(sess, path, body, method) {
  const r = await raw(sess, path, { method, body: body ? JSON.stringify(body) : undefined, type: body ? 'application/json' : null });
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const AG = { terms: 1, privacy: 1, overseas: 1, age: '14+' };
async function user(name, app) {
  const s = { ip: '10.95.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250), email: name.toLowerCase() + ipn + RUN + '@pt.local' };
  const r = await call(s, '/auth/signup', { email: s.email, password: PW, name, space: 'academy', app, agree: AG });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me || (await call(s, '/me')).j.me; return s;
}
const doc = (s, id, data, op = 'set') => call(s, '/docs', { op, col: 'ptdocs', id, data });
const getDoc = async (col, id) => { const r = (await env.DB.prepare('SELECT data FROM docs WHERE col=? AND id=?').bind(col, id).all()).results || []; return r[0] ? JSON.parse(r[0].data) : null; };
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const MP4 = new Uint8Array(64).fill(7);
const id = (k, n) => k + '_' + RUN + n;

const A = { ip: '10.95.9.1', email: 'admin@test.local' };
await call(A, '/auth/signup', { email: A.email, password: PW, name: '관리자', space: 'academy', agree: AG }); A.me = (await call(A, '/me')).j.me;
ok((await call(A, '/admin/billing/trial', { action: 'config', enabled: true, existing: true })).s === 200 && (await call(A, '/admin/billing')).j.enforce === false, 'setup: trial ON (B), enforce OFF');

/* P1. PT 가입: 종목 PT, 골프 공간 없음 */
const T = await user('Trainer', 'pt'), M = await user('Member', 'pt'), X = await user('Stranger', 'pt'), G = await user('GolfPlayer');
let p = await getDoc('profiles', T.me);
ok(p && JSON.stringify(p.sports) === '["pt"]' && p.space === null && (p.field.id || p.field) === 'pt', 'P1 PT signup → sports [pt], no golf space');
ok(JSON.stringify((await getDoc('profiles', G.me)).sports) === '["golf"]', 'P1 golf signup unchanged');

/* P2. 트레이너 코드·연결 요청·승인, 종목 섞임 차단 */
ok((await call(T, '/code', { sport: 'golf' })).s === 403, 'P2 PT-only trainer cannot make golf code');
const code = (await call(T, '/code', { sport: 'pt' })).j.code;
ok(/^[A-Z2-9]{6}$/.test(code || '') && (await getDoc('profiles', T.me)).codes.pt === code, 'P2 trainer PT code');
ok((await call(G, '/join', { code })).s === 409, 'P2 golf-only account cannot join PT trainer');
ok((await call(M, '/join', { code: 'ZZZZZZ' })).s === 404, 'P2 wrong code refused');
ok((await call(M, '/join', { code: code.toLowerCase() })).s === 200, 'P2 member joins (case-insensitive)');
const LID = T.me + '__' + M.me + '__pt';
ok((await getDoc('links', LID)).status === 'pending' && (await getDoc('links', LID)).sport === 'pt', 'P2 pending PT link');
ok((await call(M, '/join', { code })).s === 409, 'P2 duplicate request refused');
ok((await doc(T, id('session', 1), { memberId: M.me, date: '2026-12-19', memo: 'x' })).s === 403, 'P2 trainer cannot write before approval');
ok((await call(T, '/docs', { op: 'set', col: 'links', id: LID, data: { status: 'active' } })).s === 200 && (await getDoc('links', LID)).status === 'active', 'P2 trainer approves');
ok((await call(X, '/docs', { op: 'set', col: 'links', id: LID, data: { status: 'active' } })).s === 403, 'P2 stranger cannot approve');
const gcode = (await call(G, '/code', { sport: 'golf' })).j.code;
ok((await call(M, '/join', { code: gcode })).s === 409, 'P2 PT-only member cannot join golf coach');

/* P3. 기록 권한: 회원(운동·식단·통증), 트레이너(수업·일정·피드백·회원권), 둘 다(인바디) */
ok((await doc(M, id('log', 1), { memberId: M.me, date: '2026-12-19', items: [{ name: '스쿼트', sets: 3 }] })).s === 200, 'P3 member writes workout log');
ok((await doc(M, id('meal', 1), { memberId: M.me, date: '2026-12-19', memo: '닭가슴살' })).s === 200, 'P3 member writes meal');
ok((await doc(M, id('pain', 1), { memberId: M.me, date: '2026-12-19', part: '허리' })).s === 200, 'P3 member writes pain');
ok((await doc(T, id('log', 2), { memberId: M.me, date: '2026-12-19' })).s === 403, 'P3 trainer cannot write member workout log');
ok((await doc(T, id('pain', 1), { memo: '확인' })).s === 200 && (await getDoc('ptdocs', id('pain', 1))).seen === true && (await getDoc('ptdocs', id('pain', 1))).part === '허리', 'P3 trainer marks pain seen only');
ok((await doc(T, id('log', 1), {}, 'delete')).s === 403 && !!(await getDoc('ptdocs', id('log', 1))), 'P3 trainer cannot delete member log');
for (const k of ['session', 'class', 'fb', 'pkg']) ok((await doc(T, id(k, 1), { memberId: M.me, date: '2026-12-20', time: '19:00', memo: k })).s === 200, 'P3 trainer writes ' + k);
ok((await doc(M, id('session', 2), { memberId: M.me, date: '2026-12-19' })).s === 403, 'P3 member cannot write session');
ok((await doc(M, id('fb', 1), { memo: '바꿈' })).s === 403 && (await getDoc('ptdocs', id('fb', 1))).memo === 'fb', 'P3 member cannot edit trainer feedback');
ok((await doc(M, id('inbody', 1), { memberId: M.me, date: '2026-12-19', weight: 70 })).s === 200 && (await doc(T, id('inbody', 2), { memberId: M.me, date: '2026-12-19', weight: 71 })).s === 200, 'P3 inbody by member and trainer');
ok((await doc(T, id('inbody', 1), { weight: 99 })).s === 403, 'P3 trainer cannot edit member inbody');
ok((await doc(X, id('log', 3), { memberId: M.me, date: '2026-12-19' })).s === 403 && (await doc(X, id('session', 3), { memberId: M.me })).s === 403, 'P3 stranger blocked');
ok((await doc(T, id('cex', 1), { name: '내 운동', part: '하체' })).s === 200 && (await doc(X, id('cex', 1), { name: 'x' })).s === 403, 'P3 trainer custom exercise, others cannot edit');
ok((await doc(M, 'bad id', {})).s === 403, 'P3 invalid id refused');
const sm = (await call(M, '/state')).j.ptdocs || {}, stT = (await call(T, '/state')).j.ptdocs || {}, sx = (await call(X, '/state')).j.ptdocs || {};
ok(sm[id('session', 1)] && sm[id('fb', 1)] && sm[id('log', 1)], 'P3 member sees own and trainer records');
ok(stT[id('log', 1)] && stT[id('meal', 1)] && stT[id('session', 1)], 'P3 trainer sees member records');
ok(!sx[id('log', 1)] && !sx[id('session', 1)], 'P3 stranger sees nothing');

/* P4. 사진·영상 */
const up = await raw(T, '/ptmedia?member=' + M.me, { method: 'POST', body: PNG, type: 'image/png' }), uj = await up.json();
ok(up.status === 200 && uj.key.startsWith('pt/' + M.me + '/' + T.me + '/') && uj.type === 'image', 'P4 trainer uploads member photo');
ok((await raw(X, '/ptmedia?member=' + M.me, { method: 'POST', body: PNG, type: 'image/png' })).status === 403, 'P4 stranger cannot upload for member');
ok((await raw(M, '/ptmedia', { method: 'POST', body: new Uint8Array(8), type: 'application/pdf' })).status === 400, 'P4 non image/video refused');
const mv = await raw(M, '/ptmedia', { method: 'POST', body: MP4, type: 'video/mp4' }), mj = await mv.json();
ok(mv.status === 200 && mj.type === 'video' && mj.key.startsWith('pt/' + M.me + '/' + M.me + '/'), 'P4 member uploads own video');
ok((await doc(T, id('session', 1), { date: '2026-12-20', memo: '사진', media: [{ key: uj.key, type: 'image' }, { key: 'pt/' + X.me + '/x/evil.png', type: 'image' }] })).s === 200, 'P4 attach to session');
ok(JSON.stringify((await getDoc('ptdocs', id('session', 1))).media) === JSON.stringify([{ key: uj.key, type: 'image', ex: '' }]), 'P4 foreign media key dropped');
ok((await raw(M, '/media/' + encodeURIComponent(uj.key))).status === 200 && (await raw(T, '/media/' + encodeURIComponent(mj.key))).status === 200, 'P4 member and trainer view media');
ok((await raw(X, '/media/' + encodeURIComponent(uj.key))).status === 403 && (await raw({}, '/media/' + encodeURIComponent(uj.key))).status === 401, 'P4 stranger 403, logged-out 401');
ok((await doc(T, id('body', 1), { memberId: M.me, date: '2026-12-19', key: uj.key, angle: '측면' })).s === 200 && (await doc(T, id('body', 2), { memberId: M.me, key: 'pt/other/x.png' })).s === 400, 'P4 body photo needs member media key');
const bs = await call(M, '/upload/start', { type: 'video/mp4', size: 6 * 1024 * 1024, kind: 'pt' });
ok(bs.s === 200 && bs.j.key.startsWith('pt/' + M.me + '/' + M.me + '/'), 'P4 big video upload (PT) start');
ok((await call(X, '/upload/start', { type: 'video/mp4', size: 6 * 1024 * 1024, kind: 'pt', member: M.me })).s === 403, 'P4 stranger big upload for member refused');
ok((await doc(T, id('session', 1), {}, 'delete')).s === 200 && (await raw(M, '/media/' + encodeURIComponent(uj.key))).status === 404, 'P4 deleting session removes its photo');

/* P5. 연결 해제 → 트레이너 권한 사라짐, 회원 기록은 유지 */
ok((await call(M, '/docs', { op: 'delete', col: 'links', id: LID })).s === 200, 'P5 member unlinks trainer');
ok((await doc(T, id('session', 4), { memberId: M.me, date: '2026-12-21' })).s === 403 && (await raw(T, '/media/' + encodeURIComponent(mj.key))).status === 403, 'P5 trainer loses write and media access');
ok(!!(await getDoc('ptdocs', id('log', 1))) && (await raw(M, '/media/' + encodeURIComponent(mj.key))).status === 200, 'P5 member keeps own records and media');

/* P6. 무료 체험·요금제 적용 범위 — 현재 동작 기록 (대표 결정 필요: PT 전용 요금·체험 정책 미정)
   PT 트레이너도 '개인 코치'로 보아 30일 체험 시작·개인 코치 이용권 신청이 돼요. 선수 수 한도는 골프 연결에만 걸려요 */
const tr = await call(T, '/trial/start', { agree: true });
ok(tr.s === 200 && tr.j.trial && tr.j.trial.kind === 'coach' && tr.j.trial.days === 30, 'P6 (current) PT trainer can start 30-day trial as personal coach');
const brq = await call(T, '/billing/request', { plan: 'c20m' });
ok(brq.s === 200 && brq.j.sub.state === 'requested', 'P6 (current) PT trainer can request personal coach plan');
ok((await call(T, '/billing/request', { plan: 'c20m', cancel: true })).s === 200, 'P6 plan request cancel');
const gc = await user('GolfCoach'); await call(gc, '/code', { sport: 'golf' });
ok((await call(gc, '/trial/start', { agree: true })).s === 200, 'P6 golf coach trial works in same run');
/* P7. 예약 작업(수업 하루 전 알림 포함)이 PT 일정과 함께 오류 없이 돈다 */
let cronOk = true; try { await scheduledReminders(E); } catch (e) { cronOk = false; console.log(e); }
ok(cronOk, 'P7 scheduled run with PT classes');

/* P8. 성장 지표의 골프·PT 구분 (현재 상태 확인용 출력, 판정 없음) */
{ const g = (await call(A, '/admin/billing/growth')).j;
  console.log('  [지표 확인] 가입 전체 ' + g.total.signups + '명(종목 구분 없음) · 체험 시작 ' + g.total.trialStarts + '건(PT 트레이너 포함, 구분 없음) · 활동 코치 ' + g.activeCoaches + ' · 활동 선수 ' + g.activePlayers + ' (PT 기록은 활동에 안 잡힘: PT 트레이너·회원 활동이 있어도 0 가능)');
  console.log('  [지표 응답 키] ' + Object.keys(g).join(',')); }
console.log(`\nPT 핵심 기능 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
