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

const hcons = (s, b) => call(s, '/health/consent', b);
const ALL = { pain: true, inbody: true, body: true };
// P3·P4 의 건강정보(통증·인바디·비포·애프터 사진) 권한 확인을 위해 회원이 별도 동의하고 모든 항목을 트레이너에게 공유해 둬요 (세부 규칙은 P11)
ok((await hcons(M, { action: 'agree', agree: true, share: ALL })).s === 200, 'P3 setup: member health consent + share all items');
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
const ubk = (await (await raw(T, '/ptmedia?kind=body&member=' + M.me, { method: 'POST', body: PNG, type: 'image/png' })).json()).key;
ok((await doc(T, id('body', 1), { memberId: M.me, date: '2026-12-19', key: ubk, angle: '측면' })).s === 200 && (await doc(T, id('body', 3), { memberId: M.me, key: uj.key })).s === 400 && (await doc(T, id('body', 2), { memberId: M.me, key: 'pt/other/x.png' })).s === 400, 'P4 body record needs server-stamped body photo of this member (general upload refused)');
const bs = await call(M, '/upload/start', { type: 'video/mp4', size: 6 * 1024 * 1024, kind: 'pt' });
ok(bs.s === 200 && bs.j.key.startsWith('pt/' + M.me + '/' + M.me + '/'), 'P4 big video upload (PT) start');
ok((await call(X, '/upload/start', { type: 'video/mp4', size: 6 * 1024 * 1024, kind: 'pt', member: M.me })).s === 403, 'P4 stranger big upload for member refused');
ok((await doc(T, id('session', 1), {}, 'delete')).s === 200 && (await raw(M, '/media/' + encodeURIComponent(uj.key))).status === 404, 'P4 deleting session removes its photo');

