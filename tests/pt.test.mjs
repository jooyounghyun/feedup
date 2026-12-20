// PT(트레이너·회원) 핵심 기능 회귀 테스트 (2026-12-19 정식 출시 전 점검): 가입, 트레이너 코드·연결 요청·승인, 종목 섞임 차단,
// 회원 기록(운동·식단·통증)·트레이너 기록(수업·일정·피드백·회원권)·인바디 권한, 사진·영상 업로드·열람·차단·삭제, 연결 해제,
// 무료 체험·요금제(골프와 동일), 유료 운영 꺼짐/켬에 따른 인원·기록 규칙, 성장 지표 골프·PT 구분. 로컬 가짜 D1·R2 만 사용 (운영 연결 없음)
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
ok((await call(A, '/admin/billing/trial', { action: 'config', enabled: true, existing: true, players: 2 })).s === 200 && (await call(A, '/admin/billing')).j.enforce === false, 'setup: trial ON (B), enforce OFF');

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

// P3·P4 는 건강 관련 기록(통증·인바디·체형 사진) 일시 중지 전에 쌓인 기존 기록을 재현하려고 잠시 열어 둬요 (P11 에서 닫음)
E.PT_HEALTH_OPEN = '1';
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

/* P11. 건강 관련 기록 새 수집 일시 중지 (대표 지시 2026-12-20): 새로 쓰기·고치기 차단, 기존 기록 보존·열람, 삭제 가능 */
delete E.PT_HEALTH_OPEN;
{ const cnt = async () => ((await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE col='ptdocs' AND player=?").bind(M.me).first()) || {}).n;
  const before = await cnt();
  for (const [who, k] of [[M, 'pain'], [M, 'inbody'], [T, 'inbody'], [T, 'body'], [M, 'body']]) {
    const r = await doc(who, id(k, 30), { memberId: M.me, date: '2026-12-20', part: '무릎', weight: 70, key: mj.key });
    ok(r.s === 403 && /잠시 멈췄/.test(r.j.error || '') && !(await getDoc('ptdocs', id(k, 30))), 'P11 new ' + k + ' blocked (' + (who === M ? 'member' : 'trainer') + ')');
  }
  ok((await doc(M, id('pain', 1), { part: '무릎' })).s === 403 && (await getDoc('ptdocs', id('pain', 1))).part === '허리', 'P11 member cannot edit existing pain');
  ok((await doc(T, id('inbody', 2), { weight: 50 })).s === 403 && (await getDoc('ptdocs', id('inbody', 2))).weight === 71, 'P11 trainer cannot edit existing inbody');
  ok((await doc(T, id('pain', 1), {})).s === 200 && (await getDoc('ptdocs', id('pain', 1))).part === '허리', 'P11 trainer can still mark pain seen');
  ok((await doc(M, id('log', 30), { memberId: M.me, date: '2026-12-20', items: [] })).s === 200 && (await doc(T, id('fb', 30), { memberId: M.me, date: '2026-12-20', memo: 'ok' })).s === 200, 'P11 non-health PT records still work');
  const sM = (await call(M, '/state')).j, sT = (await call(T, '/state')).j, sX = (await call(X, '/state')).j.ptdocs || {};
  const hk = [id('pain', 1), id('inbody', 1), id('inbody', 2), id('body', 1)];
  ok(hk.every((k) => sM.ptdocs[k]) && sM.ptHealthOpen === false, 'P11 member still sees existing health records, app told collection is paused');
  ok(hk.every((k) => sT.ptdocs[k]), 'P11 PT trainer still sees existing health records');
  ok(hk.every((k) => !sX[k]), 'P11 stranger sees no health records');
  ok((await cnt()) === before + 2, 'P11 blocked attempts deleted nothing (' + before + ' → ' + (await cnt()) + ')');
  ok((await doc(T, id('inbody', 1), {}, 'delete')).s === 403 && (await doc(M, id('inbody', 1), {}, 'delete')).s === 200 && !(await getDoc('ptdocs', id('inbody', 1))), 'P11 member can delete own inbody, trainer cannot');
  E.PT_HEALTH_OPEN = '1';
  ok((await doc(M, id('pain', 31), { memberId: M.me, date: '2026-12-20', part: '무릎' })).s === 200 && (await call(M, '/state')).j.ptHealthOpen === true, 'P11 PT_HEALTH_OPEN=1 reopens (after legal basis)');
  await doc(M, id('pain', 31), {}, 'delete');
  delete E.PT_HEALTH_OPEN; }

/* P5. 연결 해제 → 트레이너 권한 사라짐, 회원 기록은 유지 */
ok((await call(M, '/docs', { op: 'delete', col: 'links', id: LID })).s === 200, 'P5 member unlinks trainer');
ok((await doc(T, id('session', 4), { memberId: M.me, date: '2026-12-21' })).s === 403 && (await raw(T, '/media/' + encodeURIComponent(mj.key))).status === 403, 'P5 trainer loses write and media access');
ok(!!(await getDoc('ptdocs', id('log', 1))) && (await raw(M, '/media/' + encodeURIComponent(mj.key))).status === 200, 'P5 member keeps own records and media');

/* P6. 무료 체험·요금제: PT 트레이너도 골프 코치와 같은 30일 체험·같은 가격 (대표 결정 2026-12-19) */
const tr = await call(T, '/trial/start', { agree: true });
ok(tr.s === 200 && tr.j.trial && tr.j.trial.kind === 'coach' && tr.j.trial.days === 30 && tr.j.trial.players === 2, 'P6 PT trainer starts 30-day trial (same terms as golf coach)');
{ const b = (await call(T, '/state')).j.billing;
  ok(b && b.sub.state === 'trial' && b.sub.limit === 2 && b.trial && b.trial.mine, 'P6 PT app state carries trial status for plan card');
  const cp = (b.plans || []).filter((x) => x.kind === 'coach').map((x) => x.id + ':' + x.price).join(',');
  ok(cp === 'c20m:50000,c20y:400000,c40m:70000,c40y:500000', 'P6 PT trainer sees same personal plans & prices as golf (' + cp + ')'); }
const brq = await call(T, '/billing/request', { plan: 'c20m' });
ok(brq.s === 200 && brq.j.sub.state === 'requested', 'P6 PT trainer requests personal plan (manual → bank transfer)');
ok((await call(T, '/billing/request', { plan: 'c20m', cancel: true })).s === 200, 'P6 plan request cancel');
const gc = await user('GolfCoach'); await call(gc, '/code', { sport: 'golf' });
const gtr = await call(gc, '/trial/start', { agree: true });
ok(gtr.s === 200 && gtr.j.trial.days === tr.j.trial.days && gtr.j.trial.players === tr.j.trial.players, 'P6 golf coach trial has identical terms');
ok((await call(T, '/trial/start', { agree: true })).s !== 200, 'P6 PT trial only once');

/* P9. 유료 운영(enforce) 꺼짐: 기존 회원 권한은 줄지 않아요 */
const lid = async (c, m) => ((await env.DB.prepare("SELECT id FROM docs WHERE col='links' AND coach=? AND player=?").bind(c.me, m.me).first()) || {}).id;
const approve = async (c, m) => call(c, '/docs', { op: 'set', col: 'links', id: await lid(c, m), data: { status: 'active' } });
const joinTo = async (m, code) => (await call(m, '/join', { code })).s;
const T2 = await user('Trainer2', 'pt'); const code2 = (await call(T2, '/code', { sport: 'pt' })).j.code;
const N = [await user('N1', 'pt'), await user('N2', 'pt'), await user('N3', 'pt')];
for (let i = 0; i < 3; i++) { await joinTo(N[i], code2); ok((await approve(T2, N[i])).s === 200, 'P9 enforce OFF: no-plan trainer approves member ' + (i + 1)); }
ok((await doc(T2, id('session', 20), { memberId: N[0].me, date: '2026-12-19' })).s === 200, 'P9 enforce OFF: no-plan trainer writes session');
ok((await doc(T2, id('cex', 20), { name: '스쿼트' })).s === 200, 'P9 enforce OFF: no-plan trainer writes own exercise');
const K = [await user('K1', 'pt'), await user('K2', 'pt'), await user('K3', 'pt')];
for (const k of K) await joinTo(k, code);
ok((await approve(T, K[0])).s === 200, 'P9 enforce OFF: trial trainer approves member 1');
// 골프+PT 함께 가르치는 코치 (체험 인원 2명)
const GT = await user('GolfPtCoach'); ok((await call(A, '/admin/sports', { id: GT.me, sports: ['golf', 'pt'] })).s === 200, 'P9 admin adds PT to golf coach');
const gtcode = (await call(GT, '/code', { sport: 'golf' })).j.code, pcode = (await call(GT, '/code', { sport: 'pt' })).j.code;
ok((await call(GT, '/trial/start', { agree: true })).s === 200, 'P9 golf+PT coach starts trial');
const GP = [await user('GP1'), await user('GP2')], PM = [await user('PM1', 'pt'), await user('PM2', 'pt')];
await joinTo(GP[0], gtcode); await joinTo(GP[1], gtcode); await joinTo(PM[0], pcode); await joinTo(PM[1], pcode);
ok((await approve(GT, GP[0])).s === 200 && (await approve(GT, PM[0])).s === 200 && (await approve(GT, PM[1])).s === 200, 'P9 enforce OFF: golf+PT coach approves 1 golf + 2 PT (no limit before enforce)');
ok((await call(GT, '/state')).j.billing.used === 3, 'P9 plan usage counts golf players + PT members together');
// 같은 회원이 골프·PT 둘 다 연결돼도 한 번만 셈 (대표 승인 2026-12-19)
{ const DU = await user('Dual'); ok((await call(A, '/admin/sports', { id: DU.me, sports: ['golf', 'pt'] })).s === 200, 'P9 member with golf+PT');
  await joinTo(DU, gtcode); await joinTo(DU, pcode);
  const ls = (await env.DB.prepare("SELECT id FROM docs WHERE col='links' AND coach=? AND player=?").bind(GT.me, DU.me).all()).results.map((r) => r.id);
  ok(ls.length === 2 && ls.some((x) => x.endsWith('__pt')) && ls.some((x) => !x.endsWith('__pt')), 'P9 dual member has golf and PT link');
  for (const x of ls) ok((await call(GT, '/docs', { op: 'set', col: 'links', id: x, data: { status: 'active' } })).s === 200, 'P9 approve dual member ' + (x.endsWith('__pt') ? '(PT)' : '(golf)'));
  ok((await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE col='links' AND coach=? AND player=? AND json_extract(data,'$.status')='active'").bind(GT.me, DU.me).first()).n === 2, 'P9 both links active');
  ok((await call(GT, '/state')).j.billing.used === 4, 'P9 same member in golf and PT counted once'); }

/* P12. 접근 범위: 골프로만 연결된 코치는 같은 회원의 PT 기록(통증·체형 사진 등)을 받지 못해요 */
{ const GO = await user('GolfOnlyCoach'), PT3 = await user('Trainer3', 'pt'), DM = await user('DualMember');
  ok((await call(A, '/admin/sports', { id: DM.me, sports: ['golf', 'pt'] })).s === 200, 'P12 member with golf+PT');
  await joinTo(DM, (await call(GO, '/code', { sport: 'golf' })).j.code); await joinTo(DM, (await call(PT3, '/code', { sport: 'pt' })).j.code);
  ok((await approve(GO, DM)).s === 200 && (await approve(PT3, DM)).s === 200, 'P12 golf coach and PT trainer both linked');
  E.PT_HEALTH_OPEN = '1'; // 중지 전에 남은 기록 재현
  const ph = await raw(DM, '/ptmedia', { method: 'POST', body: PNG, type: 'image/png' }), pj = await ph.json();
  ok((await doc(DM, id('pain', 40), { memberId: DM.me, date: '2026-12-18', part: '어깨' })).s === 200 && (await doc(DM, id('body', 40), { memberId: DM.me, date: '2026-12-18', key: pj.key })).s === 200 && (await doc(DM, id('log', 40), { memberId: DM.me, date: '2026-12-18', items: [] })).s === 200, 'P12 setup: existing PT records');
  delete E.PT_HEALTH_OPEN;
  const of = (st) => Object.values((st && st.ptdocs) || {}).filter((x) => x.memberId === DM.me).map((x) => x.kind).sort().join(',');
  const sg = (await call(GO, '/state')).j;
  ok(of(sg) === '' && sg.profiles && sg.profiles[DM.me], 'P12 golf-only coach: no PT records of the member (still sees golf member)');
  ok(of((await call(PT3, '/state')).j) === 'body,log,pain' && of((await call(DM, '/state')).j) === 'body,log,pain', 'P12 PT trainer and member see PT records');
  ok((await raw(GO, '/media/' + encodeURIComponent(pj.key))).status === 403 && (await raw(PT3, '/media/' + encodeURIComponent(pj.key))).status === 200 && (await raw(DM, '/media/' + encodeURIComponent(pj.key))).status === 200, 'P12 body photo: golf coach 403, PT trainer and member 200'); }

/* P10. 유료 운영 켬: PT 에도 골프와 같은 인원·기록 규칙 */
ok((await call(A, '/admin/billing/enforce', { on: true })).s === 200, 'P10 enforce ON');
ok((await approve(T, K[1])).s === 200, 'P10 trial trainer approves member 2 (limit 2)');
{ const r = await approve(T, K[2]); ok(r.s === 402 && /인원\(2명\)/.test(r.j.error || ''), 'P10 trial trainer blocked at 3rd member (' + (r.j.error || r.s) + ')'); }
ok((await doc(T, id('session', 21), { memberId: K[0].me, date: '2026-12-19' })).s === 200, 'P10 trial trainer can write session');
{ const r = await approve(GT, GP[1]); ok(r.s === 402, 'P10 golf+PT coach: golf approval blocked by combined count (' + (r.j.error || r.s) + ')'); }
{ const N4 = await user('N4', 'pt'); ok((await joinTo(N4, code2)) === 402, 'P10 no-plan trainer: new member join refused'); }
{ const r = await doc(T2, id('session', 22), { memberId: N[0].me, date: '2026-12-20' }); ok(r.s === 402, 'P10 no-plan trainer: new session write blocked (402)'); }
ok((await doc(T2, id('cex', 21), { name: '런지' })).s === 402, 'P10 no-plan trainer: own exercise write blocked');
ok((await doc(T2, id('session', 20), {}, 'delete')).s === 200, 'P10 no-plan trainer can still delete own record');
ok((await doc(N[0], id('log', 20), { memberId: N[0].me, date: '2026-12-19', items: [] })).s === 200, 'P10 member of no-plan trainer still writes own log');
ok(!!(await call(T2, '/state')).j.ptdocs && (await call(T2, '/state')).s === 200, 'P10 no-plan trainer can still view');
ok((await call(A, '/admin/billing/enforce', { on: false })).s === 200, 'P10 enforce OFF again');
ok((await doc(T2, id('session', 23), { memberId: N[0].me, date: '2026-12-21' })).s === 200, 'P10 after enforce OFF: write restored');

/* P7. 예약 작업(수업 하루 전 알림 포함)이 PT 일정과 함께 오류 없이 돈다 */
let cronOk = true; try { await scheduledReminders(E); } catch (e) { cronOk = false; console.log(e); }
ok(cronOk, 'P7 scheduled run with PT classes');

/* P8. 성장 지표: 골프·PT 별도 + 합계, PT 활동 포함 */
{ const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  ok((await call(A, '/admin/billing/payment', { subject: 'c_' + T.me, amount: 50000, date: today, method: 'transfer' })).s === 200, 'P8 record PT trainer payment');
  const g = (await call(A, '/admin/billing/growth')).j, S = g.bySport || {};
  ok(S.golf && S.pt, 'P8 growth has golf and PT');
  for (const k of ['signups', 'trialStarts', 'conversions', 'revenue']) ok(S.golf.total[k] + S.pt.total[k] === g.total[k] && S.golf.month_[k] + S.pt.month_[k] === g.month_[k], 'P8 golf + PT = total for ' + k);
  ok(S.golf.total.users + S.pt.total.users === g.total.users, 'P8 users split');
  const nPt = ((await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE col='profiles' AND json_extract(data,'$.field.id')='pt'").first()) || {}).n;
  ok(S.pt.total.signups === nPt && nPt >= 13, 'P8 PT signups = PT-profile users (' + nPt + ')');
  ok(S.pt.total.trialStarts >= 1 && S.golf.total.trialStarts >= 2, 'P8 trials split (PT ' + S.pt.total.trialStarts + ', golf ' + S.golf.total.trialStarts + ')');
  ok(S.pt.total.conversions >= 1 && S.pt.month_.revenue >= 50000, 'P8 PT conversion & revenue counted');
  ok(S.pt.activeCoaches >= 2 && S.pt.activePlayers >= 2, 'P8 PT trainers/members active (' + S.pt.activeCoaches + '/' + S.pt.activePlayers + ')');
  ok(g.activeCoaches >= S.pt.activeCoaches && g.activeCoaches <= S.golf.activeCoaches + S.pt.activeCoaches && g.activePlayers >= S.pt.activePlayers, 'P8 total active includes PT (distinct union)');
  ok(g.duringTrial.ptRecords >= 1, 'P8 PT records during trial counted'); }
console.log(`\nPT 핵심 기능 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
