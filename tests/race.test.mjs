// 담당 변경(transfer) · 연결 해제 경쟁 상황 회귀 테스트.
// 로컬 D1(가짜)에 직접 붙어, 한 요청이 "읽은 뒤 ~ 저장 직전" 사이에 다른 요청을 끼워 넣어 순서를 확정적으로 재현해요.
// 운영 서버·운영 DB 에 연결하지 않아요. tests/run.sh 가 새 로컬 DB(tests/.state/race)를 만든 뒤 실행해요.
import { getPlatformProxy } from 'wrangler';
import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = process.env.SRC || fileURLToPath(new URL('../src', import.meta.url));
const { onRequest } = await import(pathToFileURL(SRC + '/api.js').href);
const { env, dispose } = await getPlatformProxy({ configPath: HERE + 'wrangler.test.jsonc', persist: { path: HERE + '.state/race/v3' } });
// 실행할 때마다 새로 만드는 임시 비밀번호(저장소에 비밀번호를 두지 않음)
const PW = 'pw-' + crypto.randomUUID();

let hookBatch = null, hookSql = null, splitBatch = null;
const DB = {
  prepare(sql) {
    const st = env.DB.prepare(sql);
    if (hookSql && sql.includes(hookSql.match)) {
      const h = hookSql;
      return { bind: (...a) => { const b = st.bind(...a); return { run: async () => { if (hookSql === h) { hookSql = null; await h.fn(); } return b.run(); }, first: (...x) => b.first(...x), all: () => b.all() }; } };
    }
    return st;
  },
  async batch(stmts) {
    // splitBatch: 실제 D1 문장을 그대로 쓰되 한 문장씩 나눠 실행 → "INSERT 만 성공, DELETE 0건" 상황을 실제 로컬 D1 에서 재현
    if (splitBatch) { const f = splitBatch; splitBatch = null; return f(stmts); }
    if (hookBatch) { const f = hookBatch; hookBatch = null; await f(); } return env.DB.batch(stmts); },
};
const E = { DB, MEDIA: env.MEDIA, ADMIN_EMAILS: 'admin@test.local' };

let pass = 0, failN = 0;
const ok = (c, m) => { if (c) pass++; else { failN++; console.log('FAIL', m); } };
let ipn = 1; const RUN = Date.now().toString(36);
async function call(sess, path, body, method) {
  const h = new Headers({ 'cf-connecting-ip': sess.ip });
  if (body) h.set('content-type', 'application/json');
  if (sess.cookie) h.set('cookie', sess.cookie);
  const req = new Request('https://feedup.test/api' + path, { method: method || (body ? 'POST' : 'GET'), headers: h, body: body ? JSON.stringify(body) : undefined });
  const r = await onRequest({ request: req, env: E, params: { path: path.split('?')[0].split('/').filter(Boolean) } });
  const sc = r.headers.get('set-cookie'); if (sc) { const m = sc.match(/fu_sess=([^;]*)/); if (m) sess.cookie = 'fu_sess=' + m[1]; }
  let j = {}; try { j = await r.json(); } catch {}
  return { s: r.status, j };
}
async function user(name) {
  const s = { ip: '10.50.' + Math.floor(ipn / 250) + '.' + (ipn++ % 250) };
  const r = await call(s, '/auth/signup', { email: name.toLowerCase() + ipn + RUN + '@race.local', password: PW, name, space: 'academy', agree: { terms: 1, privacy: 1, overseas: 1, age: '14+' } });
  if (r.s !== 200) throw new Error('signup ' + JSON.stringify(r.j));
  s.me = r.j.me; return s;
}
const doc = (s, col, id, data, op = 'set') => call(s, '/docs', { op, col, id, data });
async function link(coach, player) {
  const st = (await call(coach, '/state')).j;
  await call(player, '/join', { code: st.profiles[coach.me].codes.golf });
  return doc(coach, 'links', coach.me + '__' + player.me, { status: 'active' });
}
const q = async (sql, ...b) => ((await env.DB.prepare(sql).bind(...b).all()).results || []);
const activeLinks = async (p) => (await q("SELECT id FROM docs WHERE col='links' AND player=? AND json_extract(data,'$.status')='active'", p.me)).map((r) => r.id).sort();
const anyLink = async (id) => (await q("SELECT id FROM docs WHERE col='links' AND id=?", id)).length > 0;
const records = async (p) => (await q("SELECT COUNT(*) AS n FROM docs WHERE player=? AND col IN ('homework','feedback','logs','lessons')", p.me))[0].n;