/* P11. 건강정보 별도 동의·항목별 공유·즉시 차단·접근기록·철회 (대표 확정 정책 2026-12-20) */
{ const TH = await user('HTrainer', 'pt'), H = await user('HMember', 'pt'), H0 = await user('HLegacy', 'pt');
  const hcode = (await call(TH, '/code', { sport: 'pt' })).j.code;
  for (const x of [H, H0]) { await call(x, '/join', { code: hcode }); ok((await call(TH, '/docs', { op: 'set', col: 'links', id: TH.me + '__' + x.me + '__pt', data: { status: 'active' } })).s === 200, 'P11 setup link'); }
  const st = async (s) => (await call(s, '/state')).j;
  const kindsFor = (S, m) => [...new Set(Object.values(S.ptdocs || {}).filter((d) => d.memberId === m).map((d) => d.kind))].sort().join(',');
  // 기존 기록(정책 전에 쌓인 건강정보)을 재현: 동의 없이 DB 에 직접 넣어요
  const legacy = (lid, d) => env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('ptdocs',?,NULL,?,?,?,?)").bind(lid, H0.me, d.author === H0.me ? null : d.author, JSON.stringify({ memberId: H0.me, date: '2026-12-01', ...d }), Date.now()).run();
  const lkey = 'pt/' + H0.me + '/' + TH.me + '/legacy01.png';
  await env.MEDIA.put(lkey, PNG, { httpMetadata: { contentType: 'image/png' } });
  await legacy(id('pain', 59), { kind: 'pain', author: H0.me, part: '무릎', lv: 3 });
  await legacy(id('inbody', 59), { kind: 'inbody', author: TH.me, w: 80, m: 30, f: 25 }); // 트레이너가 정책 전에 쓴 인바디
  await legacy(id('body', 59), { kind: 'body', author: TH.me, key: lkey, angle: '정면' }); // 트레이너가 정책 전에 올린 체형 사진

  // 가입 때 강제하지 않음, 동의 전에는 건강정보만 막힘
  ok((await st(H)).hconsent === null && !(await getDoc('hconsent', H.me)), 'P11 signup creates no health consent');
  for (const k of ['pain', 'inbody', 'body']) { const r = await doc(H, id(k, 50), { memberId: H.me, date: '2026-12-20', part: '허리', w: 70, key: 'pt/' + H.me + '/x/a.png' }); ok(r.s === 403 && /별도 동의/.test(r.j.error || '') && !(await getDoc('ptdocs', id(k, 50))), 'P11 no consent: ' + k + ' blocked'); }
  ok((await doc(H, id('log', 50), { memberId: H.me, date: '2026-12-20', items: [] })).s === 200, 'P11 no consent: other PT features work');
  // 기존 기록: 지우지 않고 본인만, 동의 자동 처리 없음
  ok(kindsFor(await st(H0), H0.me) === 'body,inbody,pain' && kindsFor(await st(TH), H0.me) === '' && !(await getDoc('hconsent', H0.me)), 'P11 existing pain/inbody/body kept, owner-only (even trainer-written), no auto consent');
  ok((await raw(TH, '/media/' + encodeURIComponent(lkey))).status === 403 && (await raw(H0, '/media/' + encodeURIComponent(lkey))).status === 200, 'P11 existing body photo URL: trainer 403 (even uploader), member 200');
  ok((await doc(TH, id('inbody', 59), { w: 1 })).s === 403 && (await doc(TH, id('body', 59), {}, 'delete')).s === 403 && !(await env.DB.prepare("SELECT 1 FROM docs WHERE col='hlog' AND player=?").bind(H0.me).first()), 'P11 trainer cannot touch existing unshared records; no access logged');
  // 동의 전 사진 원본 업로드 차단 (회원·트레이너)
  const pfxCount = async (m) => (await env.MEDIA.list({ prefix: 'pt/' + m + '/' })).objects.length;
  const nb = await pfxCount(H.me);
  const ub = await raw(H, '/ptmedia?kind=body', { method: 'POST', body: PNG, type: 'image/png' });
  ok(ub.status === 403 && /별도 동의/.test((await ub.json()).error || '') && (await pfxCount(H.me)) === nb, 'P11 no consent: body photo upload refused, nothing stored');
  ok((await raw(TH, '/ptmedia?kind=body&member=' + H.me, { method: 'POST', body: PNG, type: 'image/png' })).status === 403 && (await pfxCount(H.me)) === nb, 'P11 trainer cannot upload body photo for unconsented member');
  ok((await doc(H0, id('pain', 59), { part: '어깨' })).s === 403 && (await getDoc('ptdocs', id('pain', 59))).part === '무릎', 'P11 existing record not editable without consent');

  // 최초 이용 시 1회 동의 (공유 없음 = 본인만)
  const ag = await hcons(H, { action: 'agree', agree: true, share: {} });
  ok(ag.s === 200 && ag.j.hconsent.status === 'active' && ag.j.hconsent.version && ag.j.hconsent.history[0].what === 'agree', 'P11 first-use consent recorded with version and history');
  ok((await hcons(H, { action: 'agree', agree: true })).s === 400 && (await hcons(H0, { action: 'agree' })).s === 400, 'P11 consent once; agree flag required');
  const ph = await raw(H, '/ptmedia?kind=body', { method: 'POST', body: PNG, type: 'image/png' }), pk = (await ph.json()).key;
  ok(ph.status === 200 && pk.startsWith('pt/' + H.me + '/'), 'P11 after consent: body photo upload allowed');
  ok((await raw(H, '/ptmedia?kind=body', { method: 'POST', body: MP4, type: 'video/mp4' })).status === 400, 'P11 body upload accepts photos only');
  ok((await raw(TH, '/ptmedia?kind=body&member=' + H.me, { method: 'POST', body: PNG, type: 'image/png' })).status === 403, 'P11 trainer body upload refused while photos unshared');
  // 파일 용도는 서버가 업로드 때 기록한 것만 믿어요 (요청 파라미터·클라이언트 주장 아님)
  const gk = (await (await raw(H, '/ptmedia', { method: 'POST', body: PNG, type: 'image/png' })).json()).key; // 일반 PT 사진 경로
  ok((await doc(H, id('body', 55), { memberId: H.me, date: '2026-12-20', key: gk })).s === 400 && !(await getDoc('ptdocs', id('body', 55))), 'P11 general-path upload cannot be saved as body photo record');
  const ok2 = await env.MEDIA.head(pk);
  ok(ok2 && ok2.customMetadata && ok2.customMetadata.purpose === 'body' && ok2.customMetadata.member === H.me, 'P11 server stamps purpose=body on body upload');
  const orphan = (await (await raw(H, '/ptmedia?kind=body', { method: 'POST', body: PNG, type: 'image/png' })).json()).key; // 체형 용도로 올렸지만 아직 기록에 안 붙은 사진
  ok((await raw(TH, '/media/' + encodeURIComponent(orphan))).status === 403, 'P11 unattached body-purpose photo: trainer 403 (not treated as general)');
  ok((await doc(H, id('log', 50), { memberId: H.me, date: '2026-12-20', items: [], media: [{ key: orphan, type: 'image' }] })).s === 200 && (await raw(TH, '/media/' + encodeURIComponent(orphan))).status === 403, 'P11 body-purpose photo attached to workout log stays protected');
  ok((await doc(H, id('pain', 51), { memberId: H.me, date: '2026-12-20', part: '허리', lv: 4 })).s === 200 && (await doc(H, id('inbody', 51), { memberId: H.me, date: '2026-12-20', w: 70, m: 30, f: 20 })).s === 200 && (await doc(H, id('body', 51), { memberId: H.me, date: '2026-12-20', key: pk, angle: '정면' })).s === 200, 'P11 after consent: member records pain/inbody/body');
  ok((await doc(H, id('pain', 51), { part: '목', lv: 2 })).s === 200 && (await getDoc('ptdocs', id('pain', 51))).part === '목', 'P11 member edits own record');
  // 기본 열람: 본인만
  let ts = await st(TH);
  ok(kindsFor(ts, H.me) === 'log' && JSON.stringify(ts.hshare[H.me]) === '{"pain":false,"inbody":false,"body":false}', 'P11 default owner-only: trainer gets no health records');
  ok(kindsFor(await st(H), H.me) === 'body,inbody,log,pain', 'P11 member sees own health records');
  ok((await raw(TH, '/media/' + encodeURIComponent(pk))).status === 403, 'P11 trainer cannot open unshared body photo');
  ok((await doc(TH, id('inbody', 52), { memberId: H.me, date: '2026-12-20', w: 71 })).s === 403 && (await doc(TH, id('pain', 51), {})).s === 403 && !(await getDoc('ptdocs', id('pain', 51))).seen, 'P11 trainer cannot write/mark unshared items');
  ok(!(await env.DB.prepare("SELECT 1 FROM docs WHERE col='hlog' AND player=?").bind(H.me).first()), 'P11 no access log while nothing shared');
  // 항목별 공유: 인바디만
  ok((await hcons(H, { action: 'share', share: { inbody: true } })).s === 200, 'P11 member shares inbody only');
  ts = await st(TH);
  ok(kindsFor(ts, H.me) === 'inbody,log' && ts.hshare[H.me].inbody === true && ts.hshare[H.me].pain === false, 'P11 trainer sees only shared item');
  ok((await doc(TH, id('inbody', 52), { memberId: H.me, date: '2026-12-21', w: 71 })).s === 200 && (await doc(TH, id('inbody', 51), { w: 1 })).s === 403, 'P11 trainer writes shared item, cannot edit member-authored');
  const hl = await env.DB.prepare("SELECT data FROM docs WHERE col='hlog' AND player=? AND coach=?").bind(H.me, TH.me).first();
  ok(hl && JSON.parse(hl.data).n >= 1 && JSON.parse(hl.data).kinds.includes('inbody') && !JSON.parse(hl.data).kinds.includes('pain'), 'P11 trainer view written to access log (who, day, items, count)');
  ok(((await st(H)).hlog || []).some((x) => x.trainer === TH.me && x.kinds.includes('inbody')), 'P11 member sees trainer access log');
  // 사진 공유 → 열람 가능(캐시 금지, 기록), 공유 철회 → 즉시 차단
  ok((await hcons(H, { action: 'share', share: { inbody: true, body: true } })).s === 200, 'P11 member shares body photos');
  const mr = await raw(TH, '/media/' + encodeURIComponent(pk));
  ok(mr.status === 200 && /no-store/.test(mr.headers.get('cache-control') || ''), 'P11 shared body photo opens for trainer, not cached');
  ok((await raw(TH, '/media/' + encodeURIComponent(orphan))).status === 200, 'P11 body-purpose photo opens only once photos are shared');
  ok(JSON.parse((await env.DB.prepare("SELECT data FROM docs WHERE col='hlog' AND player=? AND coach=?").bind(H.me, TH.me).first()).data).kinds.includes('body'), 'P11 photo view logged');
  ok(/no-store/.test((await raw(H, '/media/' + encodeURIComponent(pk))).headers.get('cache-control') || ''), 'P11 own health photo not cached either');
  ok((await raw(TH, '/ptmedia?kind=body&member=' + H.me, { method: 'POST', body: PNG, type: 'image/png' })).status === 200, 'P11 trainer body upload allowed while photos shared');
  ok((await hcons(H, { action: 'share', share: { inbody: true } })).s === 200 && (await raw(TH, '/media/' + encodeURIComponent(pk))).status === 403 && kindsFor(await st(TH), H.me) === 'inbody,log', 'P11 unsharing blocks trainer immediately (same photo URL 403)');
  ok((await hcons(H, { action: 'share', share: { inbody: true, body: true } })).s === 200 && (await raw(TH, '/media/' + encodeURIComponent(pk))).status === 200, 'P11 re-share before unlink: photo URL opens');
  // 연결 해제 → 즉시 차단
  ok((await call(H, '/docs', { op: 'delete', col: 'links', id: TH.me + '__' + H.me + '__pt' })).s === 200, 'P11 member unlinks trainer');
  ok(kindsFor(await st(TH), H.me) === '' && (await doc(TH, id('inbody', 53), { memberId: H.me, w: 72 })).s === 403 && (await doc(TH, id('inbody', 52), {}, 'delete')).s === 403, 'P11 unlink blocks trainer immediately');
  ok((await raw(TH, '/media/' + encodeURIComponent(pk))).status === 403 && (await raw(TH, '/ptmedia?kind=body&member=' + H.me, { method: 'POST', body: PNG, type: 'image/png' })).status === 403, 'P11 unlink: same photo URL 403, no upload');
  // 회원은 자기 건강 기록을 누가 썼든 지울 수 있어요
  ok((await doc(H, id('inbody', 52), {}, 'delete')).s === 200 && !(await getDoc('ptdocs', id('inbody', 52))), 'P11 member deletes trainer-written health record');
  // 철회(보관 선택): 새 기록 막힘, 남은 기록 본인만, 삭제 가능
  const wd = await hcons(H, { action: 'withdraw', purge: false });
  ok(wd.s === 200 && wd.j.hconsent.status === 'withdrawn' && !wd.j.hconsent.share.inbody, 'P11 withdraw consent, sharing off');
  ok((await doc(H, id('pain', 54), { memberId: H.me, date: '2026-12-21', part: '목' })).s === 403 && (await doc(H, id('pain', 51), { lv: 9 })).s === 403, 'P11 after withdrawal: no new or edited records');
  ok(kindsFor(await st(H), H.me) === 'body,inbody,log,pain', 'P11 after withdrawal (keep): records retained for owner');
  // 다시 동의 → 철회(삭제 선택): 건강 기록·사진만 삭제, 다른 기록 유지
  ok((await hcons(H, { action: 'agree', agree: true, share: {} })).s === 200, 'P11 re-consent after withdrawal');
  const wp = await hcons(H, { action: 'withdraw', purge: true });
  ok(wp.s === 200 && wp.j.hconsent.purged.n === 3 && kindsFor(await st(H), H.me) === 'log' && (await raw(H, '/media/' + encodeURIComponent(pk))).status === 404, 'P11 withdraw with delete removes health records and photo only');
  ok(wp.j.hconsent.history.map((x) => x.what).join(',') === 'agree,share,share,share,share,withdraw,agree,withdraw', 'P11 consent history kept (' + wp.j.hconsent.history.map((x) => x.what).join(',') + ')');
  ok(!!(await getDoc('ptdocs', id('pain', 59))) && !(await getDoc('hconsent', H0.me)), 'P11 other member existing record untouched');
  // 접근기록 1년 보관
  const old = Date.now() - 400 * 864e5;
  await env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('hlog','hl_old_x',NULL,?,?,'{}',?)").bind(H.me, TH.me, old).run();
  await scheduledReminders(E);
  ok(!(await getDoc('hlog', 'hl_old_x')) && !!(await env.DB.prepare("SELECT 1 FROM docs WHERE col='hlog' AND player=?").bind(H.me).first()), 'P11 access logs older than 1 year purged, recent kept');
  // 탈퇴 시 건강 기록·사진 원본·동의·접근기록 모두 삭제
  { const HD = await user('HDel', 'pt'); await call(HD, '/join', { code: hcode }); await call(TH, '/docs', { op: 'set', col: 'links', id: TH.me + '__' + HD.me + '__pt', data: { status: 'active' } });
    await hcons(HD, { action: 'agree', agree: true, share: ALL });
    const dk = (await (await raw(HD, '/ptmedia?kind=body', { method: 'POST', body: PNG, type: 'image/png' })).json()).key;
    await doc(HD, id('body', 80), { memberId: HD.me, date: '2026-12-20', key: dk }); await doc(HD, id('inbody', 80), { memberId: HD.me, date: '2026-12-20', w: 60 });
    ok((await raw(TH, '/media/' + encodeURIComponent(dk))).status === 200 && kindsFor(await st(TH), HD.me) === 'body,inbody', 'P11 setup: shared records viewed (logged)');
    const before = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM docs WHERE col='hlog' AND player=?1) AS l, (SELECT COUNT(*) FROM docs WHERE col='ptdocs' AND player=?1) AS d").bind(HD.me).first();
    ok(before.l >= 1 && before.d === 2, 'P11 setup: access log and records exist');
    ok((await call(HD, '/account/delete', { password: PW })).s === 200, 'P11 account deleted');
    const after = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM docs WHERE col='hlog' AND player=?1) AS l, (SELECT COUNT(*) FROM docs WHERE col='ptdocs' AND player=?1) AS d, (SELECT COUNT(*) FROM docs WHERE col='hconsent' AND id=?1) AS c").bind(HD.me).first();
    ok(after.l === 0 && after.d === 0 && after.c === 0 && !(await env.MEDIA.get(dk)) && (await pfxCount(HD.me)) === 0 && (await raw(TH, '/media/' + encodeURIComponent(dk))).status === 403, 'P11 deletion removes health records, photo originals, consent and access logs'); }
  ok((await call(H, '/account/delete', { password: PW })).s === 200 && !(await getDoc('hconsent', H.me)) && !(await env.DB.prepare("SELECT 1 FROM docs WHERE col='hlog' AND player=?").bind(H.me).first()) && (await pfxCount(H.me)) === 0, 'P11 account deletion (after withdrawal) removes consent, logs and remaining files'); }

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
  ok((await hcons(DM, { action: 'agree', agree: true, share: ALL })).s === 200, 'P12 member consents and shares all with PT trainer');
  const ph = await raw(DM, '/ptmedia?kind=body', { method: 'POST', body: PNG, type: 'image/png' }), pj = await ph.json();
  ok((await doc(DM, id('pain', 40), { memberId: DM.me, date: '2026-12-18', part: '어깨' })).s === 200 && (await doc(DM, id('body', 40), { memberId: DM.me, date: '2026-12-18', key: pj.key })).s === 200 && (await doc(DM, id('log', 40), { memberId: DM.me, date: '2026-12-18', items: [] })).s === 200, 'P12 setup: existing PT records');
  const of = (st) => Object.values((st && st.ptdocs) || {}).filter((x) => x.memberId === DM.me).map((x) => x.kind).sort().join(',');
  const sg = (await call(GO, '/state')).j;
  ok(of(sg) === '' && sg.profiles && sg.profiles[DM.me], 'P12 golf-only coach: no PT records of the member (still sees golf member)');
  ok(of((await call(PT3, '/state')).j) === 'body,log,pain' && of((await call(DM, '/state')).j) === 'body,log,pain', 'P12 PT trainer and member see PT records');
  ok((await raw(GO, '/media/' + encodeURIComponent(pj.key))).status === 403 && (await raw(PT3, '/media/' + encodeURIComponent(pj.key))).status === 200 && (await raw(DM, '/media/' + encodeURIComponent(pj.key))).status === 200, 'P12 body photo: golf coach 403, PT trainer and member 200'); }

