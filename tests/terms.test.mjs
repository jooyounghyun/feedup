// 약관 정식 시행(버전 변경) 테스트: tools/finalize-terms.mjs 로 시행일·버전을 바꾼 코드 사본을 만들고,
// 바꾸기 전 버전으로 가입한 회원(성인 골프·PT, 보호자 확인된 신규 만 14세 미만, 기존 만 14세 미만)이 바뀐 뒤 재동의하는 흐름을 확인해요.
// - 이전 버전 동의 회원은 화면에서 재동의 대상 (동의 버전 ≠ 새 버전), 재동의하면 새 버전 저장·이전 동의 이력 보존
// - 보호자 확인된 신규 아동: 재동의 후에도 이용 가능, '새 버전 보호자 재확인 필요' 표시. 보호자 이메일을 다르게 적어도 확인 대기로 되돌리지 않음
// - 기존 아동: 기존 회원(retro) 그대로, 기한·자동 취소 없음
// - 예약 작업을 돌려도 자동 삭제(가입 취소) 0건
// 로컬 가짜 D1 만 사용 (운영 연결 없음)
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
const HERE = fileURLToPath(new URL('.', import.meta.url)), ROOT = fileURLToPath(new URL('..', import.meta.url));
const verOf = (p) => (readFileSync(p, 'utf8').match(/const TERMS_VERSION ?= ?'([^']+)'/) || [])[1];
// 두 가지 상태를 모두 검사해요: (가) 아직 초안 → 사본에 정식 시행 스크립트를 돌려 새 버전을 만듦, (나) 이미 정식 시행 처리됨(배포 직전)
// → 실제 파일이 새 버전이고, 운영 회원이 동의했던 초안 버전 서버 사본을 만들어 이전 버전 가입자를 재현해요. 실제 파일은 건드리지 않아요
const FIN = HERE + '.state/terms-fin/';
rmSync(FIN, { recursive: true, force: true }); mkdirSync(FIN + 'public', { recursive: true });
cpSync(ROOT + 'src', FIN + 'src', { recursive: true }); cpSync(ROOT + 'tools', FIN + 'tools', { recursive: true });
for (const f of ['terms.html', 'index.html']) cpSync(ROOT + 'public/' + f, FIN + 'public/' + f);
const FINALIZED = !/2026-10-draft/.test(verOf(ROOT + 'src/api.js'));
let out = '', v1, v2, OLD, NEW, DATE_KO;
if (!FINALIZED) {
  out = execFileSync(process.execPath, [FIN + 'tools/finalize-terms.mjs', '--date', '2026-12-22', '--write'], { encoding: 'utf8' });
  v1 = await import(pathToFileURL(ROOT + 'src/api.js').href);
  v2 = await import(pathToFileURL(FIN + 'src/api.js').href + '?v2');
  OLD = verOf(ROOT + 'src/api.js'); NEW = verOf(FIN + 'src/api.js'); DATE_KO = '2026년 12월 22일';
} else {
  try { execFileSync(process.execPath, [FIN + 'tools/finalize-terms.mjs', '--date', '2026-12-23', '--write'], { encoding: 'utf8', stdio: 'pipe' }); out = 'ran-again'; } catch (e) { out = 'refused: TERMS_VERSION'; }
  writeFileSync(FIN + 'src/api.js', readFileSync(ROOT + 'src/api.js', 'utf8').replace(/(const TERMS_VERSION ?= ?')[^']+(')/, '$12026-10-draft$2'));
  v1 = await import(pathToFileURL(FIN + 'src/api.js').href + '?v1');
  v2 = await import(pathToFileURL(ROOT + 'src/api.js').href);
  OLD = '2026-10-draft'; NEW = verOf(ROOT + 'src/api.js');
  const [y, m, d] = NEW.split('-').map(Number); DATE_KO = y + '년 ' + m + '월 ' + d + '일';
}

const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/terms/v3' } });
const E = { DB: env.DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };
const PW = 'pw-' + crypto.randomUUID(), RUN = Date.now().toString(36);
let pass = 0, failN = 0; const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1, API = v1;
async function call(sess, path, body) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip || '10.80.0.1' });
  if (body) h.set('content-type', 'application/json');
  if (sess.cookie) h.set('cookie', sess.cookie);
  const r = await API.onRequest({ request: new Request('https://feedup.test/api' + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }), env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const AG = { terms: 1, privacy: 1, overseas: 1, age: '14+' };
const U14 = (gname, gemail) => ({ terms: 1, privacy: 1, overseas: 1, age: 'u14', gname, gemail, gok: 1 });
async function user(name, agree, app) {
  const s = { ip: '10.80.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250) };
  const r = await call(s, '/auth/signup', { email: name.toLowerCase() + ipn + RUN + '@terms.local', password: PW, name, space: 'academy', app, agree: agree || AG });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me || (await call(s, '/me')).j.me; return s;
}
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const getC = async (id) => { const r = await q("SELECT data FROM docs WHERE col='consents' AND id=?", id); return r[0] ? JSON.parse(r[0].data) : null; };
const setC = (id, d) => env.DB.prepare("UPDATE docs SET data=? WHERE col='consents' AND id=?").bind(JSON.stringify(d), id).run();
const docCount = async (id) => (await q('SELECT COUNT(*) AS n FROM docs WHERE owner=? OR player=?', id, id))[0].n;
const kst = () => new Date(Date.now() + 9 * 3600e3 - 60e3).toISOString().slice(0, 16);
const log = (s, d) => call(s, '/docs', { op: 'set', col: 'logs', id: s.me + '__' + d, data: { date: d, memo: 'x' } });

/* T0. 정식 시행 스크립트: 시행일 3곳·초안 표시·버전 3곳 */
{ const D = FINALIZED ? ROOT : FIN;
  ok(/2026-10-draft/.test(OLD) && /^\d{4}-\d{2}-\d{2}$/.test(NEW) && verOf(D + 'public/index.html') === NEW && verOf(D + 'src/pt.html') === NEW, 'T0 TERMS_VERSION ' + OLD + ' → ' + NEW + ' in api.js·index.html·pt.html' + (FINALIZED ? ' (real files finalized)' : ''));
  const t = readFileSync(D + 'public/terms.html', 'utf8');
  ok((t.match(new RegExp(DATE_KO + '부터 시행합니다', 'g')) || []).length === 4 && !/초안|○/.test(t), 'T0 terms: 3 effective dates + top notice (' + DATE_KO + '), no draft marker');
  if (FINALIZED) ok(out === 'refused: TERMS_VERSION' && verOf(FIN + 'src/pt.html') === NEW, 'T0 finalize script refuses a second run');
  else ok(/초안/.test(readFileSync(ROOT + 'public/terms.html', 'utf8')), 'T0 real terms.html untouched (still draft until approval)'); }
ok(/TERMS_VERSION/.test(out), 'T0 script output');

/* T1. 이전 버전으로 가입 */
const A = { ip: '10.80.9.1' }; await call(A, '/auth/signup', { email: 'admin@test.local', password: PW, name: '관리자', space: 'academy', agree: AG });
const U = await user('Golfer'), P = await user('PtMember', AG, 'pt');
const NM = await user('NewKid', U14('보호자', 'g1' + RUN + '@terms.local')), NM2 = await user('NewKid2', U14('보호자2', 'g2' + RUN + '@terms.local'));
for (const k of [NM, NM2]) {
  await call(A, '/admin/minors', { action: 'mailsent', id: k.me, sentAt: kst(), ref: '보낸편지함' });
  ok((await call(A, '/admin/minors', { action: 'confirm', id: k.me, method: 'email', replyAt: kst(), replyFrom: 'x@terms.local', ref: '받은편지함' })).s === 200, 'T1 new minor confirmed by admin');
}
// 정식 시행 전에 확인된 신규 아동을 첫 수집일에서 10일 지난 것으로 (기한 5일은 이미 지남)
for (const k of [NM, NM2]) { const c = await getC(k.me); await setC(k.me, { ...c, collectedAt: Date.now() - 10 * 864e5 }); }
const L = await user('LegacyKid'); { const c = await getC(L.me); await setC(L.me, { version: c.version, terms: true, privacy: true, overseas: true, age14: false, guardian: null, at: Date.now() - 90 * 864e5 }); }
ok((await log(NM, '2026-12-19')).s === 200 && (await log(L, '2026-12-19')).s === 200, 'T1 confirmed new minor and legacy minor can write before version change');
const before = { NM: await docCount(NM.me), NM2: await docCount(NM2.me), L: await docCount(L.me) };
const mc0 = (await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n;

/* T2. 정식 시행(새 버전) 코드로 바뀜 */
API = v2;
for (const s of [U, P, NM, L]) ok((await call(s, '/state')).j.consents[s.me].version === OLD, 'T2 old consent kept → client shows re-consent (' + s.me + ')');
ok((await call(U, '/consent', { agree: AG })).s === 200, 'T2 adult golf re-consents');
{ const c = await getC(U.me); ok(c.version === NEW && c.history && c.history[c.history.length - 1].version === OLD, 'T2 new version saved, previous consent in history'); }
ok((await call(P, '/consent', { agree: AG })).s === 200 && (await getC(P.me)).version === NEW, 'T2 PT member re-consents');

/* T3. 보호자 확인된 신규 아동: 같은 보호자로 재동의 → 이용 유지, 재확인 필요 표시 */
ok((await call(NM, '/consent', { agree: U14('보호자', 'g1' + RUN + '@terms.local') })).s === 200, 'T3 confirmed minor re-consents (same guardian)');
{ const c = await getC(NM.me); ok(c.version === NEW && c.gstatus === 'confirmed' && c.greconfirm === true && c.gconfirm && !c.greqAt, 'T3 stays confirmed, greconfirm flagged'); }
ok((await log(NM, '2026-12-20')).s === 200, 'T3 confirmed minor keeps writing after re-consent');
/* T4. 다른 보호자 이메일로 재동의 → 확인 대기로 되돌리지 않음 (기한 지난 수집일 때문에 자동 취소되지 않게) */
ok((await call(NM2, '/consent', { agree: U14('새보호자', 'other' + RUN + '@terms.local') })).s === 200, 'T4 confirmed minor re-consents with different guardian');
{ const c = await getC(NM2.me);
  ok(c.gstatus === 'confirmed' && c.guardian.email === 'g2' + RUN + '@terms.local' && c.gchangeReq && c.gchangeReq.email === 'other' + RUN + '@terms.local' && c.greconfirm === true, 'T4 keeps confirmed guardian, records change request');
  const row = (await call(A, '/admin/minors')).j.minors.find((m) => m.id === NM2.me);
  ok(row && row.gchangeReq && row.greconfirm, 'T4 admin sees change request and reconfirm flag'); }
ok((await log(NM2, '2026-12-20')).s === 200, 'T4 still can write');
/* T5. 기존 아동: 재동의해도 기존 회원(retro), 기한 없음 */
ok((await call(L, '/consent', { agree: U14('엄마', 'mom' + RUN + '@terms.local') })).s === 200, 'T5 legacy minor re-consents');
{ const c = await getC(L.me); ok(c.retro === true && c.version === NEW, 'T5 stays legacy (retro)'); }
ok((await log(L, '2026-12-20')).s === 200, 'T5 legacy keeps writing while pending');
/* T6. 예약 작업: 자동 삭제 0건 */
await v2.scheduledReminders(E);
ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n === mc0, 'T6 scheduled run cancels no signup');
ok((await docCount(NM.me)) >= before.NM && (await docCount(NM2.me)) >= before.NM2 && (await docCount(L.me)) >= before.L && !!(await getC(NM2.me)), 'T6 no member data deleted');

console.log(`\n약관 정식 시행(버전 변경) 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
rmSync(FIN, { recursive: true, force: true });
process.exit(failN ? 1 : 0);
