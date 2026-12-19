// 핵심 기능 회귀 테스트 (2026-12-19 배포 전 점검): 기존 회원 로그인, 레슨 기록, 선수 등록, 사진·영상, 학부모 연결, 보호자 동의 게이트.
// 무료 체험을 켠 상태(유료 운영 꺼짐)에서 돌려 기존 기능이 그대로인지 확인해요. 로컬 가짜 D1·R2 만 사용 (운영 연결 없음)
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest } = await import(pathToFileURL(SRC + '/api.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/core/v3' } });
const E = { DB: env.DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };
const PW = 'pw-' + crypto.randomUUID(), RUN = Date.now().toString(36);
let pass = 0, failN = 0; const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1;
async function raw(sess, path, { method, body, type, headers } = {}) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip || '10.90.0.1', ...(headers || {}) });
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
async function user(name, opts = {}) {
  const s = { ip: '10.90.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250), email: name.toLowerCase() + ipn + RUN + '@core.local' };
  const r = await call(s, '/auth/signup', { email: s.email, password: PW, name, space: opts.space || 'academy', agree: opts.agree || AG });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me || (await call(s, '/me')).j.me; return s;
}
const doc = (s, col, id, data, op = 'set') => call(s, '/docs', { op, col, id, data });
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const MP4 = new Uint8Array(64).fill(7);

const admin = await user('Admin'); await q('SELECT 1'); // 관리자 이메일이 아니어도 됨: 아래에서 이메일로 지정
const A = { ip: '10.90.9.1', email: 'admin@test.local' };
await call(A, '/auth/signup', { email: A.email, password: PW, name: '관리자', space: 'academy', agree: AG }); A.me = (await call(A, '/me')).j.me;
// 무료 체험 켬 (기존 회원 포함 B안, 유료 운영 꺼짐 = 초기 운영 상태)
ok((await call(A, '/admin/billing/trial', { action: 'config', enabled: true, existing: true })).s === 200 && (await call(A, '/admin/billing')).j.enforce === false, 'setup: trial ON (B), enforce OFF');

/* C1. 기존 회원 로그인: 가입일을 과거로 → 로그아웃·로그인·세션·틀린 비밀번호 */
const coach = await user('Coach'), player = await user('Player'), parent = await user('Parent');
await env.DB.prepare('UPDATE users SET created=? WHERE id IN (?,?,?)').bind(Date.now() - 200 * 864e5, coach.me.slice(2), player.me.slice(2), parent.me.slice(2)).run();
{
  ok((await call(coach, '/auth/logout', {})).s === 200 && (await call(coach, '/state')).s === 401, 'C1 logout ends session');
  ok((await call({ ip: '10.90.8.1' }, '/auth/login', { email: coach.email, password: 'wrong-' + PW })).s === 401, 'C1 wrong password refused');
  const li = await call(coach, '/auth/login', { email: coach.email.toUpperCase(), password: PW });
  ok(li.s === 200 && (await call(coach, '/state')).s === 200, 'C1 existing member logs in (email case-insensitive)');
  ok((await call(coach, '/me')).j.me === coach.me, 'C1 same account id after login');
}
/* C2. 선수 등록: 코치 코드 → 선수 요청 → 코치 승인 */
{
  await call(coach, '/code', { sport: 'golf' });
  const code = (await call(coach, '/state')).j.profiles[coach.me].codes.golf;
  ok(/^[A-Z0-9]{4,10}$/.test(code), 'C2 coach invite code issued');
  ok((await call(player, '/join', { code })).s === 200, 'C2 player requests link with code');
  ok((await doc(coach, 'links', coach.me + '__' + player.me, { status: 'active' })).s === 200, 'C2 coach approves player');
  const st = (await call(coach, '/state')).j;
  ok(st.links[coach.me + '__' + player.me].status === 'active' && st.profiles[player.me], 'C2 coach sees linked player');
  ok((await call(player, '/join', { code: 'ZZZZZZ' })).s === 404, 'C2 wrong code refused');
}
/* C3. 레슨 기록: 선수 작성·수정·코치 열람, 코치 개인 레슨, 남의 레슨 수정 불가 */
const lid = 'l' + RUN + 'a1', clid = 'l' + RUN + 'c1';
{
  ok((await doc(player, 'lessons', lid, { coachId: coach.me, date: '2026-12-18', topics: [], content: '드라이버 레슨', homework: '빈 스윙 50' })).s === 200, 'C3 player writes lesson');
  ok((await doc(player, 'lessons', lid, { coachId: coach.me, date: '2026-12-18', topics: [], content: '드라이버 레슨 (수정)' })).s === 200, 'C3 player edits own lesson');
  const cs = (await call(coach, '/state')).j;
  ok(cs.lessons && cs.lessons[lid] && cs.lessons[lid].content === '드라이버 레슨 (수정)', 'C3 linked coach sees lesson');
  ok((await doc(coach, 'lessons', lid, { content: '코치가 바꿈' })).s === 403, 'C3 coach cannot edit player-written lesson');
  ok((await doc(parent, 'lessons', lid, { content: 'x' })).s === 403, 'C3 stranger cannot edit lesson');
  // 개인 레슨(solo) 코치 작성
  const solo = await user('SoloCoach', { space: 'solo' }); await call(solo, '/code', { sport: 'golf' });
  const sc = (await call(solo, '/state')).j.profiles[solo.me].codes.golf;
  const sp = await user('SoloPlayer', { space: 'solo' });
  ok((await call(sp, '/join', { code: sc })).s === 200 && (await doc(solo, 'links', solo.me + '__' + sp.me, { status: 'active' })).s === 200, 'C3 solo coach links solo player');
  ok((await call(player, '/join', { code: sc })).s === 409, 'C3 academy player cannot join solo coach (space rule unchanged)');
  ok((await doc(solo, 'lessons', clid, { author: 'coach', space: 'solo', playerId: sp.me, date: '2026-12-18', topics: [], content: '코치 레슨 기록' })).s === 200, 'C3 solo coach writes lesson (trial ON, enforce OFF, no plan)');
  ok(((await call(sp, '/state')).j.lessons || {})[clid], 'C3 player sees coach-written lesson');
  ok((await doc(coach, 'feedback', coach.me + '__log__' + player.me + '__2026-12-18', { playerId: player.me, kind: 'log', ref: player.me + '__2026-12-18', text: '좋아요', date: '2026-12-18' })).s === 200, 'C3 coach feedback');
  ok((await doc(player, 'logs', player.me + '__2026-12-18', { checks: { a: true }, minutes: 40, memo: '연습' })).s === 200, 'C3 player practice log');
}
/* C4. 사진·영상: 레슨 사진 업로드·열람(본인·코치)·제3자 차단·삭제, 피드백 영상, 큰 영상 분할 업로드 */
{
  const up = await raw(player, '/media?lesson=' + lid, { method: 'POST', body: PNG, type: 'image/png' });
  const uj = await up.json();
  ok(up.status === 200 && uj.type === 'image' && uj.key.startsWith('lessons/' + player.me + '/' + lid + '/'), 'C4 player uploads lesson photo');
  ok((await doc(player, 'lessons', lid, { coachId: coach.me, date: '2026-12-18', topics: [], content: '드라이버 레슨 (수정)', media: [{ key: uj.key, type: 'image' }] })).s === 200, 'C4 photo attached to lesson');
  const g1 = await raw(player, '/media/' + encodeURIComponent(uj.key));
  ok(g1.status === 200 && new Uint8Array(await g1.arrayBuffer()).length === PNG.length, 'C4 owner downloads photo (bytes intact)');
  ok((await raw(coach, '/media/' + encodeURIComponent(uj.key))).status === 200, 'C4 linked coach views photo');
  ok((await raw(parent, '/media/' + encodeURIComponent(uj.key))).status === 403, 'C4 unlinked member blocked');
  ok((await raw({}, '/media/' + encodeURIComponent(uj.key))).status === 401, 'C4 logged-out blocked');
  ok((await raw(player, '/media?lesson=' + lid, { method: 'POST', body: new Uint8Array(10), type: 'application/pdf' })).status === 400, 'C4 non image/video refused');
  const fv = await raw(coach, '/fbmedia?player=' + player.me, { method: 'POST', body: MP4, type: 'video/mp4' });
  const fj = await fv.json();
  ok(fv.status === 200 && fj.type === 'video' && (await raw(player, '/media/' + encodeURIComponent(fj.key))).status === 200, 'C4 coach feedback video → player can view');
  // 큰 영상 분할 업로드 (R2 multipart, 조각 1개)
  const bs = await call(player, '/upload/start', { type: 'video/mp4', size: 6 * 1024 * 1024, lesson: lid });
  ok(bs.s === 200 && bs.j.uploadId && bs.j.key.startsWith('lessons/' + player.me + '/' + lid + '/'), 'C4 big upload start');
  const part = await raw(player, '/upload/part?key=' + encodeURIComponent(bs.j.key) + '&uploadId=' + encodeURIComponent(bs.j.uploadId) + '&n=1', { method: 'PUT', body: new Uint8Array(6 * 1024 * 1024).fill(1) });
  const pj = await part.json();
  ok(part.status === 200 && pj.etag, 'C4 big upload part');
  ok((await raw(coach, '/upload/part?key=' + encodeURIComponent(bs.j.key) + '&uploadId=' + encodeURIComponent(bs.j.uploadId) + '&n=2', { method: 'PUT', body: new Uint8Array(10) })).status === 403, 'C4 other user cannot add parts');
  const dn = await call(player, '/upload/done', { key: bs.j.key, uploadId: bs.j.uploadId, parts: [pj] });
  const obj = await env.MEDIA.head(bs.j.key);
  ok(dn.s === 200 && obj && obj.size === 6 * 1024 * 1024, 'C4 big upload complete (size intact)');
  ok((await call(player, '/media/' + encodeURIComponent(uj.key), null, 'DELETE')).s === 200 && !(await env.MEDIA.head(uj.key)), 'C4 owner deletes photo');
}
/* C5. 학부모 연결: 선수 코드 발급 → 학부모 연결 → 열람만, 쓰기 불가 → 연결 해제 */
{
  const pc = await call(player, '/pcode', {});
  ok(pc.s === 200 && pc.j.code, 'C5 player issues parent code');
  ok((await call(parent, '/join', { code: pc.j.code })).s === 404, 'C5 parent code not accepted as coach code');
  ok((await call(parent, '/pjoin', { code: pc.j.code })).s === 200, 'C5 parent links');
  const ps = (await call(parent, '/state')).j;
  ok(ps.lessons && ps.lessons[lid] && ps.logs && ps.logs[player.me + '__2026-12-18'], 'C5 parent sees child lessons and logs');
  ok((await doc(parent, 'logs', player.me + '__2026-12-19', { minutes: 1 })).s === 403, 'C5 parent cannot write child records');
  const pid = Object.keys(ps.parents).find((k) => ps.parents[k].parentId === parent.me);
  ok(pid && (await doc(player, 'parents', pid, null, 'delete')).s === 200 && !Object.keys((await call(parent, '/state')).j.lessons || {}).includes(lid), 'C5 child unlinks parent → no more access');
}
/* C6. 보호자 동의 게이트: 확인 전 쓰기·업로드 차단, 확인 후 정상 (무료 체험 켬 상태에서도 그대로) */
{
  const kid = await user('Kid', { agree: { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자', gemail: 'g' + RUN + '@core.local', gok: 1 } });
  ok((await doc(kid, 'logs', kid.me + '__2026-12-18', { minutes: 10 })).s === 403 && (await raw(kid, '/media?lesson=l' + RUN + 'k1', { method: 'POST', body: PNG, type: 'image/png' })).status === 403, 'C6 unconfirmed minor: writes and uploads blocked');
  ok((await call(kid, '/trial/start', { agree: true })).s === 403, 'C6 unconfirmed minor cannot start trial');
  const now = new Date(Date.now() + 9 * 3600e3 - 60e3).toISOString().slice(0, 16);
  ok((await call(A, '/admin/minors', { action: 'confirm', id: kid.me, method: 'email', replyAt: now, replyFrom: 'g' + RUN + '@core.local', ref: '받은편지함' })).s === 200, 'C6 admin confirms guardian');
  ok((await doc(kid, 'logs', kid.me + '__2026-12-18', { minutes: 10 })).s === 200 && (await raw(kid, '/media?lesson=l' + RUN + 'k1', { method: 'POST', body: PNG, type: 'image/png' })).status === 200, 'C6 confirmed minor: normal use');
}
/* C7. 무료 체험을 켠 뒤 기존 회원 권한: 체험을 시작하지 않은 기존 코치는 아무것도 바뀌지 않음 */
{
  const b = (await call(coach, '/state')).j.billing;
  ok(b && b.enforce === false && b.sub.state === 'none' && b.trial.canStart === true, 'C7 existing coach: no plan, enforce OFF, trial optional');
  const more = []; for (let i = 0; i < 21; i++) more.push(await user('M' + i));
  const code = (await call(coach, '/state')).j.profiles[coach.me].codes.golf;
  let okAll = true; for (const m of more) { await call(m, '/join', { code }); okAll = okAll && (await doc(coach, 'links', coach.me + '__' + m.me, { status: 'active' })).s === 200; }
  ok(okAll, 'C7 existing coach approves 22 players total (no limit while enforce OFF)');
  ok((await doc(coach, 'homework', 'h' + RUN + 'c7x', { playerId: player.me, homework: '퍼팅', date: '2026-12-19' })).s === 200, 'C7 existing coach writes homework');
}

console.log(`\n핵심 기능 회귀 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
