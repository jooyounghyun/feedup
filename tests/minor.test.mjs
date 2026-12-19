// 만 14세 미만 보호자 동의: 기존 회원(정책 시행 전 가입)은 이용 유지·별도 확인 대상·자동 삭제 없음, 증빙 분리, 재동의 이력.
// 2026-12-19 대표 결정(적용 대상 변경): 신규 정책 시행 시각(sys/minorPolicy) 이전 가입 = 기존 회원. 기한·자동 취소는 시행 후 신규 가입만.
// 2026-12-19 대표 결정: 신규 가입은 개인정보 수집일부터 5일 안에 확인되지 않거나 거부되면 가입 취소·파기(예약 작업).
// 기존 회원 상태는 API 로 만들 수 없어 로컬 가짜 D1 에 직접 넣어요 (운영 DB 연결 없음). 2026-12-18 대표 지시
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest, scheduledReminders } = await import(pathToFileURL(SRC + '/api.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/minor/v3' } });
const E = { DB: env.DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };
const PW = 'pw-' + crypto.randomUUID(), RUN = Date.now().toString(36);
let pass = 0, failN = 0; const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1;
async function call(sess, path, body) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip || '10.70.0.1' });
  if (body) h.set('content-type', 'application/json');
  if (sess.cookie) h.set('cookie', sess.cookie);
  const r = await onRequest({ request: new Request('https://feedup.test/api' + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }), env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
const AG = { terms: 1, privacy: 1, overseas: 1, age: '14+' };
async function user(name, email) {
  const s = { ip: '10.70.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250) };
  const r = await call(s, '/auth/signup', { email: email || name.toLowerCase() + ipn + RUN + '@minor.local', password: PW, name, space: 'academy', agree: AG });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me; s.email = email || ''; return s;
}
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const getC = async (id) => { const r = await q("SELECT data FROM docs WHERE col='consents' AND id=?", id); return r[0] ? JSON.parse(r[0].data) : null; };
const setC = (id, d) => env.DB.prepare("UPDATE docs SET data=? WHERE col='consents' AND id=?").bind(JSON.stringify(d), id).run();
const proof = async (id) => { const r = await q("SELECT data FROM docs WHERE col='gproof' AND id=?", id); return r[0] ? JSON.parse(r[0].data) : null; };
const docCount = async (id) => (await q('SELECT COUNT(*) AS n FROM docs WHERE owner=? OR player=?', id, id))[0].n;
const kst = (offMin = -1) => new Date(Date.now() + 9 * 3600e3 + offMin * 60e3).toISOString().slice(0, 16);
// 예전 A안 이전 방식의 만 14세 미만 동의서 (보호자 이름·휴대폰, 상태 기록 없음)
const legacyOf = (c) => ({ version: c.version, terms: true, privacy: true, overseas: true, age14: false, guardian: { name: '옛보호자', phone: '010-0000-0000' }, at: Date.now() - 90 * 864e5 });

const admin = await user('Admin', 'admin@test.local');
/* M1. 기존 회원: 기록이 있는 상태에서 기존 방식 만 14세 미만 동의서로 바꿈 → 조회 가능, 새 기록 작성 막힘 */
const L1 = await user('LegacyKid');
ok((await call(L1, '/code', { sport: 'golf' })).s === 200, 'M1 setup: legacy kid had used the app');
ok((await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-01', data: { date: '2026-12-01', memo: '옛 기록' } })).s === 200, 'M1 setup: old record');
await setC(L1.me, legacyOf(await getC(L1.me)));
let before = await docCount(L1.me);
const st = await call(L1, '/state');
ok(st.s === 200 && JSON.stringify(st.j.logs || {}).includes('옛 기록'), 'M1 legacy minor can still view existing records');
ok((await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-02', data: { date: '2026-12-02', note: '새 기록' } })).s === 200, 'M1 legacy minor keeps writing (permission unchanged)');
ok((await call(L1, '/code', { sport: 'golf' })).s === 200, 'M1 legacy minor other writes unchanged');
before = await docCount(L1.me);
ok((await call(L1, '/consent', { agree: AG })).s === 403, 'M1 cannot self-switch to 14+');
/* M2. 예약 작업: 기존 회원은 자동 삭제 없음, 신규 가입은 수집 후 5일 지나면 취소·파기 (5일 안은 유지) */
const N1 = { ip: '10.71.0.1' };
await call(N1, '/auth/signup', { email: 'newkid' + RUN + '@minor.local', password: PW, name: 'NewKid', space: 'academy', agree: { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '새보호자', gemail: 'newparent' + RUN + '@minor.local', gok: 1 } });
N1.me = (await call(N1, '/me')).j.me;
const N2 = { ip: '10.71.0.2' };
await call(N2, '/auth/signup', { email: 'newkid2' + RUN + '@minor.local', password: PW, name: 'NewKid2', space: 'academy', agree: { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '새보호자2', gemail: 'newparent2' + RUN + '@minor.local', gok: 1 } });
N2.me = (await call(N2, '/me')).j.me;
const nc = await getC(N1.me);
ok(nc.collectedAt > 0 && nc.retro === undefined, 'M2 new signup records collection time');
await setC(N1.me, { ...nc, collectedAt: Date.now() - 5 * 864e5 - 60e3, at: Date.now() - 5 * 864e5 - 60e3 }); // 5일 1분 지난 대기
const nc2 = await getC(N2.me); await setC(N2.me, { ...nc2, collectedAt: Date.now() - 5 * 864e5 + 3600e3, at: Date.now() - 5 * 864e5 + 3600e3 }); // 4일 23시간
// 기한 안에 같은 보호자로 다시 동의해도 기한은 늘어나지 않아요
const c0 = (await getC(N2.me)).collectedAt;
await call(N2, '/consent', { agree: { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '새보호자2', gemail: 'newparent2' + RUN + '@minor.local', gok: 1 } });
ok((await getC(N2.me)).collectedAt === c0, 'M2 re-consent does not extend the deadline');
const mc0 = (await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n;
const sr = await scheduledReminders(E);
ok((await docCount(L1.me)) === before, 'M2 legacy member not auto-deleted after scheduled run');
ok(!(await getC(N1.me)) && (await q('SELECT 1 FROM users WHERE id=?', N1.me.slice(2))).length === 0 && (await docCount(N1.me)) === 0 && !(await proof(N1.me)), 'M2 new signup past 5 days → cancelled, account·data·evidence destroyed');
ok(!!(await getC(N2.me)) && (await q('SELECT 1 FROM users WHERE id=?', N2.me.slice(2))).length === 1, 'M2 new signup within 5 days kept');
const mcs = await q("SELECT data FROM docs WHERE col='minorcancel'");
ok(mcs.length === mc0 + 1 && sr.minorCancelled === 1, 'M2 one anonymous cancellation record');
const mcl = mcs.map((r) => r.data).join('');
ok(!mcl.includes(N1.me) && !mcl.includes('newkid') && !mcl.includes('newparent') && /"reason":"expired"/.test(mcl), 'M2 cancellation record has no personal info');
ok((await call(N1, '/state')).s === 401, 'M2 cancelled session gone');
/* M3. 관리자 목록: 기존 가입 표시, 관리자 삭제 불가 */
let A = await call(admin, '/admin/minors');
const row = (id) => A.j.minors.find((m) => m.id === id);
ok(row(L1.me) && row(L1.me).status === 'legacy' && row(L1.me).retro === true && row(L1.me).guardian.phone, 'M3 admin sees legacy (no confirmation record)');
ok(A.j.deadlineReview === false && A.j.deadlineDays === 5 && row(N2.me) && row(N2.me).deadline === row(N2.me).collectedAt + 5 * 864e5 && row(L1.me).deadline === null, 'M3 5-day deadline shown for new signups only');
ok((await call(admin, '/admin/minors', { action: 'delete', id: L1.me })).s === 400 && (await docCount(L1.me)) === before, 'M3 admin cannot delete legacy member data');
/* M4. 소급 확인 ① 앱에서 보호자 이메일 등록 → 대기(소급), 여전히 조회만 */
ok((await call(L1, '/consent/guardian', { gname: '보호자', gemail: 'bad?x@t.local' })).s === 400, 'M4 bad guardian email refused');
ok((await call(L1, '/consent/guardian', { gname: '새보호자', gemail: 'Parent.L1@minor.local' })).s === 200, 'M4 legacy kid submits guardian email');
let c = await getC(L1.me);
ok(c.gstatus === 'pending' && c.retro === true && c.guardian.email === 'parent.l1@minor.local' && c.history && c.history.length === 1 && c.history[0].gstatus === 'legacy', 'M4 pending (retro), previous consent kept in history');
ok(!JSON.stringify(c.history).includes('010-0000-0000') && !JSON.stringify(c.history).includes('parent.l1'), 'M4 history keeps no guardian contact');
ok((await call(L1, '/state')).s === 200 && (await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-03', data: { date: '2026-12-03' } })).s === 200, 'M4 legacy keeps using the app while pending (retro)');
ok((await call(admin, '/admin/minors', { action: 'delete', id: L1.me })).s === 400, 'M4 retro pending still not deletable by admin');
/* M5. 증빙: 발송 → 회신 확인, 아동에게 내부 메모·관리자 정보 비노출 */
ok((await call(admin, '/admin/minors', { action: 'mailsent', id: L1.me, sentAt: kst(), ref: '보낸편지함', memo: 'INTERNAL-MEMO-1' })).s === 200, 'M5 mail-sent recorded');
const cf = await call(admin, '/admin/minors', { action: 'confirm', id: L1.me, method: 'email', replyAt: kst(), replyFrom: 'other@minor.local', ref: '받은편지함 Re:', memo: 'INTERNAL-MEMO-2' });
ok(cf.s === 200, 'M5 confirm with evidence');
const p = await proof(L1.me);
const conf = p.events.find((e) => e.what === 'confirm'), sent = p.events.find((e) => e.what === 'mailsent');
ok(sent.sentAt && sent.to === 'parent.l1@minor.local' && sent.by === 'admin@test.local' && sent.at, 'M5 evidence: send time·recipient·admin·record time');
ok(conf.replyAt && conf.replyFrom === 'other@minor.local' && conf.matches === false && conf.method === 'email' && conf.ref && conf.by === 'admin@test.local' && conf.status === 'pending', 'M5 evidence: reply time·sender (mismatch flagged)·method·storage·admin');
const ks = JSON.stringify((await call(L1, '/state')).j);
ok(!ks.includes('INTERNAL-MEMO') && !ks.includes('admin@test.local') && !ks.includes('받은편지함') && !ks.includes('other@minor.local'), 'M5 child state has no admin memo·admin email·evidence');
c = await getC(L1.me);
ok(!JSON.stringify(c).includes('INTERNAL-MEMO') && !('greject' in c) && c.gconfirm.method === 'email' && !c.gconfirm.memo && !c.gconfirm.by, 'M5 consent doc stores status only (memo separated)');
ok((await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-04', data: { date: '2026-12-04', note: '확인 후' } })).s === 200, 'M5 confirmed → writes allowed');
/* M6. 소급 확인 ② 기존 회원 보호자 전화 확인 */
const L2 = await user('LegacyKid2'); await setC(L2.me, legacyOf(await getC(L2.me)));
ok((await call(admin, '/admin/minors', { action: 'confirm', id: L2.me, method: 'phone' })).s === 400, 'M6 phone confirm needs call time');
ok((await call(admin, '/admin/minors', { action: 'confirm', id: L2.me, method: 'phone', replyAt: kst(), memo: '통화' })).s === 200 && (await call(L2, '/code', { sport: 'golf' })).s === 200, 'M6 legacy confirmed by phone');
/* M7. 기존 회원 거부: 보호자 정보·증빙 연락처 파기, 자료는 유지, 조회·탈퇴 가능, 다시 요청 가능 */
const L3 = await user('LegacyKid3'); await call(L3, '/code', { sport: 'golf' }); await setC(L3.me, legacyOf(await getC(L3.me)));
await call(L3, '/consent/guardian', { gname: '보호자3', gemail: 'p3' + RUN + '@minor.local' });
await call(admin, '/admin/minors', { action: 'mailsent', id: L3.me, sentAt: kst() });
const n3 = await docCount(L3.me);
ok((await call(admin, '/admin/minors', { action: 'reject', id: L3.me, memo: '미회신' })).s === 200, 'M7 reject legacy');
c = await getC(L3.me); const p3 = await proof(L3.me);
ok(c.gstatus === 'rejected' && c.guardian === null && c.retro === true && !JSON.stringify(p3).includes('p3' + RUN), 'M7 guardian contact destroyed (consent + evidence)');
ok(p3.events.some((e) => e.what === 'reject' && e.at) && p3.events.some((e) => e.what === 'mailsent' && e.sentAt), 'M7 evidence keeps times·actions');
ok((await docCount(L3.me)) >= n3 - 0 && (await call(L3, '/state')).s === 200 && (await call(L3, '/code', { sport: 'golf' })).s === 403, 'M7 guardian refused (explicit) → data kept, read ok, write blocked');
ok((await call(L3, '/consent/guardian', { gname: '보호자3', gemail: 'p3b' + RUN + '@minor.local' })).s === 200 && (await getC(L3.me)).gstatus === 'pending', 'M7 legacy can request again');
ok((await call(L3, '/account/delete', { password: PW })).s === 200 && !(await proof(L3.me)) && (await docCount(L3.me)) === 0, 'M7 self-withdrawal removes account, data and evidence');
/* M8. 재동의 구조 (약관 버전은 그대로): 이력 보존, 같은 보호자로 확인된 회원은 확인 유지 */
const K = { ip: '10.72.0.1' };
const ge = 'kparent' + RUN + '@minor.local', U14 = { terms: 1, privacy: 1, overseas: 1, age: 'u14', gname: '보호자K', gemail: ge, gok: 1 };
await call(K, '/auth/signup', { email: 'k' + RUN + '@minor.local', password: PW, name: 'K', space: 'academy', agree: U14 });
K.me = (await call(K, '/me')).j.me;
await call(admin, '/admin/minors', { action: 'confirm', id: K.me, method: 'email', replyAt: kst(), replyFrom: ge, ref: 'inbox' });
ok((await call(K, '/consent', { agree: U14 })).s === 200, 'M8 re-consent ok');
c = await getC(K.me);
ok(c.gstatus === 'confirmed' && c.gconfirm && c.greconfirm === false && c.history.length === 1 && c.history[0].gstatus === 'confirmed' && c.history[0].gconfirmAt, 'M8 same guardian: confirmation kept, previous consent in history');
await setC(K.me, { ...c, gconfirm: { ...c.gconfirm, version: 'old-version' } }); // 예전 버전 약관에서 확인된 경우를 흉내
await call(K, '/consent', { agree: U14 });
c = await getC(K.me);
ok(c.gstatus === 'confirmed' && c.greconfirm === true && c.history.length === 2, 'M8 confirmed under older version → not blocked, flagged for guardian re-check');
A = await call(admin, '/admin/minors');
ok(row(K.me).greconfirm === true, 'M8 admin sees re-check flag');
await call(K, '/consent', { agree: { ...U14, gemail: 'other' + ge } });
c = await getC(K.me);
// 2026-12-19: 확인된 회원이 다른 보호자 이메일을 적어도 확인 대기로 되돌리지 않아요 (되돌리면 첫 수집일 기준 기한이 지나 자동 가입 취소 대상이 됨)
ok(c.gstatus === 'confirmed' && c.guardian.email === ge && c.gchangeReq && c.gchangeReq.email === 'other' + ge && c.greconfirm === true && !c.retro && c.history.length === 3, 'M8 different guardian → stays confirmed, change request recorded, history grows');
for (let i = 0; i < 25; i++) await call(K, '/consent', { agree: U14 });
ok((await getC(K.me)).history.length === 20, 'M8 history capped at 20');
/* M9. 기존 회원 소급 대기는 기한이 지나도 자동 삭제하지 않음 / 확인된 신규 회원도 그대로 */
const L4 = await user('LegacyKid4'); await setC(L4.me, legacyOf(await getC(L4.me)));
await call(L4, '/consent/guardian', { gname: '보호자4', gemail: 'p4' + RUN + '@minor.local' });
const c4 = await getC(L4.me); await setC(L4.me, { ...c4, greqAt: Date.now() - 40 * 864e5, at: Date.now() - 400 * 864e5 });
const KC = { ip: '10.72.0.9' };
await call(KC, '/auth/signup', { email: 'kc' + RUN + '@minor.local', password: PW, name: 'KC', space: 'academy', agree: { ...U14, gemail: 'kc' + ge } });
KC.me = (await call(KC, '/me')).j.me;
await call(admin, '/admin/minors', { action: 'confirm', id: KC.me, method: 'email', replyAt: kst(), replyFrom: 'kc' + ge, ref: 'inbox' });
const ck = await getC(KC.me); await setC(KC.me, { ...ck, collectedAt: Date.now() - 30 * 864e5 });
await scheduledReminders(E);
ok(!!(await getC(L4.me)) && (await getC(L4.me)).gstatus === 'pending', 'M9 retro pending past deadline not auto-deleted');
ok(!!(await getC(KC.me)) && (await call(KC, '/code', { sport: 'golf' })).s === 200, 'M9 confirmed new member kept and usable after 5 days');
/* M10. 관리자 거부: 신규 가입은 즉시 취소·파기 */
const KR = { ip: '10.72.0.10' };
await call(KR, '/auth/signup', { email: 'kr' + RUN + '@minor.local', password: PW, name: 'KR', space: 'academy', agree: { ...U14, gemail: 'kr' + ge } });
KR.me = (await call(KR, '/me')).j.me;
await call(admin, '/admin/minors', { action: 'mailsent', id: KR.me, sentAt: kst() });
const rr = await call(admin, '/admin/minors', { action: 'reject', id: KR.me, memo: '거부 회신' });
ok(rr.s === 200 && !rr.j.minors.find((m) => m.id === KR.me) && !(await getC(KR.me)) && !(await proof(KR.me)) && (await q('SELECT 1 FROM users WHERE id=?', KR.me.slice(2))).length === 0, 'M10 new signup reject → cancelled immediately, data and evidence destroyed');
const last = JSON.parse((await q("SELECT data FROM docs WHERE col='minorcancel' ORDER BY updated DESC LIMIT 1"))[0].data);
ok(last.reason === 'rejected' && last.by === 'admin@test.local' && !JSON.stringify(last).includes(KR.me), 'M10 anonymous cancellation record (reason·admin)');

/* M11. 적용 대상 변경 (2026-12-19): 신규 정책 시행 시각 기준으로 기존·신규 구분 */
const sysP = async () => { const r = await q("SELECT data FROM docs WHERE col='sys' AND id='minorPolicy'"); return r[0] ? JSON.parse(r[0].data) : null; };
const P0 = await sysP();
ok(P0 && P0.startAt > 0 && P0.startAt <= Date.now(), 'M11 policy start recorded once on first run');
await scheduledReminders(E); await call(admin, '/admin/minors');
ok((await sysP()).startAt === P0.startAt, 'M11 policy start never moves (cron, admin)');
A = await call(admin, '/admin/minors');
ok(A.j.policyStart === P0.startAt && typeof A.j.legacyUnconfirmed === 'number', 'M11 admin sees policy start and legacy count');
const setCreated = (me, t) => env.DB.prepare('UPDATE users SET created=? WHERE id=?').bind(t, me.slice(2)).run();
// (a) 시행 전 가입했지만 동의서가 새 방식(pending, retro 표시 없음)인 회원 → 가입 시각으로 기존 회원
const G1 = { ip: '10.73.0.1' };
await call(G1, '/auth/signup', { email: 'g1' + RUN + '@minor.local', password: PW, name: 'G1', space: 'academy', agree: { ...U14, gemail: 'g1' + ge } });
G1.me = (await call(G1, '/me')).j.me;
ok((await call(G1, '/code', { sport: 'golf' })).s === 403, 'M11 (control) post-start u14 signup is blocked until confirmed');
await setCreated(G1.me, P0.startAt - 30 * 864e5);
const g1c = await getC(G1.me); await setC(G1.me, { ...g1c, collectedAt: Date.now() - 20 * 864e5, at: Date.now() - 20 * 864e5 });
ok((await call(G1, '/me')).j.legacyMember === true, 'M11 /me marks pre-start member as legacy');
ok((await call(G1, '/code', { sport: 'golf' })).s === 200 && (await call(G1, '/docs', { op: 'set', col: 'logs', id: G1.me + '__2026-12-05', data: { date: '2026-12-05' } })).s === 200, 'M11 pre-start member not blocked');
const g1n = await docCount(G1.me);
const mcA = (await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n;
await scheduledReminders(E);
ok(!!(await getC(G1.me)) && (await q('SELECT 1 FROM users WHERE id=?', G1.me.slice(2))).length === 1 && (await docCount(G1.me)) === g1n, 'M11 pre-start member past 5 days → not cancelled, data intact');
ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n === mcA, 'M11 no cancellation record for legacy');
A = await call(admin, '/admin/minors');
ok(row(G1.me).kind === 'legacy' && row(G1.me).retro === true && row(G1.me).deadline === null && row(G1.me).restricted === false, 'M11 admin: legacy, no deadline, not restricted');
ok((await call(admin, '/admin/minors', { action: 'delete', id: G1.me })).s === 400 && (await docCount(G1.me)) === g1n, 'M11 admin cannot delete pre-start member');
// (b) 시행 전 가입·동의서 없음 → 지금 만 14세 미만으로 동의 → 기존 회원 확인 대상
const G2 = await user('G2');
await setCreated(G2.me, P0.startAt - 60 * 864e5);
await env.DB.prepare("DELETE FROM docs WHERE col='consents' AND id=?").bind(G2.me).run();
ok((await call(G2, '/consent', { agree: { ...U14, gemail: 'g2' + ge } })).s === 200, 'M11 pre-start member first consent as u14');
c = await getC(G2.me);
ok(c.retro === true && c.gstatus === 'pending', 'M11 marked retro (legacy check target)');
ok((await call(G2, '/code', { sport: 'golf' })).s === 200, 'M11 pre-start member keeps using the app');
await setC(G2.me, { ...c, collectedAt: Date.now() - 10 * 864e5 });
// (c) 다시 로그인 + 약관 재동의(버전 바뀐 상황 흉내)해도 신규로 바뀌지 않음
await call(G2, '/auth/logout', {}); G2.cookie = '';
ok((await call(G2, '/auth/login', { email: (await q('SELECT email FROM users WHERE id=?', G2.me.slice(2)))[0].email, password: PW })).s === 200, 'M11 re-login ok');
await setC(G2.me, { ...(await getC(G2.me)), version: 'old-version' });
ok((await call(G2, '/consent', { agree: { ...U14, gemail: 'g2' + ge } })).s === 200, 'M11 re-consent ok');
c = await getC(G2.me);
ok(c.retro === true && (await call(G2, '/code', { sport: 'golf' })).s === 200, 'M11 after re-login·re-consent still legacy, not blocked');
const g2n = await docCount(G2.me);
await scheduledReminders(E);
ok(!!(await getC(G2.me)) && (await docCount(G2.me)) === g2n, 'M11 cron keeps re-consented legacy member');
// (d) 기존 회원 관리자 "거부": 가입 취소 아님, 기록 유지, 새 기록만 제한
ok((await call(admin, '/admin/minors', { action: 'reject', id: G1.me, memo: '보호자 거부' })).s === 200 && !!(await getC(G1.me)) && (await docCount(G1.me)) >= g1n - 1, 'M11 legacy reject → not cancelled, data kept');
ok((await call(G1, '/code', { sport: 'golf' })).s === 403 && (await call(G1, '/state')).s === 200, 'M11 legacy reject → write limited, read ok');
// (e) 시행 후 가입 = 신규: 5일 지나면 취소 (가입 시각 기준)
const G3 = { ip: '10.73.0.3' };
await call(G3, '/auth/signup', { email: 'g3' + RUN + '@minor.local', password: PW, name: 'G3', space: 'academy', agree: { ...U14, gemail: 'g3' + ge } });
G3.me = (await call(G3, '/me')).j.me;
ok((await call(G3, '/me')).j.legacyMember === false, 'M11 post-start member not legacy');
const g3c = await getC(G3.me); await setC(G3.me, { ...g3c, collectedAt: Date.now() - 6 * 864e5 });
await scheduledReminders(E);
ok(!(await getC(G3.me)) && (await q('SELECT 1 FROM users WHERE id=?', G3.me.slice(2))).length === 0, 'M11 post-start signup past 5 days cancelled');
// (f) 가입 시각을 알 수 없으면 안전하게 기존 회원 (자동 삭제 없음)
const G4 = { ip: '10.73.0.4' };
await call(G4, '/auth/signup', { email: 'g4' + RUN + '@minor.local', password: PW, name: 'G4', space: 'academy', agree: { ...U14, gemail: 'g4' + ge } });
G4.me = (await call(G4, '/me')).j.me;
await setCreated(G4.me, 0); await setC(G4.me, { ...(await getC(G4.me)), collectedAt: Date.now() - 9 * 864e5 });
await scheduledReminders(E);
ok(!!(await getC(G4.me)), 'M11 unknown signup time → not auto-deleted');
// (g) 기존 회원 전원 확인: 이번 실행 내내 기존 회원 중 자동 삭제된 사람 없음
for (const L of [L1, L2, G1, G2]) ok((await q('SELECT 1 FROM users WHERE id=?', L.me.slice(2))).length === 1, 'M11 legacy account still exists ' + L.me);

/* M12. 최종 보완 지시 (2026-12-19): 기존 회원 명시적 거부 → 동의 확인 전까지 작성·수정 제한, 조회·탈퇴 유지, 확인 시 재개.
   확인 기록 없는 기존 회원은 기존 이용 유지 + 동의가 필요한 새 처리(유료 신청·결제·무료 체험)만 제한. 자동 삭제 대상 0 */
const NEWP = '만 14세 미만 회원은 보호자 동의가 확인된 뒤';
// 운영에서 이미 알림을 켜 둔 기존 회원 흉내 (구독 1건)
const putOld = (me) => env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('pushsub',?,?,NULL,NULL,?,?)").bind('pold' + RUN, me, JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/old', keys: { p256dh: 'x', auth: 'y' }, lang: 'ko', at: Date.now() }), Date.now()).run();
// (a) 거부된 기존 회원 G1: 새 기록·기존 기록 수정 모두 막힘, 조회 가능
const g1rec = G1.me + '__2026-12-05';
ok((await call(G1, '/docs', { op: 'set', col: 'logs', id: G1.me + '__2026-12-06', data: { date: '2026-12-06' } })).s === 403, 'M12 refused legacy: new record blocked');
ok((await call(G1, '/docs', { op: 'set', col: 'logs', id: g1rec, data: { date: '2026-12-05', memo: '수정' } })).s === 403, 'M12 refused legacy: edit existing record blocked');
const g1st = await call(G1, '/state');
ok(g1st.s === 200 && JSON.stringify(g1st.j).includes(g1rec), 'M12 refused legacy: existing records viewable');
ok((await getC(G1.me)).grefused === true, 'M12 refusal recorded (grefused)');
// (b) 보호자 정보를 다시 내거나 다시 동의해도 제한 유지 (우회 차단)
ok((await call(G1, '/consent/guardian', { gname: '다른보호자', gemail: 'g1b' + ge })).s === 200 && (await getC(G1.me)).gstatus === 'pending', 'M12 refused legacy may request again');
ok((await call(G1, '/code', { sport: 'golf' })).s === 403 && (await getC(G1.me)).grefused === true, 'M12 re-request does not lift the restriction');
ok((await call(G1, '/consent', { agree: { ...U14, gemail: 'g1c' + ge } })).s === 200 && (await getC(G1.me)).grefused === true && (await call(G1, '/code', { sport: 'golf' })).s === 403, 'M12 re-consent does not lift the restriction');
A = await call(admin, '/admin/minors');
ok(row(G1.me).restricted === true && row(G1.me).grefused === true && row(G1.me).kind === 'legacy' && row(G1.me).deadline === null, 'M12 admin: refused legacy restricted, no deadline');
// (c) 관리자 동의 확인 → 정상 이용 재개
ok((await call(admin, '/admin/minors', { action: 'confirm', id: G1.me, method: 'email', replyAt: kst(), replyFrom: 'g1c' + ge, ref: 'inbox' })).s === 200, 'M12 admin confirms guardian');
c = await getC(G1.me);
ok(c.gstatus === 'confirmed' && !c.grefused && (await call(G1, '/docs', { op: 'set', col: 'logs', id: g1rec, data: { date: '2026-12-05', memo: '수정' } })).s === 200, 'M12 confirmed → normal use resumes (edit ok)');
// (d) 확인 기록 없는 기존 회원 G2(소급 대기): 기존 기능은 그대로, 동의가 필요한 새 처리만 막힘
ok((await call(G2, '/docs', { op: 'set', col: 'logs', id: G2.me + '__2026-12-07', data: { date: '2026-12-07' } })).s === 200, 'M12 unconfirmed legacy: records still writable');
const t2 = await call(G2, '/trial/start', { agree: true });
ok(t2.s === 403 && (t2.j.error || '').includes(NEWP), 'M12 unconfirmed legacy: trial start needs guardian consent');
const b2 = await call(G2, '/billing/request', { plan: 'c20m' });
ok(b2.s === 403 && (b2.j.error || '').includes(NEWP), 'M12 unconfirmed legacy: plan request needs guardian consent');
const b2c = await call(G2, '/billing/request', { plan: 'c20m', cancel: true });
ok(!(b2c.j.error || '').includes(NEWP), 'M12 plan request cancel not blocked');
const p2 = await call(G2, '/pay/prepare', { plan: 'c20m' });
ok(p2.s === 403 && (p2.j.error || '').includes(NEWP), 'M12 unconfirmed legacy: payment needs guardian consent');
await putOld(G2.me);
const ps2 = await call(G2, '/push/sub', { sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/x' + RUN, keys: { p256dh: 'x', auth: 'y' } } });
ok(ps2.s === 403 && (ps2.j.error || '').includes(NEWP), 'M12 unconfirmed legacy: new push subscription needs guardian consent');
ok(!((await call(G2, '/push/unsub', { endpoint: 'https://fcm.googleapis.com/fcm/send/x' + RUN })).j.error || '').includes(NEWP), 'M12 push unsubscribe not blocked');
ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='pushsub' AND owner=?", G2.me))[0].n === 1, 'M12 existing push subscription kept (not deleted)');
// 확인된 만 14세 미만은 이 제한 없음
const t1 = await call(G1, '/trial/start', { agree: true });
ok(!(t1.j.error || '').includes(NEWP), 'M12 confirmed minor: no guardian gate on trial');
ok(!((await call(G1, '/push/sub', { sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/g1' + RUN, keys: { p256dh: 'x', auth: 'y' } } })).j.error || '').includes(NEWP), 'M12 confirmed minor: push subscribe not gated');
// (e) 거부된 기존 회원도 탈퇴 가능
const G5 = await user('G5'); await setCreated(G5.me, P0.startAt - 10 * 864e5);
await env.DB.prepare("DELETE FROM docs WHERE col='consents' AND id=?").bind(G5.me).run();
await call(G5, '/consent', { agree: { ...U14, gemail: 'g5' + ge } });
await call(admin, '/admin/minors', { action: 'reject', id: G5.me, memo: '보호자 거부' });
ok((await call(G5, '/code', { sport: 'golf' })).s === 403, 'M12 G5 refused → restricted');
ok((await call(G5, '/account/delete', { password: PW })).s === 200 && (await q('SELECT 1 FROM users WHERE id=?', G5.me.slice(2))).length === 0, 'M12 refused legacy can withdraw');
// (f) 운영 배포 전 검증 흉내: 기존 회원만 있는 상태에서 예약 작업을 여러 번 돌려도 삭제 0건
const legacyIds = [L1, L2, G1, G2].map((x) => x.me);
const snap = async () => ({ users: (await q("SELECT COUNT(*) AS n FROM users WHERE ('u_'||id) IN (" + legacyIds.map(() => '?').join(',') + ')', ...legacyIds))[0].n,
  docs: (await q('SELECT COUNT(*) AS n FROM docs WHERE owner IN (' + legacyIds.map(() => '?').join(',') + ') OR player IN (' + legacyIds.map(() => '?').join(',') + ')', ...legacyIds, ...legacyIds))[0].n,
  cancels: (await q("SELECT COUNT(*) AS n FROM docs WHERE col='minorcancel'"))[0].n });
for (const L of legacyIds) { const cc = await getC(L); await setC(L, { ...cc, collectedAt: Date.now() - 365 * 864e5, at: Date.now() - 365 * 864e5, greqAt: Date.now() - 365 * 864e5 }); }
const s0 = await snap();
for (let i = 0; i < 3; i++) await scheduledReminders(E);
const s1 = await snap();
ok(s0.users === 4 && s1.users === 4 && s1.docs === s0.docs && s1.cancels === s0.cancels, 'M12 legacy snapshot: 3 scheduled runs → 0 deletions (users ' + s1.users + ', docs ' + s0.docs + '→' + s1.docs + ')');

console.log(`\n보호자 동의 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