/* P13. 만 14세 미만: 건강정보는 법정대리인 확인 후에만 (관리자 hconfirm / hreject) */
{ const kst = () => new Date(Date.now() + 9 * 3600e3 - 120e3).toISOString().slice(0, 16);
  const minor = async (nm) => { const s = { ip: '10.95.200.' + (ipn++ % 250), email: nm.toLowerCase() + ipn + RUN + '@pt.local' };
    const r = await call(s, '/auth/signup', { email: s.email, password: PW, name: nm, app: 'pt', space: 'academy', agree: { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자', gemail: 'guardian' + ipn + '@pt.local', gok: 1 } });
    if (r.s !== 200) throw new Error('minor signup ' + JSON.stringify(r.j)); s.me = (await call(s, '/me')).j.me;
    ok((await call(A, '/admin/minors', { action: 'confirm', id: s.me, method: 'phone', replyAt: kst() })).s === 200, 'P13 setup: account guardian confirmed'); return s; };
  const K1 = await minor('Kid1'), K2 = await minor('Kid2');
  const a1 = await hcons(K1, { action: 'agree', agree: true, share: {} });
  ok(a1.s === 200 && a1.j.hconsent.status === 'guardian_pending' && a1.j.hconsent.minor === true, 'P13 minor consent waits for guardian');
  const r1 = await doc(K1, id('pain', 70), { memberId: K1.me, date: '2026-12-20', part: '무릎' });
  ok(r1.s === 403 && /보호자/.test(r1.j.error || '') && !(await getDoc('ptdocs', id('pain', 70))), 'P13 no health collection before guardian confirms');
  const L1 = ((await call(A, '/admin/minors')).j.minors || []).find((x) => x.id === K1.me);
  ok(L1 && L1.health && L1.health.status === 'guardian_pending', 'P13 admin sees health guardian request');
  ok((await call(A, '/admin/minors', { action: 'hconfirm', id: K1.me, method: 'email', replyAt: kst(), replyFrom: 'not-an-email' })).s === 400, 'P13 hconfirm validates evidence');
  ok((await call(A, '/admin/minors', { action: 'hconfirm', id: K1.me, method: 'phone', replyAt: kst() })).s === 200 && (await getDoc('hconsent', K1.me)).status === 'active', 'P13 admin records guardian health consent');
  ok(((await getDoc('gproof', K1.me)).events || []).some((e) => e.what === 'hconfirm' && e.scope === 'health'), 'P13 guardian evidence logged');
  ok((await doc(K1, id('pain', 70), { memberId: K1.me, date: '2026-12-20', part: '무릎' })).s === 200, 'P13 after guardian consent: minor records health info');
  ok((await call(A, '/admin/minors', { action: 'hconfirm', id: K1.me, method: 'phone', replyAt: kst() })).s === 400, 'P13 hconfirm only for pending');
  await hcons(K2, { action: 'agree', agree: true, share: ALL });
  ok((await call(A, '/admin/minors', { action: 'hreject', id: K2.me })).s === 200 && (await getDoc('hconsent', K2.me)).status === 'guardian_rejected' && !(await getDoc('hconsent', K2.me)).share.inbody, 'P13 guardian refusal: health off, sharing off');
  ok((await doc(K2, id('inbody', 71), { memberId: K2.me, date: '2026-12-20', w: 40 })).s === 403 && !!(await getDoc('profiles', K2.me)), 'P13 refusal blocks health only, account kept');
  ok((await hcons(K2, { action: 'agree', agree: true })).s === 200 && (await getDoc('hconsent', K2.me)).status === 'guardian_pending', 'P13 minor can ask again'); }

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
