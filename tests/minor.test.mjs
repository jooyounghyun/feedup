// 만 14세 미만 보호자 동의: 기존 가입 회원(확인 기록 없음) 제한·소급 확인·증빙 분리·기존 회원 자동 삭제 없음·재동의 이력.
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
const before = await docCount(L1.me);
const st = await call(L1, '/state');
ok(st.s === 200 && JSON.stringify(st.j.logs || {}).includes('옛 기록'), 'M1 legacy minor can still view existing records');
ok((await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-02', data: { date: '2026-12-02', note: '새 기록' } })).s === 403, 'M1 legacy minor cannot write new record');
ok((await call(L1, '/code', { sport: 'golf' })).s === 403 && (await call(L1, '/push/sub', { endpoint: 'https://x' })).s === 403, 'M1 other personal-data writes blocked');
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
ok((await call(L1, '/state')).s === 200 && (await call(L1, '/docs', { op: 'set', col: 'logs', id: L1.me + '__2026-12-03', data: { date: '2026-12-03' } })).s === 403, 'M4 still read-only while pending');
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
ok((await call(admin, '/admin/minors', { action: 'confirm', id: L2.me, method: 'phone', replyAt: kst(), memo: '통화' })).s === 200 && (await call(L2, '/code', { sport: 'golf' })).s === 200, 'M6 legacy confirmed by phone → unblocked');
/* M7. 기존 회원 거부: 보호자 정보·증빙 연락처 파기, 자료는 유지, 조회·탈퇴 가능, 다시 요청 가능 */
const L3 = await user('LegacyKid3'); await call(L3, '/code', { sport: 'golf' }); await setC(L3.me, legacyOf(await getC(L3.me)));
await call(L3, '/consent/guardian', { gname: '보호자3', gemail: 'p3' + RUN + '@minor.local' });
await call(admin, '/admin/minors', { action: 'mailsent', id: L3.me, sentAt: kst() });
const n3 = await docCount(L3.me);
ok((await call(admin, '/admin/minors', { action: 'reject', id: L3.me, memo: '미회신' })).s === 200, 'M7 reject legacy');
c = await getC(L3.me); const p3 = await proof(L3.me);
ok(c.gstatus === 'rejected' && c.guardian === null && c.retro === true && !JSON.stringify(p3).includes('p3' + RUN), 'M7 guardian contact destroyed (consent + evidence)');
ok(p3.events.some((e) => e.what === 'reject' && e.at) && p3.events.some((e) => e.what === 'mailsent' && e.sentAt), 'M7 evidence keeps times·actions');
ok((await docCount(L3.me)) >= n3 - 0 && (await call(L3, '/state')).s === 200 && (await call(L3, '/code', { sport: 'golf' })).s === 403, 'M7 data kept, read ok, write blocked');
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
ok(c.gstatus === 'pending' && !c.retro && c.history.length === 3, 'M8 different guardian → back to pending, history grows');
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

console.log(`\n보호자 동의 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