// 아카데미: 대표 O, 프로 A·B·C, 선수 P(A 담당) + 기록(숙제·피드백·연습)
async function setup(tag) {
  const O = await user('O' + tag), A = await user('A' + tag), B = await user('B' + tag), C = await user('C' + tag), P = await user('P' + tag);
  for (const x of [O, A, B, C]) await call(x, '/code', { sport: 'golf' });
  const ac = await call(O, '/academy/create', { name: '경쟁테스트' + tag });
  for (const x of [A, B, C]) { await call(x, '/academy/join', { code: ac.j.code }); await call(O, '/academy/manage', { action: 'approve', id: x.me }); }
  ok((await link(A, P)).s === 200, tag + ' setup link A-P');
  await doc(A, 'homework', 'h' + tag + RUN.slice(-4) + 'x', { playerId: P.me, homework: '퍼팅 30개', date: '2026-12-15' });
  await doc(A, 'feedback', A.me + '__log__' + P.me + '__2026-12-15', { playerId: P.me, kind: 'log', ref: P.me + '__2026-12-15', text: '좋아요', date: '2026-12-15' });
  await doc(P, 'logs', P.me + '__2026-12-15', { checks: { a: true }, minutes: 30 });
  return { O, A, B, C, P, ac: ac.j.id, rec: await records(P) };
}
const L = (c, p) => c.me + '__' + p.me;
const tr = (O, P, from, to) => call(O, '/academy/transfer', { player: P.me, from: from.me, to: to.me });

// S1. 같은 선수를 서로 다른 프로로 동시에: A→B 가 읽은 뒤, A→C 가 먼저 끝남
{
  const { O, A, B, C, P, rec } = await setup('s1');
  let inner;
  hookBatch = async () => { inner = await tr(O, P, A, C); };
  const outer = await tr(O, P, A, B);
  ok(inner.s === 200 && outer.s === 409, 'S1 A→C wins, A→B rejected (' + inner.s + ',' + outer.s + ')');
  ok(JSON.stringify(await activeLinks(P)) === JSON.stringify([L(C, P)]), 'S1 exactly one active link (C): ' + (await activeLinks(P)));
  ok(!(await anyLink(L(B, P))) && !(await anyLink(L(A, P))), 'S1 no leftover A/B link');
  ok((await records(P)) === rec, 'S1 records kept');
}
// S2. 읽은 뒤 A→B→A 로 되돌려진 경우(기존 연결이 새로 만들어짐): 늦게 도착한 A→C 는 적용되면 안 됨
{
  const { O, A, B, C, P, rec } = await setup('s2');
  hookBatch = async () => { await tr(O, P, A, B); await tr(O, P, B, A); };
  const outer = await tr(O, P, A, C);
  ok(outer.s === 409, 'S2 stale A→C rejected after round trip (' + outer.s + ')');
  ok(JSON.stringify(await activeLinks(P)) === JSON.stringify([L(A, P)]), 'S2 player stays with A: ' + (await activeLinks(P)));
  ok(!(await anyLink(L(C, P))), 'S2 no C link');
  ok((await records(P)) === rec, 'S2 records kept');
}
// S3. 담당 변경이 읽은 뒤 선수가 A 연결을 해제 → 담당 변경은 취소, 선수 의사(해제) 유지
{
  const { O, A, B, P, rec } = await setup('s3');
  let un;
  hookBatch = async () => { un = await doc(P, 'links', L(A, P), {}, 'delete'); };
  const outer = await tr(O, P, A, B);
  ok(un.s === 200 && outer.s === 409, 'S3 unlink wins, transfer rejected (' + un.s + ',' + outer.s + ')');
  ok((await activeLinks(P)).length === 0 && !(await anyLink(L(B, P))), 'S3 no link created to B after unlink');
  ok((await records(P)) === rec, 'S3 records kept');
}
// S4. 선수가 해제를 누른 뒤(읽음) 담당 변경이 먼저 끝남 → 해제는 아무것도 지우지 않고 "바뀌었어요" 안내
{
  const { O, A, B, P, rec } = await setup('s4');
  let t;
  hookSql = { match: 'DELETE FROM docs WHERE col=? AND id=? AND data=?', fn: async () => { t = await tr(O, P, A, B); } };
  const un = await doc(P, 'links', L(A, P), {}, 'delete');
  hookSql = null;
  ok(!!t && t.s === 200 && un.s === 409, 'S4 transfer wins, stale unlink reports change (' + (t ? t.s : 'no-guard') + ',' + un.s + ')');
  ok(JSON.stringify(await activeLinks(P)) === JSON.stringify([L(B, P)]), 'S4 exactly one active link (B): ' + (await activeLinks(P)));
  ok((await records(P)) === rec, 'S4 records kept');
}
// S5. 담당 변경이 읽은 뒤 같은 선수가 C 에게도 활성 연결됨(동시 승인 등) → 중복 활성 연결 만들지 않음, A 연결 유지
{
  const { O, A, B, C, P, rec } = await setup('s5');
  hookBatch = async () => {
    await env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('links',?,NULL,?,?,?,?)")
      .bind(L(C, P), P.me, C.me, JSON.stringify({ coachId: C.me, playerId: P.me, status: 'active', sport: 'golf', createdAt: Date.now() }), Date.now()).run();
  };
  const outer = await tr(O, P, A, B);
  ok(outer.s === 409, 'S5 transfer rejected when another active link appeared (' + outer.s + ')');
  ok(await anyLink(L(A, P)), 'S5 A link not deleted');
  ok(!(await anyLink(L(B, P))), 'S5 no B link');
  ok((await records(P)) === rec, 'S5 records kept');
}
// S6. 담당 변경이 읽은 뒤 B 프로가 아카데미에서 빠짐 → 취소, A 연결 유지
{
  const { O, A, B, P, rec } = await setup('s6');
  hookBatch = async () => { await call(O, '/academy/manage', { action: 'remove', id: B.me }); };
  const outer = await tr(O, P, A, B);
  ok(outer.s === 409, 'S6 transfer to removed pro rejected (' + outer.s + ')');
  ok(await anyLink(L(A, P)) && !(await anyLink(L(B, P))), 'S6 A link kept, no B link');
  ok((await records(P)) === rec, 'S6 records kept');
}
// S7. 새 연결 자리에 예전 이동 기록(transferredFrom=A)이 이미 생긴 경우 → INSERT 실패 시 A 연결을 지우면 안 됨 (검수 지적 상황)
{
  const { O, A, B, P, rec } = await setup('s7');
  hookBatch = async () => {
    await env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('links',?,NULL,?,?,?,?)")
      .bind(L(B, P), P.me, B.me, JSON.stringify({ coachId: B.me, playerId: P.me, status: 'active', sport: 'golf', transferredFrom: A.me, createdAt: Date.now() }), Date.now()).run();
  };
  const outer = await tr(O, P, A, B);
  ok(outer.s === 409, 'S7 transfer rejected on conflict (' + outer.s + ')');
  ok(await anyLink(L(A, P)), 'S7 A link NOT deleted when insert failed');
  ok((await records(P)) === rec, 'S7 records kept');
}
// S8. 진짜 동시(순서 미정) 담당 변경 2건 + 해제 1건을 여러 번 → 항상 활성 연결 0~1개, 남은 연결은 요청 중 하나와 일치
{
  for (let k = 0; k < 5; k++) {
    const { O, A, B, C, P, rec } = await setup('s8' + k);
    const rs = await Promise.all([tr(O, P, A, B), tr(O, P, A, C), doc(P, 'links', L(A, P), {}, 'delete')]);
    const act = await activeLinks(P);
    const okSet = act.length <= 1 && act.every((id) => [L(A, P), L(B, P), L(C, P)].includes(id));
    const succ = rs.filter((r) => r.s === 200).length;
    ok(okSet, 'S8#' + k + ' consistent: active=' + act + ' statuses=' + rs.map((r) => r.s));
    ok(succ === 1, 'S8#' + k + ' exactly one of (A→B, A→C, unlink) applied: ' + rs.map((r) => r.s));
    ok((await records(P)) === rec, 'S8#' + k + ' records kept');
  }
}
// S9. 평소 담당 변경 정상 동작 (회귀)
{
  const { O, A, B, P, rec } = await setup('s9');
  const r = await tr(O, P, A, B);
  ok(r.s === 200 && JSON.stringify(await activeLinks(P)) === JSON.stringify([L(B, P)]), 'S9 normal transfer works');
  const r2 = await tr(O, P, B, A);
  ok(r2.s === 200 && JSON.stringify(await activeLinks(P)) === JSON.stringify([L(A, P)]), 'S9 transfer back works');
  ok((await doc(P, 'links', L(A, P), {}, 'delete')).s === 200 && (await activeLinks(P)).length === 0, 'S9 normal unlink works');
  ok((await records(P)) === rec, 'S9 records kept');
}
// S10. (배포 전 검증) batch 의 INSERT 만 성공하고 DELETE 는 0건 → 이번 요청이 만든 새 연결(transferId 일치)만 정리
{
  const { O, A, B, C, P, rec } = await setup('s10');
  // 같은 아카데미의 다른 선수 Q(B 담당): 정리 과정에서 절대 건드리면 안 되는 연결
  const Q = await user('Qs10'); await link(B, Q);
  const qBefore = await q("SELECT id, data FROM docs WHERE col='links' AND player=?", Q.me);
  let seen = null;
  splitBatch = async (stmts) => {
    const r0 = (await env.DB.batch([stmts[0]]))[0];          // 1) INSERT 만 실제 실행
    seen = (await q("SELECT json_extract(data,'$.transferId') AS t FROM docs WHERE col='links' AND id=?", L(B, P)))[0];
    // 2) 그 사이 기존 A 연결이 바뀜(메모 수정 등) → DELETE 조건(data=읽은 값) 불일치
    await env.DB.prepare("UPDATE docs SET data=json_set(data,'$.note','changed') WHERE col='links' AND id=?").bind(L(A, P)).run();
    const r1 = await stmts[1].run();                          // 3) DELETE 실제 실행 → 0건
    return [r0, r1];
  };
  const r = await tr(O, P, A, B);
  ok(!!seen && /^t/.test(seen.t || ''), 'S10 INSERT really created new link with transferId (' + (seen && seen.t) + ')');
  ok(r.s === 409, 'S10 insert-only/delete-0 → 409 (' + r.s + ')');
  ok(!(await anyLink(L(B, P))), 'S10 new B link (this request) cleaned up');
  ok(await anyLink(L(A, P)), 'S10 original A link kept');
  ok(JSON.stringify(await activeLinks(P)) === JSON.stringify([L(A, P)]), 'S10 exactly one active link (A): ' + (await activeLinks(P)));
  ok(JSON.stringify(await q("SELECT id, data FROM docs WHERE col='links' AND player=?", Q.me)) === JSON.stringify(qBefore), 'S10 other player link untouched');
  ok((await q("SELECT COUNT(*) AS n FROM docs WHERE col='links' AND coach=?", C.me))[0].n === 0, 'S10 no stray links for C');
  ok((await records(P)) === rec, 'S10 records kept');
}
// S11. INSERT 후 같은 자리가 다른 요청의 연결(다른 transferId)로 바뀐 경우 → 정리 단계가 남의 연결을 지우면 안 됨
{
  const { O, A, B, P, rec } = await setup('s11');
  splitBatch = async (stmts) => {
    const r0 = (await env.DB.batch([stmts[0]]))[0];
    await env.DB.prepare("UPDATE docs SET data=json_set(data,'$.transferId','tOTHERREQ') WHERE col='links' AND id=?").bind(L(B, P)).run();
    const r1 = await stmts[1].run();                          // EXISTS(transferId=이번 요청) 불일치 → 0건
    return [r0, r1];
  };
  const r = await tr(O, P, A, B);
  ok(r.s === 409, 'S11 → 409 (' + r.s + ')');
  const bRow = (await q("SELECT json_extract(data,'$.transferId') AS t FROM docs WHERE col='links' AND id=?", L(B, P)))[0];
  ok(!!bRow && bRow.t === 'tOTHERREQ', 'S11 cleanup did NOT delete a link owned by another request');
  ok(await anyLink(L(A, P)), 'S11 original A link kept (delete was 0)');
  ok((await records(P)) === rec, 'S11 records kept');
}
// S12. 실제 로컬 D1 batch 는 한 트랜잭션: 뒤 문장이 실패하면 앞의 INSERT 도 남지 않음
{
  const id = 'atomic_' + RUN;
  let threw = false;
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('links',?,NULL,NULL,NULL,'{}',0)").bind(id),
      env.DB.prepare("INSERT INTO no_such_table VALUES(1)"),
    ]);
  } catch { threw = true; }
  ok(threw && !(await anyLink(id)), 'S12 D1 batch rolls back INSERT when a later statement fails');
}
console.log(`\n경쟁 테스트 결과: 통과 ${pass} / 실패 ${failN}`);
await dispose();
process.exit(failN ? 1 : 0);
