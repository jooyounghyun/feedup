// FeedUp API — Cloudflare Pages Functions
// 바인딩: env.DB (D1), 비밀값: env.ANTHROPIC_API_KEY
// 선택: env.AI_ENABLED('true'일 때만 AI 호출), env.ANTHROPIC_MODEL, env.AI_DAILY_LIMIT

import { makeBilling } from './billing.js';
import { makePay } from './pay.js';
import { adminBiz } from './biz.js';

const FIELD = 'golf';
const TERMS_VERSION = '2026-10-draft';
const SESS = 'fu_sess';
const SESSION_DAYS = 30;
const enc = new TextEncoder();

/* ---------------- helpers ---------------- */
const J = (d, s = 200, h = {}) =>
  new Response(JSON.stringify(d), {
    status: s,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h },
  });
const fail = (m, s = 400) => J({ error: m }, s);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); };
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function hashPw(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const b = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, k, 256);
  return hex(b);
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function getCookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
const sessCookie = (token, maxAge) => `${SESS}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
async function body(req) { try { return await req.json(); } catch { return {}; } }
const str = (v, max) => String(v == null ? '' : v).slice(0, max);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

/* ---------------- docs table ---------------- */
async function getDoc(env, col, id) {
  const r = await env.DB.prepare('SELECT data FROM docs WHERE col=? AND id=?').bind(col, id).first();
  return r ? JSON.parse(r.data) : null;
}
async function putDoc(env, col, id, data, meta = {}) {
  const json = JSON.stringify(data);
  if (json.length > 200000) throw new Error('데이터가 너무 커요');
  await env.DB.prepare(
    'INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES(?,?,?,?,?,?,?) ' +
    'ON CONFLICT(col,id) DO UPDATE SET owner=excluded.owner,player=excluded.player,coach=excluded.coach,data=excluded.data,updated=excluded.updated'
  ).bind(col, id, meta.owner || null, meta.player || null, meta.coach || null, json, Date.now()).run();
}
const delDoc = (env, col, id) => env.DB.prepare('DELETE FROM docs WHERE col=? AND id=?').bind(col, id).run();

const COLS_OK = new Set(['id', 'owner', 'player', 'coach']);
async function rowsIn(env, col, field, values) {
  if (!COLS_OK.has(field)) throw new Error('bad field');
  const out = [];
  const vals = [...new Set(values)].filter(Boolean);
  for (let i = 0; i < vals.length; i += 80) {
    const chunk = vals.slice(i, i + 80);
    const q = `SELECT id,data FROM docs WHERE col=? AND ${field} IN (${chunk.map(() => '?').join(',')})`;
    const r = await env.DB.prepare(q).bind(col, ...chunk).all();
    out.push(...(r.results || []));
  }
  return out;
}
const toMap = (rows, into) => { rows.forEach((r) => { into[r.id] = JSON.parse(r.data); }); return into; };

async function isParentOf(env, parent, player) {
  return !!(await getDoc(env, 'parents', parent + '__' + player));
}
const LESSON_TOPICS = ['스윙', '숏게임', '퍼팅', '코스 매니지먼트', '멘탈'];
// 종목: 계정마다 sports 목록(예: ['golf','pt']). 예전 계정은 가입 종목(field) 하나.
const SPORTS = ['golf', 'pt'];
const fid = (f) => (typeof f === 'string' ? f : (f && f.id)) || 'golf';
const sportsOf = (p) => (p && Array.isArray(p.sports) && p.sports.filter(Boolean).length ? p.sports.filter(Boolean) : [fid(p && p.field)]);
// 연결(links)의 종목. 예전 연결은 코치의 가입 종목으로 봐요.
async function linkSport(env, l) {
  if (l.sport) return l.sport;
  const p = await getDoc(env, 'profiles', l.coachId);
  return fid(p && p.field);
}
// 골프 코치-선수 연결 (id: 코치__선수)
async function isActivePlayer(env, coach, player) {
  const l = await getDoc(env, 'links', coach + '__' + player);
  return !!(l && l.status === 'active' && (await linkSport(env, l)) === 'golf');
}
/* ---------------- PT 건강정보 (통증·컨디션, 인바디, 비포·애프터 사진) ---------------- */
// 대표 확정 정책(2026-12-20): 가입 때 받지 않고 건강정보 기능을 처음 쓸 때 별도 동의를 한 번 받아요(hconsent/<회원ID>).
// 동의 범위 안에서 자유롭게 등록·수정·삭제. 기본 열람은 본인만, 회원이 공유에 동의한 항목만 연결된 담당 PT 트레이너가 열람.
// 공유를 끄거나 연결이 끊기면 그 즉시 서버가 막아요(매 요청마다 확인). 기존 기록은 지우지 않고, 기존 회원 동의는 자동으로 만들지 않아요.
// 만 14세 미만은 법정대리인 확인(관리자 hconfirm) 전까지 대기. 트레이너 열람은 접근기록(hlog)에 하루 단위로 남기고 1년 보관해요.
const HEALTH_KINDS = ['pain', 'inbody', 'body'];
const HEALTH_VERSION = 'h1-2026-12';
const HLOG_KEEP_DAYS = 365;
const HC_MSG = '건강정보(통증·인바디·비포·애프터 사진)는 별도 동의 후에 기록할 수 있어요.';
const HC_WAIT_MSG = '보호자(법정대리인) 동의를 확인하고 있어요. 확인되면 건강정보를 기록할 수 있어요.';
const HS_MSG = '회원이 이 항목을 담당 트레이너에게 공유하지 않았어요.';
const healthOk = (h) => !!(h && h.status === 'active');
const healthShared = (h, kind) => healthOk(h) && !!(h.share && h.share[kind] === true);
const shareOf = (h) => Object.fromEntries(HEALTH_KINDS.map((k) => [k, healthShared(h, k)]));
const cleanShare = (x) => Object.fromEntries(HEALTH_KINDS.map((k) => [k, !!(x && x[k] === true)]));
// 하루 단위 열람 기록: 누가(트레이너) 누구의(회원) 무엇을 몇 번 봤는지. 내용은 남기지 않아요
async function healthLog(env, trainer, member, kinds, via) {
  const now = Date.now(), day = new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
  const id = 'hl_' + day.replace(/-/g, '') + '_' + trainer + '_' + member;
  const k = [...new Set(kinds)].sort();
  await env.DB.prepare(
    "INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES('hlog',?1,NULL,?2,?3,?4,?5) " +
    "ON CONFLICT(col,id) DO UPDATE SET data=json_set(data,'$.n',json_extract(data,'$.n')+1,'$.last',?5,'$.kinds',?6," + "'$.via',?7), updated=?5"
  ).bind(id, member, trainer, JSON.stringify({ trainer, member, day, n: 1, first: now, last: now, kinds: k, via }), now, JSON.stringify(k), via).run();
}
// 회원의 건강정보 사진인지 (비포·애프터 사진이나 건강 기록에 붙은 파일)
async function healthMediaKind(env, member, key) {
  const r = await env.DB.prepare("SELECT json_extract(data,'$.kind') AS k FROM docs WHERE col='ptdocs' AND player=? AND json_extract(data,'$.kind') IN ('pain','inbody','body') AND instr(data, ?) > 0 LIMIT 1").bind(member, JSON.stringify(key)).first();
  return r ? r.k : null;
}
async function healthConsent(env, ME, b, user) {
  const prev = await getDoc(env, 'hconsent', ME);
  const now = Date.now(), act = b && b.action;
  const hist = (h, ev) => [...((h && h.history) || []), { ...ev, at: now }].slice(-100);
  let next;
  if (act === 'agree') {
    if (!b.agree) return fail('건강정보 수집·이용에 동의해 주세요.');
    if (prev && (prev.status === 'active' || prev.status === 'guardian_pending')) return fail('이미 동의했어요.');
    const c = await getDoc(env, 'consents', ME);
    const minor = !!(c && c.age14 === false);
    const share = cleanShare(b.share);
    next = { version: HEALTH_VERSION, status: minor ? 'guardian_pending' : 'active', minor, agreedAt: now, share, items: HEALTH_KINDS, greqAt: minor ? now : undefined };
    next.history = hist(prev, { what: 'agree', version: HEALTH_VERSION, share, minor });
  } else if (act === 'share') {
    if (!prev || !['active', 'guardian_pending'].includes(prev.status)) return fail(HC_MSG, 403);
    const share = cleanShare(b.share);
    next = { ...prev, share, history: hist(prev, { what: 'share', share }) };
  } else if (act === 'withdraw') {
    if (!prev || prev.status === 'withdrawn') return fail('철회할 동의가 없어요.');
    const purge = !!b.purge;
    next = { ...prev, status: 'withdrawn', share: cleanShare({}), withdrawnAt: now, history: hist(prev, { what: 'withdraw', purge }) };
    if (purge) {
      const rows = (await env.DB.prepare("SELECT id, data FROM docs WHERE col='ptdocs' AND player=? AND json_extract(data,'$.kind') IN ('pain','inbody','body')").bind(ME).all()).results || [];
      const pfx = 'pt/' + ME + '/';
      const keys = rows.flatMap((r) => { const d = JSON.parse(r.data); return [d.key, ...(Array.isArray(d.media) ? d.media.map((x) => x && x.key) : [])]; }).filter((k) => typeof k === 'string' && k.startsWith(pfx));
      // 기록에 붙지 않은 비포·애프터 사진 원본(서버가 purpose=body 로 기록한 파일)도 지워요
      let cursor;
      do {
        const l = await env.MEDIA.list({ prefix: pfx, cursor, include: ['customMetadata'] });
        l.objects.forEach((o) => { if (o.customMetadata && o.customMetadata.purpose === 'body') keys.push(o.key); });
        cursor = l.truncated ? l.cursor : undefined;
      } while (cursor);
      await removeMedia(env, [...new Set(keys)]);
      for (const r of rows) await delDoc(env, 'ptdocs', r.id);
      next.purged = { at: now, n: rows.length };
    }
  } else return fail('지원하지 않는 작업이에요.');
  Object.keys(next).forEach((k) => next[k] === undefined && delete next[k]);
  await putDoc(env, 'hconsent', ME, next, { owner: ME });
  return J({ ok: true, hconsent: next });
}
// PT 트레이너-회원 연결 (id: 트레이너__회원__pt, 예전 PT 연결은 접미사 없음)
async function isActivePt(env, coach, player) {
  const l = await getDoc(env, 'links', coach + '__' + player + '__pt');
  if (l && l.status === 'active') return true;
  const o = await getDoc(env, 'links', coach + '__' + player);
  return !!(o && o.status === 'active' && (await linkSport(env, o)) === 'pt');
}

/* ---------------- auth ---------------- */
async function currentUser(req, env) {
  const t = getCookie(req, SESS);
  if (!t) return null;
  const r = await env.DB.prepare(
    'SELECT u.id,u.email,u.created FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>?'
  ).bind(await sha(t), Date.now()).first();
  return r || null;
}
async function newSession(env, userId) {
  const token = rand(32);
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires) VALUES(?,?,?)')
    .bind(await sha(token), userId, Date.now() + SESSION_DAYS * 864e5).run();
  return sessCookie(token, SESSION_DAYS * 86400);
}
const GUARDIAN_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
// 만 14세 미만 중 법정대리인 동의 확인 기록이 없는 회원인지 (확인 대기·거부·기존 가입자 모두).
// 이런 회원은 새 기록 작성 등 개인정보 처리가 따르는 쓰기를 막고, 기존 기록 조회(GET)·탈퇴·보호자 동의 요청만 허용해요.
// 기존 회원의 자료는 자동으로 지우지 않아요 (2026-12-18 대표 지시)
// 2026-12-19 대표 결정: 정책 시행 전에 가입한 기존 회원은 이번 정책으로 이용 권한을 바꾸지 않아요 (확인 대상으로 따로 관리).
// 기존 회원은 법정대리인이 명시적으로 동의를 거부한 경우(관리자가 개별 기록, grefused)에만 새 기록 작성·수정이 제한되고,
// 동의가 확인될 때까지 유지돼요 (보호자 정보를 다시 내도 풀리지 않음). 조회·탈퇴는 계속 가능 (대표 최종 보완 지시 2026-12-19)
async function minorBlocked(env, ME, user) {
  const c = await getDoc(env, 'consents', ME);
  if (!(c && c.age14 === false && c.gstatus !== 'confirmed')) return false;
  if (await isLegacyMinor(env, c, user && user.created)) return !!c.grefused || c.gstatus === 'rejected';
  return true;
}
// 보호자 동의가 확인되지 않은 만 14세 미만(기존 회원 포함)은 가입 당시 동의 범위에 없던 새 처리를 할 수 없어요:
// 유료 이용 신청·결제(구매자 정보 수집, 미성년자 계약), 무료 체험 시작(체험 기록 수집), 앱 알림 새 구독(기기별 웹 푸시 주소, 대표 결정 2026-12-19).
// 기존 기능 이용은 그대로, 이미 켠 알림과 알림 끄기도 그대로
const MINOR_NEW_PROCESSING = ['/trial/start', '/pay/prepare', '/push/sub']; // 유료 이용 신청(/billing/request)은 신청 취소를 빼고 아래 경로에서 확인
async function minorNeedsConsent(env, ME) {
  const c = await getDoc(env, 'consents', ME);
  return !!(c && c.age14 === false && c.gstatus !== 'confirmed');
}
// 동의 이력: 동의서를 덮어쓸 때 이전 동의의 요지(버전·일시·나이 구분·보호자 확인 상태)를 남겨요. 보호자 연락처는 남기지 않아요
function consentSnap(c) {
  return { version: c.version || null, at: c.at || null, age14: c.age14, gstatus: c.gstatus || (c.age14 === false ? 'legacy' : null),
    gconfirmAt: (c.gconfirm && c.gconfirm.at) || null, gconfirmVersion: (c.gconfirm && c.gconfirm.version) || null, replacedAt: Date.now() };
}
const withHistory = (prev, next) => (prev ? { ...next, history: [...(prev.history || []), consentSnap(prev)].slice(-20) } : next);
function checkAgree(a) {
  a = a || {};
  if (!a.terms || !a.privacy || !a.overseas) return { err: '필수 약관에 모두 동의해 주세요.' };
  if (a.age === 'u14') {
    // 만 14세 미만: 보호자 이름·이메일만 받아요(개인정보보호법 제22조의2 제2항). 회사가 보호자에게 이메일로 동의 안내를 보내고
    // 회신을 확인하기 전까지는 기록 작성 등 이용이 막혀요(gstatus: pending → confirmed / rejected). docs/policy-review.md 3장
    const name = str(a.gname, 30).trim(), email = str(a.gemail, 120).trim().toLowerCase();
    if (!name || !GUARDIAN_EMAIL.test(email) || !a.gok) return { err: '만 14세 미만은 보호자 이름과 이메일, 보호자 동의 안내에 대한 동의가 필요해요.' };
    return { ok: { version: TERMS_VERSION, terms: true, privacy: true, overseas: true, age14: false, guardian: { name, email }, gstatus: 'pending', greqAt: Date.now(), at: Date.now(), collectedAt: Date.now() } };
  }
  if (a.age !== '14+') return { err: '나이 확인에 체크해 주세요.' };
  return { ok: { version: TERMS_VERSION, terms: true, privacy: true, overseas: true, age14: true, guardian: null, at: Date.now() } };
}
const SPACES = ['academy', 'solo'];
const PT_FIELD = { id: 'pt', label: 'PT' };
const fieldOf = (p) => fid(p && p.field);
const SPACE_NAME = { academy: '아카데미', solo: '개인 · 개인 레슨' };
async function sameSpace(env, a, b) {
  const pa = (await getDoc(env, 'profiles', a)) || {}, pb = (await getDoc(env, 'profiles', b)) || {};
  return !pa.space || !pb.space || pa.space === pb.space ? null : pb.space;
}
async function signup(req, env) {
  const b = await body(req);
  const email = str(b.email, 120).trim().toLowerCase();
  const pw = String(b.password || '');
  const name = str(b.name, 30).trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('이메일 형식을 확인해 주세요.');
  if (pw.length < 8) return fail('비밀번호는 8자 이상이어야 해요.');
  if (!name) return fail('이름을 입력해 주세요.');
  const ag = checkAgree(b.agree);
  if (ag.err) return fail(ag.err);
  const B = billing(), sk = await B.rlKey('si', B.ipOf(req));
  if (await B.rlLocked(env, sk)) return fail('가입 시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요.', 429);
  await B.rlHit(env, sk, 10, 60 * 60e3);
  const ex = await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first();
  if (ex) return fail('이미 가입된 이메일이에요. 로그인해 주세요.', 409);
  const id = rand(8), salt = rand(16);
  await env.DB.prepare('INSERT INTO users(id,email,pass_hash,salt,created) VALUES(?,?,?,?,?)')
    .bind(id, email, await hashPw(pw, salt), salt, Date.now()).run();
  const ME = 'u_' + id;
  const space = SPACES.includes(b.space) ? b.space : null;
  const field = b.app === 'pt' ? PT_FIELD : FIELD;
  await putDoc(env, 'profiles', ME, { name, share: false, field, sports: [b.app === 'pt' ? 'pt' : 'golf'], codes: {}, coaches: {}, coach: false, space: b.app === 'pt' ? null : space, createdAt: Date.now() }, { owner: ME });
  await putDoc(env, 'consents', ME, ag.ok, { owner: ME });
  return J({ user: { id, email }, me: ME }, 200, { 'set-cookie': await newSession(env, id) });
}
// 로그인 시도 제한: 같은 이메일 5회 실패 → 15분 잠금, 같은 IP 30회 실패 → 15분 잠금
const LOGIN_MAX_EMAIL = 5, LOGIN_MAX_IP = 30, LOGIN_WIN = 15 * 60e3;
async function login(req, env) {
  const b = await body(req);
  const email = str(b.email, 120).trim().toLowerCase();
  const B = billing();
  const ek = await B.rlKey('le', email), ik = await B.rlKey('li', B.ipOf(req));
  const wait = Math.max(await B.rlLocked(env, ek), await B.rlLocked(env, ik));
  if (wait) return fail('로그인 시도가 너무 많아요. ' + wait + '분 뒤 다시 시도해 주세요.', 429);
  const u = await env.DB.prepare('SELECT id,email,pass_hash,salt FROM users WHERE email=?').bind(email).first();
  if (!u || !same(await hashPw(String(b.password || ''), u.salt), u.pass_hash)) {
    await B.rlHit(env, ek, LOGIN_MAX_EMAIL, LOGIN_WIN);
    await B.rlHit(env, ik, LOGIN_MAX_IP, LOGIN_WIN);
    return fail('이메일 또는 비밀번호가 맞지 않아요.', 401);
  }
  await delDoc(env, 'ratelimit', ek);
  return J({ user: { id: u.id, email: u.email }, me: 'u_' + u.id }, 200, { 'set-cookie': await newSession(env, u.id) });
}
async function logout(req, env) {
  const t = getCookie(req, SESS);
  if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(t)).run();
  return J({ ok: true }, 200, { 'set-cookie': sessCookie('', 0) });
}

/* ---------------- state (what this user may see) ---------------- */
async function state(env, ME) {
  const out = { profiles: {}, links: {}, codes: {}, drills: {}, logs: {}, rounds: {}, feedback: {}, reports: {}, lessons: {}, parents: {}, pcodes: {}, consents: {}, homework: {} };
  toMap(await rowsIn(env, 'consents', 'owner', [ME]), out.consents);
  const mine = [...(await rowsIn(env, 'links', 'coach', [ME])), ...(await rowsIn(env, 'links', 'player', [ME]))];
  toMap(mine, out.links);
  const L = Object.values(out.links);
  const players = L.filter((l) => l.coachId === ME && l.status === 'active').map((l) => l.playerId);
  const coaches = L.filter((l) => l.playerId === ME && l.status === 'active').map((l) => l.coachId);
  // 내 선수들의 다른 코치 (항목 이름과 배정 항목 표시용)
  const other = (await rowsIn(env, 'links', 'player', players)).filter((r) => JSON.parse(r.data).status === 'active');
  toMap(other, out.links);
  // 학부모 연결: 내가 학부모인 연결 + 내가 선수인 연결
  toMap([...(await rowsIn(env, 'parents', 'owner', [ME])), ...(await rowsIn(env, 'parents', 'player', [ME]))], out.parents);
  const children = Object.values(out.parents).filter((x) => x.parentId === ME).map((x) => x.playerId);
  const childLinks = (await rowsIn(env, 'links', 'player', children)).filter((r) => JSON.parse(r.data).status === 'active');
  toMap(childLinks, out.links);
  toMap(await rowsIn(env, 'pcodes', 'owner', [ME]), out.pcodes);
  const people = new Set([ME]);
  Object.values(out.links).forEach((l) => { people.add(l.coachId); people.add(l.playerId); });
  Object.values(out.parents).forEach((l) => { people.add(l.parentId); people.add(l.playerId); });
  toMap(await rowsIn(env, 'profiles', 'id', [...people]), out.profiles);
  toMap(await rowsIn(env, 'codes', 'coach', [ME]), out.codes);
  const drillCoaches = new Set([ME, ...coaches]);
  Object.values(out.links).forEach((l) => { if (l.status === 'active' && (players.includes(l.playerId) || children.includes(l.playerId))) drillCoaches.add(l.coachId); });
  toMap(await rowsIn(env, 'drills', 'id', [ME, ...players, ...children, ...[ME, ...players, ...children].map((x) => 's_' + x), ...[...drillCoaches].map((c) => 'c_' + c)]), out.drills);
  const scope = [ME, ...players, ...children];
  toMap(await rowsIn(env, 'logs', 'player', scope), out.logs);
  toMap(await rowsIn(env, 'rounds', 'player', scope), out.rounds);
  toMap(await rowsIn(env, 'feedback', 'player', [ME]), out.feedback);
  toMap(await rowsIn(env, 'feedback', 'coach', [ME]), out.feedback);
  const shared = players.filter((p) => out.profiles[p] && out.profiles[p].share);
  toMap(await rowsIn(env, 'feedback', 'player', shared), out.feedback);
  toMap(await rowsIn(env, 'feedback', 'player', children), out.feedback);
  toMap(await rowsIn(env, 'lessons', 'coach', [ME]), out.lessons);
  toMap(await rowsIn(env, 'homework', 'coach', [ME]), out.homework);
  toMap(await rowsIn(env, 'homework', 'player', [ME, ...children]), out.homework);
  toMap(await rowsIn(env, 'lessons', 'player', [ME, ...children, ...shared]), out.lessons);
  toMap(await rowsIn(env, 'reports', 'owner', [ME]), out.reports);
  // 내 스윙 영상: 본인만 봐요
  out.swings = {};
  toMap(await rowsIn(env, 'swings', 'player', [ME]), out.swings);
  // 골프 레슨 일정
  out.gclass = {};
  toMap(await rowsIn(env, 'gclass', 'coach', [ME]), out.gclass);
  toMap(await rowsIn(env, 'gclass', 'player', [ME, ...children]), out.gclass);
  // PT: 나와 내 PT 회원들의 기록 + 내가 만든 운동
  // 골프로만 연결된 코치에게는 같은 회원의 PT 기록(통증·인바디·체형 사진 등)을 보내지 않아요
  out.ptdocs = {};
  const ptMembers = [];
  for (const p of new Set(players)) if (await isActivePt(env, ME, p)) ptMembers.push(p);
  toMap(await rowsIn(env, 'ptdocs', 'player', [ME]), out.ptdocs);
  // 회원 건강정보는 회원이 공유한 항목만, 연결된 담당 PT 트레이너에게만 보내요. 보낸 날은 접근기록(hlog)에 남겨요
  const hc = {}; toMap(await rowsIn(env, 'hconsent', 'owner', ptMembers), hc);
  out.hshare = {};
  const seen = {};
  for (const r of await rowsIn(env, 'ptdocs', 'player', ptMembers)) {
    const d = JSON.parse(r.data);
    if (HEALTH_KINDS.includes(d.kind)) { if (!healthShared(hc[d.memberId], d.kind)) continue; (seen[d.memberId] = seen[d.memberId] || []).push(d.kind); }
    out.ptdocs[r.id] = d;
  }
  for (const m of ptMembers) out.hshare[m] = shareOf(hc[m]);
  for (const m of Object.keys(seen)) await healthLog(env, ME, m, seen[m], 'records');
  // 내 건강정보 동의·공유 상태와 내 기록을 본 트레이너 접근기록(최근 90일)
  const mh = await getDoc(env, 'hconsent', ME);
  out.hconsent = mh ? { version: mh.version, status: mh.status, minor: !!mh.minor, agreedAt: mh.agreedAt || null, share: cleanShare(mh.share), withdrawnAt: mh.withdrawnAt || null, gconfirm: mh.gconfirm ? { at: mh.gconfirm.at } : null, history: (mh.history || []).slice(-20) } : null;
  const since = Date.now() - 90 * 864e5;
  out.hlog = ((await env.DB.prepare("SELECT data FROM docs WHERE col='hlog' AND player=? AND updated>=? ORDER BY updated DESC LIMIT 60").bind(ME, since).all()).results || []).map((r) => { const d = JSON.parse(r.data); return { trainer: d.trainer, day: d.day, n: d.n, kinds: d.kinds, last: d.last }; });
  toMap(await rowsIn(env, 'ptdocs', 'owner', [ME]), out.ptdocs);
  // 코치 요금제·아카데미 소속 (코치나 아카데미 회원만)
  out.billing = await billing().billingState(env, ME, out.profiles[ME]);
  return out;
}

/* ---------------- writes with permission checks ---------------- */
function cleanDrills(list, keepEmpty) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).map((d) => ({
    id: str(d.id, 40).replace(/[^A-Za-z0-9_-]/g, '') || 'd' + rand(4),
    name: str(d.name, 40), target: str(d.target, 20), desc: str(d.desc, 80),
  })).filter((d) => keepEmpty || d.name);
}
async function write(env, ME, b) {
  const { op, col } = b;
  const id = str(b.id, 200);
  const data = b.data && typeof b.data === 'object' ? b.data : {};
  const del = op === 'delete';
  if (!del && op !== 'set') return fail('지원하지 않는 작업이에요.');
  const deny = () => fail('권한이 없어요.', 403);

  switch (col) {
    case 'profiles': {
      if (id !== ME || del) return deny();
      const cur = (await getDoc(env, 'profiles', ME)) || {};
      const name = str(data.name, 30).trim() || cur.name || '이름 없음';
      await putDoc(env, 'profiles', ME, {
        name, share: !!data.share, field: cur.field || FIELD,
        coach: !!cur.coach, code: cur.code || null, parent: !!cur.parent, pcode: cur.pcode || null, createdAt: cur.createdAt || Date.now(),
        sports: sportsOf(cur), codes: cur.codes || {}, coaches: cur.coaches || {},
        // 사용 방식(아카데미/개인)은 처음 한 번만 정해요. 바꾸는 건 관리자만 할 수 있어요.
        space: cur.space || (SPACES.includes(data.space) ? data.space : null),
      }, { owner: ME });
      return J({ ok: true });
    }
    case 'drills': {
      if (id !== ME && id !== 'c_' + ME && id !== 's_' + ME) return deny();
      if (id === 'c_' + ME && !(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
      if (del) { await delDoc(env, col, id); return J({ ok: true }); }
      await putDoc(env, col, id, { list: cleanDrills(data.list, id === 's_' + ME), updatedAt: Date.now() }, { owner: ME });
      return J({ ok: true });
    }
    case 'logs': {
      let rest = id.slice(ME.length + 2), lspace = 'academy';
      if (rest.startsWith('s__')) { lspace = 'solo'; rest = rest.slice(3); }
      const date = rest;
      if (!id.startsWith(ME + '__') || !isDate(date)) return deny();
      if (del) { await delDoc(env, col, id); return J({ ok: true }); }
      const checks = {};
      Object.entries(data.checks || {}).slice(0, 200).forEach(([k, v]) => { if (v) checks[str(k, 120)] = true; });
      await putDoc(env, col, id, {
        playerId: ME, date, space: lspace, checks, memo: str(data.memo, 3000),
        minutes: Math.max(0, Math.min(600, Math.round(+data.minutes || 0))),
        submitted: !!data.submitted, submittedAt: data.submittedAt || null, updatedAt: Date.now(),
      }, { player: ME });
      return J({ ok: true });
    }
    case 'rounds': {
      if (!/^r[a-z0-9]{4,40}$/.test(id)) return deny();
      const cur = await getDoc(env, col, id);
      if (cur && cur.playerId !== ME) return deny();
      if (del) { if (cur) await delDoc(env, col, id); return J({ ok: true }); }
      const holes = (Array.isArray(data.holes) ? data.holes : []).slice(0, 18).map((h) => ({
        par: [3, 4, 5].includes(+h.par) ? +h.par : 4,
        score: Math.max(0, Math.min(15, +h.score || 0)),
        putt: Math.max(0, Math.min(9, h.putt == null ? 2 : +h.putt)),
        fw: ['hit', 'L', 'R'].includes(h.fw) ? h.fw : null,
        note: str(h.note, 200),
        shots: (Array.isArray(h.shots) ? h.shots : []).slice(0, 30).map((m) => str(m, 40)).filter(Boolean),
      }));
      await putDoc(env, col, id, {
        playerId: ME, date: isDate(data.date) ? data.date : new Date().toISOString().slice(0, 10),
        course: str(data.course, 80), holes, misses: (data.misses || []).slice(0, 40).map((m) => str(m, 40)),
        mentalScore: Math.max(0, Math.min(5, Math.round(+data.mentalScore || 0))),
        space: (data.space === 'solo' ? 'solo' : 'academy'),
        kind: data.kind === 'match' ? 'match' : 'practice',
        match: data.kind === 'match' ? {
          name: str(data.match && data.match.name, 80),
          round: ['1R', '2R', '3R', '4R'].includes(data.match && data.match.round) ? data.match.round : '1R',
          rank: str(data.match && data.match.rank, 6).replace(/[^0-9]/g, ''),
          field: str(data.match && data.match.field, 6).replace(/[^0-9]/g, ''),
          tension: Math.max(0, Math.min(5, +(data.match && data.match.tension) || 0)),
        } : null,
        memo: str(data.memo, 3000), createdAt: (cur && cur.createdAt) || data.createdAt || Date.now(), updatedAt: Date.now(),
      }, { player: ME });
      return J({ ok: true });
    }
    case 'feedback': {
      if (!id.startsWith(ME + '__')) return deny();
      const cur = await getDoc(env, col, id);
      const curKeys = ((cur && cur.media) || []).map((m) => m.key);
      if (del) { await removeMedia(env, curKeys); await delDoc(env, col, id); return J({ ok: true }); }
      const playerId = str(data.playerId, 60), kind = ['round', 'lesson'].includes(data.kind) ? data.kind : 'log', ref = str(data.ref, 120);
      if (id !== ME + '__' + kind + '__' + ref) return deny();
      if (!(await isActivePlayer(env, ME, playerId))) return fail('연결된 선수에게만 피드백할 수 있어요.', 403);
      if (!(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
      // 피드백 사진·영상: fb/<선수>/<코치>/ 아래 파일만 받아요
      const pfx = 'fb/' + playerId + '/' + ME + '/';
      const media = (Array.isArray(data.media) ? data.media : []).filter((m) => m && typeof m.key === 'string' && m.key.startsWith(pfx) && !m.key.includes('..') && ['image', 'video'].includes(m.type)).slice(0, 6).map((m) => ({ key: m.key, type: m.type }));
      const keep = new Set(media.map((m) => m.key));
      await removeMedia(env, curKeys.filter((k) => !keep.has(k)));
      await putDoc(env, col, id, {
        coachId: ME, playerId, kind, ref, date: isDate(data.date) ? data.date : '',
        text: str(data.text, 3000), media, at: Date.now(),
      }, { coach: ME, player: playerId });
      return J({ ok: true });
    }
    case 'reports': {
      if (!id.startsWith(ME + '__')) return deny();
      if (del) { await delDoc(env, col, id); return J({ ok: true }); }
      const playerId = str(data.playerId, 60);
      if (playerId !== ME && !(await isActivePlayer(env, ME, playerId)) && !(await isParentOf(env, ME, playerId))) return deny();
      await putDoc(env, col, id, { viewerId: ME, playerId, key: str(data.key, 20), text: str(data.text, 8000), createdAt: Date.now() }, { owner: ME, player: playerId });
      return J({ ok: true });
    }
    case 'lessons': {
      // 선수가 쓴 레슨(author: player)과 개인 레슨에서 코치가 쓴 레슨(author: coach)을 모두 받아요. 쓴 사람만 고치고 지울 수 있어요.
      if (!/^l[a-z0-9]{4,40}$/.test(id)) return deny();
      const cur = await getDoc(env, col, id);
      const byCoach = cur ? cur.author === 'coach' : data.author === 'coach';
      if (cur) {
        if (byCoach ? cur.coachId !== ME : cur.playerId !== ME) return deny();
      }
      if (del) {
        if (!cur) return J({ ok: true });
        await removeMedia(env, (cur.media || []).map((m) => m.key));
        await delDoc(env, col, id); return J({ ok: true });
      }
      let playerId, coachId, coachName = '';
      if (byCoach) {
        if (data.space !== 'solo') return fail('코치 레슨 기록은 개인 레슨에서만 쓸 수 있어요.', 403);
        playerId = cur ? cur.playerId : str(data.playerId, 60);
        if (!(await isActivePlayer(env, ME, playerId))) return fail('연결된 선수에게만 레슨을 기록할 수 있어요.', 403);
        if (!(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
        coachId = ME;
      } else {
        playerId = ME;
        coachId = str(data.coachId, 60);
        if (coachId && !(await isActivePlayer(env, coachId, ME))) return fail('연결된 코치만 고를 수 있어요.', 403);
        coachName = coachId ? '' : str(data.coachName, 30);
      }
      const prefix = 'lessons/' + playerId + '/' + id + '/';
      const media = (Array.isArray(data.media) ? data.media : [])
        .filter((m) => m && typeof m.key === 'string' && m.key.startsWith(prefix) && !m.key.includes('..') && ['image', 'video'].includes(m.type))
        .slice(0, 6).map((m) => ({ key: m.key, type: m.type }));
      const keep = new Set(media.map((m) => m.key));
      await removeMedia(env, ((cur && cur.media) || []).map((m) => m.key).filter((k) => !keep.has(k)));
      await putDoc(env, col, id, {
        playerId, coachId: coachId || null, coachName, author: byCoach ? 'coach' : 'player',
        date: isDate(data.date) ? data.date : new Date().toISOString().slice(0, 10),
        topics: (Array.isArray(data.topics) ? data.topics : []).filter((t) => LESSON_TOPICS.includes(t)),
        content: str(data.content, 4000), homework: str(data.homework, 1000), media, space: (data.space === 'solo' ? 'solo' : 'academy'),
        createdAt: (cur && cur.createdAt) || Date.now(), updatedAt: Date.now(),
      }, { coach: coachId || null, player: playerId });
      return J({ ok: true });
    }
    case 'swings': {
      // 선수가 '오늘'에서 혼자 올리는 스윙 영상. 본인만 쓰고 봐요.
      if (!/^w[a-z0-9]{4,40}$/.test(id)) return deny();
      const cur = await getDoc(env, col, id);
      if (cur && cur.playerId !== ME) return deny();
      if (del) {
        if (!cur) return J({ ok: true });
        await removeMedia(env, (cur.media || []).map((m) => m.key));
        await delDoc(env, col, id); return J({ ok: true });
      }
      const prefix = 'sw/' + ME + '/' + id + '/';
      const media = (Array.isArray(data.media) ? data.media : [])
        .filter((m) => m && typeof m.key === 'string' && m.key.startsWith(prefix) && !m.key.includes('..') && m.type === 'video')
        .slice(0, 6).map((m) => ({ key: m.key, type: 'video' }));
      const keep = new Set(media.map((m) => m.key));
      await removeMedia(env, ((cur && cur.media) || []).map((m) => m.key).filter((k) => !keep.has(k)));
      await putDoc(env, col, id, {
        playerId: ME, date: isDate(data.date) ? data.date : new Date().toISOString().slice(0, 10),
        space: data.space === 'solo' ? 'solo' : 'academy', memo: str(data.memo, 300), media,
        createdAt: (cur && cur.createdAt) || Date.now(), updatedAt: Date.now(),
      }, { player: ME });
      return J({ ok: true });
    }
    case 'homework': {
      if (!/^h[a-z0-9]{4,40}$/.test(id)) return deny();
      const cur = await getDoc(env, col, id);
      if (cur && cur.coachId !== ME) return deny();
      if (del) { if (cur) await delDoc(env, col, id); return J({ ok: true }); }
      const playerId = str(data.playerId, 60);
      if (!(await isActivePlayer(env, ME, playerId))) return fail('연결된 선수에게만 숙제를 보낼 수 있어요.', 403);
      if (!(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
      const homework = str(data.homework, 1000).trim();
      if (!homework) return fail('숙제를 한 줄 이상 적어 주세요.');
      await putDoc(env, col, id, {
        coachId: ME, playerId, date: isDate(data.date) ? data.date : new Date().toISOString().slice(0, 10),
        homework, memo: str(data.memo, 1000), space: (data.space === 'solo' ? 'solo' : 'academy'),
        createdAt: (cur && cur.createdAt) || Date.now(), updatedAt: Date.now(),
      }, { coach: ME, player: playerId });
      return J({ ok: true });
    }
    case 'parents': {
      const cur = await getDoc(env, col, id);
      if (!del) return deny();
      if (!cur) return J({ ok: true });
      if (cur.parentId !== ME && cur.playerId !== ME) return deny();
      await delDoc(env, col, id); return J({ ok: true });
    }
    case 'gclass': {
      // 골프 레슨 일정: 코치가 연결된 선수의 레슨 날짜·시간을 잡아요 (하루 전 오후 2시 알림)
      if (!/^gc[a-z0-9]{6,40}$/.test(id)) return deny();
      const cur = await getDoc(env, col, id);
      if (cur && cur.coachId !== ME) return deny();
      if (del) { if (cur) await delDoc(env, col, id); return J({ ok: true }); }
      const playerId = cur ? cur.playerId : str(data.playerId, 60);
      if (!(await isActivePlayer(env, ME, playerId))) return fail('연결된 선수에게만 레슨을 잡을 수 있어요.', 403);
      if (!(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
      if (!isDate(data.date) || !/^\d{2}:\d{2}$/.test(String(data.time || ''))) return fail('날짜와 시간을 확인해 주세요.');
      await putDoc(env, col, id, { coachId: ME, playerId, date: data.date, time: data.time, memo: str(data.memo, 60), status: data.status === 'done' ? 'done' : 'booked', space: data.space === 'solo' ? 'solo' : 'academy', createdAt: (cur && cur.createdAt) || Date.now(), updatedAt: Date.now() }, { coach: ME, player: playerId });
      return J({ ok: true });
    }
    case 'ptdocs': {
      // PT 기록. 회원이 쓰는 것(log 운동, meal 식단, pain 통증), 트레이너가 쓰는 것(session 수업, class 일정, fb 피드백, pkg 회원권),
      // 둘 다 쓰는 것(inbody), 트레이너 자신의 운동(cex). 쓴 사람만 고치고 지울 수 있어요.
      const mm = id.match(/^(log|meal|pain|session|class|fb|pkg|inbody|body|cex)_[a-z0-9_]{4,90}$/);
      if (!mm) return deny();
      const kind = mm[1];
      const cur = await getDoc(env, col, id);
      if (kind === 'cex') {
        if (cur && cur.author !== ME) return deny();
        if (del) { if (cur) await delDoc(env, col, id); return J({ ok: true }); }
        if (!(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402); // 골프 코치 항목(drills c_)과 같은 규칙
        await putDoc(env, col, id, { kind, author: ME, name: str(data.name, 40), part: str(data.part, 10), eq: str(data.eq, 20), updatedAt: Date.now() }, { owner: ME });
        return J({ ok: true });
      }
      const memberId = cur ? cur.memberId : str(data.memberId, 60);
      let role = null;
      if (memberId === ME) role = 'member';
      else if (memberId && (await isActivePt(env, ME, memberId))) role = 'trainer';
      if (!role) return deny();
      const health = HEALTH_KINDS.includes(kind);
      if (health) {
        // 건강정보: 회원은 동의(만 14세 미만은 보호자 확인)가 있어야 쓰고 고쳐요. 자기 건강 기록은 누가 썼든 언제든 지울 수 있어요(동의 철회 후 포함)
        // 트레이너는 회원이 그 항목을 공유한 동안만 쓰고·고치고·확인 표시하고·자기가 쓴 기록을 지울 수 있어요
        const hc = await getDoc(env, 'hconsent', memberId);
        if (role === 'member') {
          if (!del && !healthOk(hc)) return fail(hc && hc.status === 'guardian_pending' ? HC_WAIT_MSG : HC_MSG, 403);
        } else if (!healthShared(hc, kind)) return fail(HS_MSG, 403);
      }
      if (['log', 'meal', 'pain'].includes(kind) && role !== 'member') {
        // 트레이너는 회원 통증을 '확인함'으로만 바꿀 수 있어요
        if (kind === 'pain' && cur && !del) { await putDoc(env, col, id, { ...cur, seen: true }, { player: memberId }); return J({ ok: true }); }
        return deny();
      }
      if (['session', 'class', 'fb', 'pkg'].includes(kind) && role !== 'trainer') return deny();
      if (cur && cur.author !== ME && !(health && del && role === 'member')) return deny();
      // 트레이너가 쓰는 기록(수업·일정·피드백·회원권·인바디): 골프 코치 기록과 같은 이용권 규칙 (유료 운영 중에만 적용)
      if (role === 'trainer' && !del && !(await billing().coachWriteOk(env, ME))) return fail(billing().PAY_MSG, 402);
      const pfx = 'pt/' + memberId + '/';
      const keysOf = (d) => [...((d && Array.isArray(d.media)) ? d.media.map((x) => x && x.key) : []), d && d.key].filter((k) => typeof k === 'string' && k.startsWith(pfx));
      if (del) { if (cur) { await removeMedia(env, keysOf(cur)); await delDoc(env, col, id); } return J({ ok: true }); }
      const clean = { ...data };
      delete clean.memberId; delete clean.author; delete clean.kind;
      if ('media' in clean) clean.media = (Array.isArray(clean.media) ? clean.media : []).filter((x) => x && typeof x.key === 'string' && x.key.startsWith(pfx) && !x.key.includes('..') && ['image', 'video'].includes(x.type)).slice(0, 12).map((x) => ({ key: x.key, type: x.type, ex: str(x.ex || '', 60) }));
      if (kind === 'body') { if (typeof clean.key !== 'string' || !clean.key.startsWith(pfx) || clean.key.includes('..')) return fail('사진을 먼저 올려 주세요.');
        // 새 사진은 비포·애프터 칸에서 (동의 확인 후) 올린 사진만: 서버가 업로드 때 기록한 용도로 확인. 기존 기록의 같은 사진은 그대로 둬요
        if (!(cur && cur.key === clean.key)) { const o = env.MEDIA ? await env.MEDIA.head(clean.key) : null; const cm = (o && o.customMetadata) || {}; if (cm.purpose !== 'body' || cm.member !== memberId) return fail('비포·애프터 사진 칸에서 올린 사진만 저장할 수 있어요.'); } clean.angle = ['정면', '측면', '후면'].includes(clean.angle) ? clean.angle : '정면'; }
      if (cur) { const keep = new Set(keysOf(clean)); await removeMedia(env, keysOf(cur).filter((k) => !keep.has(k))); }
      await putDoc(env, col, id, { ...clean, kind, memberId, author: ME, createdAt: (cur && cur.createdAt) || Date.now(), updatedAt: Date.now() }, { player: memberId, coach: role === 'trainer' ? ME : null });
      return J({ ok: true });
    }
    case 'links': {
      const raw = await env.DB.prepare('SELECT data FROM docs WHERE col=? AND id=?').bind(col, id).first();
      const cur = raw ? JSON.parse(raw.data) : null;
      if (!cur) return fail('연결 정보를 찾지 못했어요.', 404);
      if (del) {
        if (cur.coachId !== ME && cur.playerId !== ME) return deny();
        // 읽은 그대로일 때만 지워요. 그 사이 담당 변경·승인 등으로 바뀌었으면 지우지 않고 알려 줘요
        const r = await env.DB.prepare('DELETE FROM docs WHERE col=? AND id=? AND data=?').bind(col, id, raw.data).run();
        if (!((r.meta && r.meta.changes) || 0)) return fail('그 사이 연결 정보가 바뀌었어요(담당 프로 변경 등). 새로고침 후 다시 확인해 주세요.', 409);
        return J({ ok: true });
      }
      if (cur.coachId !== ME || data.status !== 'active') return deny();
      if (cur.status !== 'active') {
        // 골프 선수·PT 회원 승인: 정원·중복 확인과 저장을 한 번에 (동시 승인 보호). PT 도 골프와 같은 인원 제한 (대표 결정 2026-12-19)
        const why = await billing().approveLink(env, ME, id, cur, await linkSport(env, cur));
        return why ? fail(why, 402) : J({ ok: true });
      }
      await putDoc(env, col, id, { ...cur, status: 'active', approvedAt: Date.now() }, { coach: cur.coachId, player: cur.playerId });
      return J({ ok: true });
    }
    default:
      return deny();
  }
}

async function makeCode(env, ME, b) {
  const p0 = (await getDoc(env, 'profiles', ME)) || {};
  const sport = b && b.sport === 'pt' ? 'pt' : 'golf';
  if (!sportsOf(p0).includes(sport)) return fail('이 계정은 ' + (sport === 'pt' ? 'PT' : '골프') + ' 종목을 쓰지 않아요. 종목 추가는 관리자에게 문의해 주세요.', 403);
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  for (let t = 0; t < 10; t++) {
    const u = new Uint8Array(6); crypto.getRandomValues(u);
    code = [...u].map((x) => A[x % A.length]).join('');
    if (!(await getDoc(env, 'codes', code)) && !(await getDoc(env, 'pcodes', code))) break;
  }
  const primary = fid(p0.field);
  // 같은 종목의 예전 코드만 지워요 (종목마다 코드 하나)
  for (const r of await rowsIn(env, 'codes', 'coach', [ME])) {
    const d = JSON.parse(r.data);
    if ((d.sport || primary) === sport) await delDoc(env, 'codes', r.id);
  }
  await putDoc(env, 'codes', code, { coachId: ME, sport, createdAt: Date.now() }, { coach: ME });
  const p = (await getDoc(env, 'profiles', ME)) || {};
  const next = { ...p, codes: { ...(p.codes || {}), [sport]: code }, coaches: { ...(p.coaches || {}), [sport]: true } };
  if (sport === primary) { next.code = code; next.coach = true; }
  await putDoc(env, 'profiles', ME, next, { owner: ME });
  return J({ code });
}
async function joinCode(env, ME, b) {
  const code = str(b.code, 10).toUpperCase().replace(/\s/g, '');
  const c = code && (await getDoc(env, 'codes', code));
  if (!c) {
    if (code && (await getDoc(env, 'pcodes', code))) return fail('학부모 연결 코드예요. 코치에게 받은 코드를 입력해 주세요.', 404);
    return fail('코드를 찾지 못했어요. 다시 확인해 주세요.', 404);
  }
  if (c.coachId === ME) return fail('내 코드예요. 자기 자신과는 연결할 수 없어요.');
  const coachP = (await getDoc(env, 'profiles', c.coachId)) || {};
  const sport = c.sport || fid(coachP.field);
  const meP = (await getDoc(env, 'profiles', ME)) || {};
  if (!sportsOf(meP).includes(sport)) return fail(sport === 'pt' ? '이 코드는 PT 트레이너 코드예요. PT를 쓰는 계정에서 입력해 주세요. (종목 추가는 관리자에게 문의)' : '이 코드는 골프 코치 코드예요. 골프를 쓰는 계정에서 입력해 주세요. (종목 추가는 관리자에게 문의)', 409);
  if (sport === 'golf') {
    const diff = await sameSpace(env, ME, c.coachId);
    if (diff) return fail('이 코치는 ' + SPACE_NAME[diff] + ' 회원이에요. 사용 방식이 같아야 연결할 수 있어요. 변경이 필요하면 문의해 주세요.', 409);
  }
  const id = c.coachId + '__' + ME + (sport === 'pt' ? '__pt' : '');
  let ex = await getDoc(env, 'links', id);
  if (!ex && sport === 'pt') { const o = await getDoc(env, 'links', c.coachId + '__' + ME); if (o && (await linkSport(env, o)) === 'pt') ex = o; }
  const who = sport === 'pt' ? '트레이너' : '코치';
  if (ex) return fail(ex.status === 'active' ? '이미 연결된 ' + who + '예요.' : '이미 요청했어요. ' + who + ' 승인을 기다리는 중이에요.', 409);
  {
    const B = billing();
    if (sport === 'golf') { const dup = await B.academyDup(env, c.coachId, ME); if (dup) return fail(dup, 409); }
    if ((await B.billingOn(env)) && !(await B.entitlement(env, c.coachId)).sub.ok) return fail('지금은 이 ' + who + '와 연결할 수 없어요. ' + who + '에게 문의해 주세요.', 402);
  }
  await putDoc(env, 'links', id, { coachId: c.coachId, playerId: ME, status: 'pending', sport, createdAt: Date.now() }, { coach: c.coachId, player: ME });
  const p = await getDoc(env, 'profiles', c.coachId);
  return J({ ok: true, coachName: p ? p.name : '' });
}

/* ---------------- media (R2) ---------------- */
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const VID_TYPES = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
async function removeMedia(env, keys) {
  if (!env.MEDIA || !keys.length) return;
  try { await env.MEDIA.delete(keys); } catch (e) { console.error(e); }
}
async function canSeePlayer(env, ME, player) {
  return player === ME || (await isActivePlayer(env, ME, player)) || (await isParentOf(env, ME, player));
}
async function mediaPut(req, env, ME, url) {
  if (!env.MEDIA) return fail('사진·영상 저장소가 아직 설정되지 않았어요.', 503);
  const lessonId = url.searchParams.get('lesson') || '';
  if (!/^l[a-z0-9]{4,40}$/.test(lessonId)) return fail('레슨 정보가 올바르지 않아요.');
  const cur = await getDoc(env, 'lessons', lessonId);
  const owner = url.searchParams.get('player') || ME;
  if (owner === ME) {
    if (cur && (cur.author === 'coach' || cur.playerId !== ME)) return fail('권한이 없어요.', 403);
  } else {
    if (!(await isActivePlayer(env, ME, owner))) return fail('권한이 없어요.', 403);
    if (cur && (cur.author !== 'coach' || cur.coachId !== ME || cur.playerId !== owner)) return fail('권한이 없어요.', 403);
  }
  const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const isImg = !!IMG_TYPES[ct], isVid = !!VID_TYPES[ct];
  if (!isImg && !isVid) return fail('사진(jpg, png) 또는 영상(mp4, mov) 파일만 올릴 수 있어요.');
  const max = isImg ? 8 * 1024 * 1024 : 40 * 1024 * 1024;
  if (+(req.headers.get('content-length') || 0) > max) return fail(isImg ? '사진 용량이 너무 커요.' : '영상 용량이 너무 커요. 40MB 이하로 올려 주세요.', 413);
  const buf = await req.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > max) return fail('파일 용량을 확인해 주세요.', 413);
  const key = 'lessons/' + owner + '/' + lessonId + '/' + rand(8) + '.' + (IMG_TYPES[ct] || VID_TYPES[ct]);
  await env.MEDIA.put(key, buf, { httpMetadata: { contentType: ct } });
  return J({ key, type: isImg ? 'image' : 'video' });
}
// PT 사진·영상: pt/<회원>/<올린 사람>/<파일> — 회원 본인과 연결된 트레이너만 올리고 볼 수 있어요.
// 골프 코치 피드백 사진·영상: fb/<선수>/<코치>/<파일> — 선수와 연결된 코치만 올려요
async function fbMediaPut(req, env, ME, url) {
  const player = str(url.searchParams.get('player') || '', 60);
  if (!/^u_[a-z0-9]{4,40}$/.test(player) || !(await isActivePlayer(env, ME, player))) return fail('연결된 선수에게만 보낼 수 있어요.', 403);
  return await mediaPutAt(req, env, 'fb/' + player + '/' + ME + '/');
}
// 내 스윙 영상: sw/<선수 본인>/<기록 id>/<파일> — 본인만 올리고 봐요
async function swMediaPut(req, env, ME, url) {
  const id = str(url.searchParams.get('id') || '', 50);
  if (!/^w[a-z0-9]{4,40}$/.test(id)) return fail('영상 정보가 올바르지 않아요.');
  const cur = await getDoc(env, 'swings', id);
  if (cur && cur.playerId !== ME) return fail('권한이 없어요.', 403);
  const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!VID_TYPES[ct]) return fail('영상(mp4, mov) 파일만 올릴 수 있어요.');
  return await mediaPutAt(req, env, 'sw/' + ME + '/' + id + '/');
}
async function ptMediaPut(req, env, ME, url) {
  if (!env.MEDIA) return fail('사진·영상 저장소가 아직 설정되지 않았어요.', 503);
  const member = str(url.searchParams.get('member') || ME, 60);
  if (!/^u_[a-z0-9]{4,40}$/.test(member)) return fail('회원 정보가 올바르지 않아요.');
  if (member !== ME && !(await isActivePt(env, ME, member))) return fail('권한이 없어요.', 403);
  // 비포·애프터 사진(건강정보) 원본은 동의 전에 서버에 올리지 않아요: 회원은 동의(만 14세 미만은 보호자 확인) 후, 트레이너는 회원이 사진을 공유한 동안만
  // 파일 용도(purpose)는 서버가 저장할 때 파일 메타데이터에 직접 기록하고, 저장·열람 때 이 값만 믿어요 (요청 파라미터를 나중에 다시 믿지 않음)
  const body = url.searchParams.get('kind') === 'body';
  if (body) {
    const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMG_TYPES[ct]) return fail('비포·애프터는 사진만 올릴 수 있어요.');
    const hc = await getDoc(env, 'hconsent', member);
    if (member === ME ? !healthOk(hc) : !healthShared(hc, 'body')) return fail(member === ME ? (hc && hc.status === 'guardian_pending' ? HC_WAIT_MSG : HC_MSG) : HS_MSG, 403);
  }
  return await mediaPutAt(req, env, 'pt/' + member + '/' + ME + '/', { purpose: body ? 'body' : 'general', member, uploader: ME });
}
async function mediaPutAt(req, env, prefix, meta) {
  if (!env.MEDIA) return fail('사진·영상 저장소가 아직 설정되지 않았어요.', 503);
  const ct = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const isImg = !!IMG_TYPES[ct], isVid = !!VID_TYPES[ct];
  if (!isImg && !isVid) return fail('사진(jpg, png) 또는 영상(mp4, mov) 파일만 올릴 수 있어요.');
  const max = isImg ? 8 * 1024 * 1024 : 40 * 1024 * 1024;
  if (+(req.headers.get('content-length') || 0) > max) return fail(isImg ? '사진 용량이 너무 커요.' : '영상 용량이 너무 커요. 40MB 이하로 올려 주세요.', 413);
  const buf = await req.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > max) return fail('파일 용량을 확인해 주세요.', 413);
  const key = prefix + rand(8) + '.' + (IMG_TYPES[ct] || VID_TYPES[ct]);
  await env.MEDIA.put(key, buf, meta ? { httpMetadata: { contentType: ct }, customMetadata: meta } : { httpMetadata: { contentType: ct } });
  return J({ key, type: isImg ? 'image' : 'video' });
}
/* 큰 영상(원본) 나눠 올리기: 소리를 지키려고 압축 못 한 원본을 20MB씩 나눠 R2에 올려요 */
const BIG_MAX = 400 * 1024 * 1024, PART = 20 * 1024 * 1024;
async function bigStart(env, ME, b) {
  if (!env.MEDIA) return fail('사진·영상 저장소가 아직 설정되지 않았어요.', 503);
  const ct = str(b.type, 40).toLowerCase();
  if (!VID_TYPES[ct]) return fail('mp4나 mov 영상만 올릴 수 있어요.');
  if (!(+b.size > 0) || +b.size > BIG_MAX) return fail('영상 용량이 너무 커요. 400MB 이하로 올려 주세요.', 413);
  let key;
  if (b.kind === 'fb') {
    const player = str(b.player || '', 60);
    if (!/^u_[a-z0-9]{4,40}$/.test(player) || !(await isActivePlayer(env, ME, player))) return fail('연결된 선수에게만 보낼 수 있어요.', 403);
    key = 'fb/' + player + '/' + ME + '/' + rand(8) + '.' + VID_TYPES[ct];
  } else if (b.kind === 'sw') {
    const id = str(b.id || '', 50);
    if (!/^w[a-z0-9]{4,40}$/.test(id)) return fail('영상 정보가 올바르지 않아요.');
    const cur = await getDoc(env, 'swings', id);
    if (cur && cur.playerId !== ME) return fail('권한이 없어요.', 403);
    key = 'sw/' + ME + '/' + id + '/' + rand(8) + '.' + VID_TYPES[ct];
  } else if (b.kind === 'pt') {
    const member = str(b.member || ME, 60);
    if (!/^u_[a-z0-9]{4,40}$/.test(member)) return fail('회원 정보가 올바르지 않아요.');
    if (member !== ME && !(await isActivePt(env, ME, member))) return fail('권한이 없어요.', 403);
    key = 'pt/' + member + '/' + ME + '/' + rand(8) + '.' + VID_TYPES[ct];
  } else {
    const lessonId = str(b.lesson, 50);
    if (!/^l[a-z0-9]{4,40}$/.test(lessonId)) return fail('레슨 정보가 올바르지 않아요.');
    const cur = await getDoc(env, 'lessons', lessonId);
    const owner = str(b.player || ME, 60);
    if (owner === ME) { if (cur && (cur.author === 'coach' || cur.playerId !== ME)) return fail('권한이 없어요.', 403); }
    else {
      if (!(await isActivePlayer(env, ME, owner))) return fail('권한이 없어요.', 403);
      if (cur && (cur.author !== 'coach' || cur.coachId !== ME || cur.playerId !== owner)) return fail('권한이 없어요.', 403);
    }
    key = 'lessons/' + owner + '/' + lessonId + '/' + rand(8) + '.' + VID_TYPES[ct];
  }
  const mpu = await env.MEDIA.createMultipartUpload(key, { httpMetadata: { contentType: ct } });
  await putDoc(env, 'uploads', mpu.uploadId.slice(0, 180), { key, by: ME, size: +b.size, at: Date.now() }, { owner: ME });
  return J({ key, uploadId: mpu.uploadId, partSize: PART });
}
async function bigCheck(env, ME, uploadId, key) {
  const d = await getDoc(env, 'uploads', String(uploadId || '').slice(0, 180));
  return d && d.by === ME && d.key === key ? d : null;
}
async function bigPart(req, env, ME, url) {
  const key = url.searchParams.get('key') || '', uploadId = url.searchParams.get('uploadId') || '', n = +url.searchParams.get('n');
  if (!(n >= 1 && n <= 40) || !(await bigCheck(env, ME, uploadId, key))) return fail('권한이 없어요.', 403);
  const buf = await req.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > PART) return fail('조각 크기가 올바르지 않아요.', 413);
  const part = await env.MEDIA.resumeMultipartUpload(key, uploadId).uploadPart(n, buf);
  return J({ partNumber: part.partNumber, etag: part.etag });
}
async function bigDone(env, ME, b) {
  const key = str(b.key, 200), uploadId = str(b.uploadId, 400);
  if (!(await bigCheck(env, ME, uploadId, key))) return fail('권한이 없어요.', 403);
  const up = env.MEDIA.resumeMultipartUpload(key, uploadId);
  await delDoc(env, 'uploads', uploadId.slice(0, 180));
  if (b.abort) { try { await up.abort(); } catch (e) {} return J({ ok: true }); }
  const parts = (Array.isArray(b.parts) ? b.parts : []).map((p) => ({ partNumber: +p.partNumber, etag: str(p.etag, 200) })).sort((a, c) => a.partNumber - c.partNumber);
  await up.complete(parts);
  return J({ key, type: 'video' });
}
async function mediaGet(req, env, ME, key) {
  if (!env.MEDIA) return fail('사진·영상 저장소가 아직 설정되지 않았어요.', 503);
  const parts = key.split('/');
  if (parts.length !== 4 || !['lessons', 'pt', 'fb', 'sw'].includes(parts[0]) || key.includes('..')) return fail('없는 파일이에요.', 404);
  let hk = null;
  if (parts[0] === 'sw') { if (parts[1] !== ME) return fail('권한이 없어요.', 403); }
  else if (parts[0] === 'pt') {
    if (parts[1] !== ME && !(await isActivePt(env, ME, parts[1]))) return fail('권한이 없어요.', 403);
    // 건강정보 사진(비포·애프터 등): 기기 캐시에 남기지 않고, 트레이너는 회원이 그 항목을 공유한 동안만 보며 본 날은 접근기록에 남겨요
    // 건강정보 사진 판단: 서버가 업로드 때 기록한 용도(purpose=body) 또는 건강 기록에 붙어 있는지 (예전 사진은 메타데이터가 없어 기록 연결로 판단)
    const meta = await env.MEDIA.head(key);
    hk = meta && meta.customMetadata && meta.customMetadata.purpose === 'body' ? 'body' : await healthMediaKind(env, parts[1], key);
    if (parts[1] !== ME) {
      if (hk) {
        if (!healthShared(await getDoc(env, 'hconsent', parts[1]), hk)) return fail('권한이 없어요.', 403);
        await healthLog(env, ME, parts[1], [hk], 'media');
      }
    }
  }
  else if (!(await canSeePlayer(env, ME, parts[1]))) return fail('권한이 없어요.', 403);
  const hasRange = !!req.headers.get('range');
  const obj = await env.MEDIA.get(key, hasRange ? { range: req.headers } : undefined);
  if (!obj) return fail('없는 파일이에요.', 404);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag); h.set('accept-ranges', 'bytes'); h.set('cache-control', hk ? 'private, no-store' : 'private, max-age=86400');
  if (hasRange && obj.range) {
    let offset = obj.range.offset, length = obj.range.length;
    if (obj.range.suffix != null) { length = Math.min(obj.range.suffix, obj.size); offset = obj.size - length; }
    if (offset == null) offset = 0;
    if (length == null) length = obj.size - offset;
    h.set('content-range', 'bytes ' + offset + '-' + (offset + length - 1) + '/' + obj.size);
    h.set('content-length', String(length));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('content-length', String(obj.size));
  return new Response(obj.body, { headers: h });
}
async function mediaDelete(env, ME, key) {
  const parts = key.split('/');
  if (parts.length === 4 && parts[0] === 'sw' && !key.includes('..')) {
    if (parts[1] !== ME) return fail('권한이 없어요.', 403);
    await removeMedia(env, [key]); return J({ ok: true });
  }
  if (parts.length === 4 && (parts[0] === 'pt' || parts[0] === 'fb') && !key.includes('..')) {
    if (parts[2] !== ME) return fail('직접 올린 파일만 지울 수 있어요.', 403);
    await removeMedia(env, [key]); return J({ ok: true });
  }
  if (parts.length !== 4 || parts[0] !== 'lessons' || key.includes('..')) return fail('권한이 없어요.', 403);
  if (parts[1] !== ME) {
    if (!(await isActivePlayer(env, ME, parts[1]))) return fail('권한이 없어요.', 403);
    const l = await getDoc(env, 'lessons', parts[2]);
    if (l && (l.author !== 'coach' || l.coachId !== ME)) return fail('권한이 없어요.', 403);
  } else {
    const l = await getDoc(env, 'lessons', parts[2]);
    if (l && l.author === 'coach') return fail('권한이 없어요.', 403);
  }
  await removeMedia(env, [key]);
  return J({ ok: true });
}

async function giveConsent(env, ME, b, user) {
  const ag = checkAgree(b.agree);
  if (ag.err) return fail(ag.err);
  // 만 14세 미만으로 가입한 회원이 스스로 '만 14세 이상'으로 바꿔 보호자 확인을 건너뛰지 못하게 해요(바뀌었으면 고객센터에서 확인)
  const prev = await getDoc(env, 'consents', ME);
  if (prev && prev.age14 === false && ag.ok.age14) return fail('만 14세 미만으로 가입한 계정은 나이 확인을 직접 바꿀 수 없어요. 문의: feedup@feedup.kr', 403);
  let next = ag.ok;
  // 정책 시행 전에 가입한 회원이 (처음으로 또는 다시) 만 14세 미만으로 동의하면 기존 회원 확인 대상(retro)이에요. 기한·자동 취소 없음
  if (next.age14 === false && (!prev || prev.age14 !== false) && (await isLegacyMinor(env, null, user && user.created))) next = { ...next, retro: true };
  if (prev && prev.age14 === false && next.age14 === false) {
    // 기존 가입(확인 기록 없음)·소급 확인 중이던 회원은 소급 절차로 이어가요 (가입 취소 대상 아님)
    if (prev.retro || !prev.gstatus || (await isLegacyMinor(env, null, user && user.created))) next = { ...next, retro: true };
    // 법정대리인이 거부한 기록은 다시 동의해도 남아요 (관리자가 동의를 확인해야 풀림)
    if (prev.grefused && prev.gstatus !== 'confirmed') next = { ...next, grefused: true };
    // 신규 가입: 확인 기한은 처음 개인정보를 수집한 때부터 세요 (다시 동의해도 늘어나지 않게)
    else next = { ...next, collectedAt: minorCollectedAt(prev) };
    // 재동의(약관 버전 변경 등) 때 이미 보호자 동의가 확인된 회원은 이용을 막지 않고, 새 버전 보호자 재확인 필요로 표시만 해요.
    // 보호자 이메일을 다르게 적어도 확인 대기(pending)로 되돌리지 않아요: 되돌리면 첫 수집일 기준 5일 기한이 이미 지나 예약 작업의
    // 가입 취소·파기 대상이 될 수 있어서예요. 확인된 보호자는 그대로 두고, 바뀐 보호자는 변경 요청(gchangeReq)으로만 남겨 관리자가 확인해요
    if (prev.gstatus === 'confirmed' && prev.guardian && prev.guardian.email) {
      const same = prev.guardian.email === next.guardian.email;
      next = { ...next, guardian: prev.guardian, gstatus: 'confirmed', gconfirm: prev.gconfirm, greconfirm: !same || !prev.gconfirm || prev.gconfirm.version !== TERMS_VERSION };
      if (!same) next.gchangeReq = { ...ag.ok.guardian, at: Date.now() };
      delete next.greqAt;
    }
  }
  await putDoc(env, 'consents', ME, withHistory(prev, next), { owner: ME });
  return J({ ok: true });
}
// 보호자 동의 요청(소급 포함): 기존 가입·거부된 기존 회원·확인 대기 회원이 보호자 이름·이메일을 (다시) 알려요
async function guardianRequest(env, ME, b, user) {
  const c = await getDoc(env, 'consents', ME);
  if (!c || c.age14 !== false) return fail('만 14세 미만 회원만 쓸 수 있어요.', 404);
  if (c.gstatus === 'confirmed') return fail('이미 보호자 동의가 확인됐어요.');
  const retro = await isLegacyMinor(env, c, user && user.created);
  if (c.gstatus === 'rejected' && !retro) return fail('보호자 동의가 확인되지 않은 신규 가입이에요. 고객센터로 문의해 주세요: feedup@feedup.kr', 403);
  const name = str(b.gname, 30).trim(), email = str(b.gemail, 120).trim().toLowerCase();
  if (!name || !GUARDIAN_EMAIL.test(email)) return fail('보호자 이름과 이메일을 확인해 주세요.');
  const next = { ...c, guardian: { name, email }, gstatus: 'pending', greqAt: Date.now(), retro };
  delete next.grejectAt;
  await putDoc(env, 'consents', ME, withHistory(c, next), { owner: ME });
  return J({ ok: true });
}
async function deleteAccount(req, env, user) {
  const b = await body(req);
  const u = await env.DB.prepare('SELECT pass_hash,salt FROM users WHERE id=?').bind(user.id).first();
  if (!u || !same(await hashPw(String(b.password || ''), u.salt), u.pass_hash)) return fail('비밀번호가 맞지 않아요.', 401);
  await purgeUser(env, user.id);
  return J({ ok: true }, 200, { 'set-cookie': sessCookie('', 0) });
}
// 회원과 그 기록·사진·영상을 지워요 (본인 탈퇴, 관리자의 만 14세 미만 가입 취소)
async function purgeUser(env, userId) {
  const user = { id: userId };
  const ME = 'u_' + user.id;
  if (env.MEDIA) {
    // 내가 코치로 보낸 피드백 사진·영상도 지워요
    const myFb = (await env.DB.prepare("SELECT data FROM docs WHERE col='feedback' AND coach=?").bind(ME).all()).results || [];
    await removeMedia(env, myFb.flatMap((r) => (JSON.parse(r.data).media || []).map((m) => m.key)).filter((k) => typeof k === 'string' && k.startsWith('fb/')));
    for (const prefix of ['lessons/' + ME + '/', 'pt/' + ME + '/', 'fb/' + ME + '/', 'sw/' + ME + '/']) {
      let cursor;
      do {
        const l = await env.MEDIA.list({ prefix, cursor });
        const keys = l.objects.map((o) => o.key);
        if (keys.length) await env.MEDIA.delete(keys);
        cursor = l.truncated ? l.cursor : undefined;
      } while (cursor);
    }
  }
  await env.DB.batch([
    // 내가 대표인 아카데미의 프로 초대 코드도 지워요 (아카데미 자체는 아래 owner 조건으로 지워져요)
    env.DB.prepare("DELETE FROM docs WHERE col='acodes' AND coach IN (SELECT id FROM docs WHERE col='academies' AND owner=?1)").bind(ME),
    env.DB.prepare("DELETE FROM docs WHERE owner=?1 OR player=?1 OR (coach=?1 AND col IN ('links','codes','feedback','gclass'))").bind(ME),
    env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(user.id),
    env.DB.prepare('DELETE FROM ai_usage WHERE user_id=?').bind(user.id),
    env.DB.prepare('DELETE FROM users WHERE id=?').bind(user.id),
  ]);
}

/* ---------------- 만 14세 미만 보호자 동의 확인 (관리자) ---------------- */
// 대표 결정(2026-12-19): 신규 가입자의 보호자 동의 확인 기한 = 개인정보 수집일부터 5일.
// 동의 거부·기한 내 미확인 → 신규 가입 신청 취소 + 아동·보호자 개인정보와 기록 파기(purgeUser).
// 기존 회원(이 방식 도입 전 가입, retro)은 소급 확인 절차를 유지하고 일괄 자동 삭제하지 않아요.
const minorCollectedAt = (c) => (c && (c.collectedAt || c.at)) || null;
// 신규 정책 시행 시각: 이 버전이 운영에서 처음 실행될 때 한 번 기록되고 바뀌지 않아요 (sys/minorPolicy.startAt).
// 이 시각 이전에 가입(users.created)한 회원 = 기존 회원. 다시 로그인하거나 약관에 다시 동의해도 기존 회원으로 남아요
let MINOR_POLICY_START = null;
async function minorPolicyStart(env) {
  if (MINOR_POLICY_START) return MINOR_POLICY_START;
  const now = Date.now();
  await env.DB.prepare("INSERT OR IGNORE INTO docs(col,id,owner,player,coach,data,updated) VALUES('sys','minorPolicy',NULL,NULL,NULL,?,?)")
    .bind(JSON.stringify({ startAt: now }), now).run();
  const d = await getDoc(env, 'sys', 'minorPolicy');
  const t = d && Number(d.startAt);
  if (Number.isFinite(t) && t > 0) MINOR_POLICY_START = t;
  return MINOR_POLICY_START || now;
}
// 기존 회원 판정: 가입 시각이 시행 전이거나, 예전 방식 동의서(확인 상태 없음)·소급 확인 표시가 있으면 기존 회원. 가입 시각을 모르면 안전하게 기존 회원
async function isLegacyMinor(env, c, created) {
  if (c && (c.retro || !c.gstatus)) return true;
  if (!(typeof created === 'number' && created > 0)) return true;
  return created < (await minorPolicyStart(env));
}
// 5일 기한·자동 가입 취소 대상 = 시행 이후 가입한 신규 회원만
const isNewMinorRow = (c, created, start) => !!(c && c.age14 === false && c.gstatus && !c.retro && typeof created === 'number' && created >= start);
const minorDeadline = (c) => { const t = minorCollectedAt(c); return t ? t + MINOR_DEADLINE_DAYS * 864e5 : null; };
// 가입 취소 기록: 누구인지 알 수 없는 최소 정보만 남겨요 (사유·수집 시각·취소 시각·처리자). 개인정보 없음
async function cancelMinorSignup(env, id, c, reason, by) {
  await purgeUser(env, id.slice(2));
  await putDoc(env, 'minorcancel', 'mc' + rand(10), { reason, collectedAt: minorCollectedAt(c), cancelledAt: Date.now(), deadlineDays: MINOR_DEADLINE_DAYS, by }, {});
}
// 매일 예약 작업: 기한(수집 후 5일)이 지난 신규 가입 미확인·거부 건을 취소·파기해요. 기존 회원(retro)은 건드리지 않아요
async function minorExpiry(env, now) {
  now = now || Date.now();
  const start = await minorPolicyStart(env);
  const rows = (await env.DB.prepare("SELECT d.id, d.data, u.created FROM docs d LEFT JOIN users u ON ('u_' || u.id) = d.id WHERE d.col='consents' AND json_extract(d.data,'$.age14') = 0").all()).results || [];
  let n = 0;
  for (const r of rows) {
    const c = JSON.parse(r.data);
    if (!isNewMinorRow(c, r.created, start) || c.gstatus === 'confirmed') continue;
    const dl = minorDeadline(c);
    if (c.gstatus === 'rejected' || (c.gstatus === 'pending' && dl && dl <= now)) {
      await cancelMinorSignup(env, r.id, c, c.gstatus === 'rejected' ? 'rejected' : 'expired', 'system');
      n++;
    }
  }
  return n;
}
// 관리자: 만 14세 미만 보호자 동의 확인 (A안: 보호자 이메일 회신 확인, 수작업)
// 증빙은 회원이 볼 수 없는 별도 기록 gproof/<회원ID> 에: 안내 메일 발송·회신 수신·확인 일시와 방법, 원본 메일 보관 위치, 관리자 내부 메모.
// 회원 본인의 동의서(consents)에는 상태와 확인 일시·방법만 남겨요. 신규 가입은 기한(5일)이 지나면 예약 작업이 취소·파기해요(기존 회원 제외)
const MINOR_DEADLINE_DAYS = 5; // 대표 결정 2026-12-19: 개인정보 수집일부터 5일
const DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/; // 한국 시간 "YYYY-MM-DDTHH:MM"
const dtMs = (v) => (DT.test(String(v || '')) ? Date.parse(v + ':00+09:00') : NaN);
async function adminMinors(env, admin, b) {
  if (b && b.action) {
    const id = str(b.id, 40);
    if (!/^u_[a-z0-9]{4,40}$/.test(id)) return fail('대상을 찾지 못했어요.', 404);
    const c = await getDoc(env, 'consents', id);
    if (!c || c.age14 !== false) return fail('만 14세 미만 회원이 아니에요.', 404);
    const urow = await env.DB.prepare('SELECT created FROM users WHERE id=?').bind(id.slice(2)).first();
    const isNew = isNewMinorRow(c, urow && urow.created, await minorPolicyStart(env));
    const proof = (await getDoc(env, 'gproof', id)) || { events: [] };
    const memo = str(b.memo, 300), now = Date.now(), g = c.guardian || {};
    const ev = { what: b.action, at: now, by: admin.email, status: c.gstatus || 'legacy', version: c.version || null };
    const at = (k, need) => { const t = dtMs(b[k]); if (!Number.isFinite(t)) return need ? null : undefined; return t > now + 5 * 60e3 ? null : t; };
    let next = null, hnext = null;
    if (b.action === 'mailsent') {
      if (c.gstatus !== 'pending' || !g.email) return fail('확인 대기 중인 회원에게만 기록할 수 있어요.');
      const sentAt = at('sentAt', true);
      if (!sentAt) return fail('발송 일시를 확인해 주세요 (미래 시각 불가).');
      Object.assign(ev, { sentAt, to: g.email, from: str(b.from, 120) || 'feedup@feedup.kr', ref: str(b.ref, 200), memo });
    } else if (b.action === 'confirm') {
      const method = ['email', 'phone'].includes(b.method) ? b.method : null;
      if (!method) return fail('확인 방법을 골라 주세요.');
      if (c.gstatus === 'confirmed') return fail('이미 확인된 회원이에요.');
      if (c.gstatus === 'rejected' || !(g.email || g.phone)) return fail('보호자 정보가 없어요. 다시 동의를 받아야 해요.');
      const replyAt = at('replyAt', true);
      if (!replyAt) return fail(method === 'email' ? '보호자 회신 메일을 받은 일시를 확인해 주세요 (미래 시각 불가).' : '보호자와 통화한 일시를 확인해 주세요 (미래 시각 불가).');
      const replyFrom = str(b.replyFrom, 120).trim().toLowerCase();
      if (method === 'email' && !GUARDIAN_EMAIL.test(replyFrom)) return fail('회신 보낸 이메일 주소를 확인해 주세요.');
      const ref = str(b.ref, 200).trim();
      if (method === 'email' && !ref) return fail('회신 메일 보관 위치(메일 제목·보관함 등)를 적어 주세요.');
      Object.assign(ev, { method, replyAt, replyFrom: replyFrom || null, matches: method === 'email' ? replyFrom === g.email : null, ref, memo, guardianName: g.name || null });
      const gconfirm = { at: now, method, version: c.version || null };
      next = { ...c, gstatus: 'confirmed', gconfirm, greconfirm: false };
      delete next.greject; delete next.grejectAt; delete next.grefused; // 동의 확인 → 정상 이용 재개
    } else if (b.action === 'reject') {
      if (c.gstatus === 'confirmed') return fail('확인된 회원은 거부로 바꿀 수 없어요.');
      // 동의 거부·미확인: 회원 동의서의 보호자 정보 파기. 증빙에 남은 보호자 연락처도 지워요(일시·방법만 남김). 이용 제한은 계속
      Object.assign(ev, { memo });
      // 신규 가입: 동의 거부·미확인 → 가입 신청 취소, 아동·보호자 개인정보와 기록 파기 (증빙도 함께 파기, 개인정보 없는 취소 기록만 남김)
      if (isNew) { await cancelMinorSignup(env, id, c, 'rejected', admin.email); return adminMinorList(env, { cancelledId: id }); }
      // 기존 회원: 법정대리인의 명시적 거부 → 동의 확인 전까지 새 기록 작성·수정 제한 (자료는 유지, 조회·탈퇴 가능)
      next = { ...c, gstatus: 'rejected', guardian: null, grejectAt: now, grefused: true };
      delete next.greject;
      proof.events = (proof.events || []).map((e) => ({ ...e, to: e.to ? '(파기)' : undefined, replyFrom: e.replyFrom ? '(파기)' : undefined, guardianName: e.guardianName ? '(파기)' : undefined }));
    } else if (b.action === 'hconfirm' || b.action === 'hreject') {
      // 건강정보(통증·인바디·비포·애프터 사진) 별도 동의에 대한 법정대리인 확인. 가입 보호자 확인과 같은 방식(회신 메일·통화 기록)
      const h = await getDoc(env, 'hconsent', id);
      if (!h || h.status !== 'guardian_pending') return fail('건강정보 보호자 확인을 기다리는 회원이 아니에요.');
      const hh = (ev2) => [...(h.history || []), { ...ev2, at: now, by: 'admin' }].slice(-100);
      if (b.action === 'hconfirm') {
        const method = ['email', 'phone'].includes(b.method) ? b.method : null;
        if (!method) return fail('확인 방법을 골라 주세요.');
        const replyAt = at('replyAt', true);
        if (!replyAt) return fail(method === 'email' ? '보호자 회신 메일을 받은 일시를 확인해 주세요 (미래 시각 불가).' : '보호자와 통화한 일시를 확인해 주세요 (미래 시각 불가).');
        const replyFrom = str(b.replyFrom, 120).trim().toLowerCase();
        if (method === 'email' && !GUARDIAN_EMAIL.test(replyFrom)) return fail('회신 보낸 이메일 주소를 확인해 주세요.');
        const ref = str(b.ref, 200).trim();
        if (method === 'email' && !ref) return fail('회신 메일 보관 위치(메일 제목·보관함 등)를 적어 주세요.');
        Object.assign(ev, { scope: 'health', method, replyAt, replyFrom: replyFrom || null, matches: method === 'email' && g.email ? replyFrom === g.email : null, ref, memo });
        hnext = { ...h, status: 'active', gconfirm: { at: now, method }, history: hh({ what: 'gconfirm', method }) };
      } else {
        Object.assign(ev, { scope: 'health', memo });
        // 건강정보 동의만 거부로 남겨요. 계정·다른 기록은 그대로 (자동 삭제 없음)
        hnext = { ...h, status: 'guardian_rejected', share: cleanShare({}), grejectAt: now, history: hh({ what: 'greject' }) };
      }
    } else if (b.action === 'delete') {
      // 신규 가입 신청만 관리자가 취소할 수 있어요. 기존 회원(소급 확인 대상)의 자료는 지우지 않아요 (본인 탈퇴만)
      if (!isNew) return fail('기존 회원(정책 시행 전 가입)은 관리자가 삭제하지 않아요. 확인 대상으로 관리되고, 탈퇴는 본인이 할 수 있어요.');
      if (!(c.gstatus === 'pending' || c.gstatus === 'rejected')) return fail('동의 확인 전이거나 거부된 신규 가입만 취소할 수 있어요.');
      await cancelMinorSignup(env, id, c, 'admin', admin.email);
    } else return fail('지원하지 않는 작업이에요.');
    if (b.action !== 'delete') {
      proof.events = [...(proof.events || []), Object.fromEntries(Object.entries(ev).filter(([, v]) => v !== undefined))].slice(-50);
      await putDoc(env, 'gproof', id, proof, { owner: id }); // owner: 탈퇴·가입 취소 때 함께 삭제 (보관 기간은 법률 검토 대상)
      if (hnext) await putDoc(env, 'hconsent', id, hnext, { owner: id });
      if (next) {
        const { greject, ...clean } = next; // 이전 버전이 남긴 내부 메모 필드 정리
        if (clean.gconfirm) clean.gconfirm = { at: clean.gconfirm.at, method: clean.gconfirm.method, version: clean.gconfirm.version || null };
        await putDoc(env, 'consents', id, clean, { owner: id });
      }
    }
  }
  return adminMinorList(env, {});
}
async function adminMinorList(env, extra) {
  const start = await minorPolicyStart(env);
  const rows = (await env.DB.prepare("SELECT d.id, d.data, u.email, u.created FROM docs d LEFT JOIN users u ON ('u_' || u.id) = d.id WHERE d.col='consents' AND json_extract(d.data,'$.age14') = 0").all()).results || [];
  const names = {}, proofs = {};
  for (const r of (await env.DB.prepare("SELECT id, json_extract(data,'$.name') AS name FROM docs WHERE col='profiles' AND id IN (SELECT id FROM docs WHERE col='consents' AND json_extract(data,'$.age14') = 0)").all()).results || []) names[r.id] = r.name;
  for (const r of (await env.DB.prepare("SELECT id, data FROM docs WHERE col='gproof'").all()).results || []) proofs[r.id] = JSON.parse(r.data);
  const hcs = {};
  for (const r of (await env.DB.prepare("SELECT id, data FROM docs WHERE col='hconsent' AND json_extract(data,'$.minor') = 1").all()).results || []) { const h = JSON.parse(r.data); hcs[r.id] = { status: h.status, reqAt: h.greqAt || h.agreedAt || null, gconfirm: h.gconfirm || null }; }
  const list = rows.map((r) => {
    const c = JSON.parse(r.data), ev = (proofs[r.id] && proofs[r.id].events) || [];
    const last = (w) => [...ev].reverse().find((e) => e.what === w) || null;
    const isNew = isNewMinorRow(c, r.created, start);
    return { id: r.id, name: names[r.id] || '', email: r.email || '', created: r.created || null, status: c.gstatus || 'legacy', retro: !isNew, kind: isNew ? 'new' : 'legacy',
      guardian: c.guardian || null, greqAt: c.greqAt || null, consentAt: c.at || null, version: c.version || null, gconfirm: c.gconfirm || null, greconfirm: !!c.greconfirm, gchangeReq: c.gchangeReq || null, grejectAt: c.grejectAt || null,
      mailSent: last('mailsent'), confirmEv: last('confirm'), events: ev, health: hcs[r.id] || null,
      collectedAt: minorCollectedAt(c), deadline: isNew && c.gstatus === 'pending' ? minorDeadline(c) : null,
      grefused: !!c.grefused, restricted: c.gstatus !== 'confirmed' && (isNew || !!c.grefused || c.gstatus === 'rejected') };
  }).sort((a, b) => (b.greqAt || b.consentAt || 0) - (a.greqAt || a.consentAt || 0));
  const cancels = (await env.DB.prepare("SELECT data FROM docs WHERE col='minorcancel'").all()).results || [];
  const cnt = { expired: 0, rejected: 0, admin: 0 }; cancels.forEach((r) => { const k = JSON.parse(r.data).reason; if (k in cnt) cnt[k]++; });
  return J({ minors: list, policyStart: start, legacyUnconfirmed: list.filter((x) => x.kind === 'legacy' && x.status !== 'confirmed').length, deadlineDays: MINOR_DEADLINE_DAYS, deadlineReview: false, cancelled: cnt, ...extra });
}

/* ---------------- admin ---------------- */
// 관리자: Cloudflare 런타임 변수 ADMIN_EMAILS 또는 D1의 admins 행으로 지정
async function isAdmin(env, user) {
  if (!user) return false;
  const email = String(user.email || '').trim().toLowerCase();
  const list = String(env.ADMIN_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (list.includes(email)) return true;
  const r = await env.DB.prepare("SELECT 1 AS ok FROM docs WHERE col='admins' AND lower(id)=?").bind(email).first();
  return !!r;
}
async function adminSports(env, b) {
  const id = str(b.id, 60);
  const sports = (Array.isArray(b.sports) ? b.sports : []).filter((x) => SPORTS.includes(x));
  if (!sports.length) return fail('종목은 하나 이상이어야 해요.');
  const p = await getDoc(env, 'profiles', id);
  if (!p) return fail('회원을 찾지 못했어요.', 404);
  const next = { ...p, sports: [...new Set(sports)] };
  if (!next.sports.includes(fid(p.field))) next.field = next.sports[0] === 'pt' ? PT_FIELD : FIELD;
  await putDoc(env, 'profiles', id, next, { owner: id });
  return J({ ok: true });
}
async function adminSpace(env, b) {
  const id = str(b.id, 60), space = b.space;
  if (!SPACES.includes(space)) return fail('사용 방식을 골라 주세요.');
  const p = await getDoc(env, 'profiles', id);
  if (!p) return fail('회원을 찾지 못했어요.', 404);
  await putDoc(env, 'profiles', id, { ...p, space }, { owner: id });
  return J({ ok: true });
}
async function adminOverview(env) {
  const all = async (q, ...b) => ((await env.DB.prepare(q).bind(...b).all()).results || []);
  const users = await all('SELECT id,email,created FROM users ORDER BY created DESC');
  const docs = await all("SELECT col,id,data FROM docs WHERE col IN ('profiles','consents','links','parents')");
  const P = {}, C = {}, links = [], parents = [];
  docs.forEach((r) => {
    const d = JSON.parse(r.data);
    if (r.col === 'profiles') P[r.id] = d; else if (r.col === 'consents') C[r.id] = d;
    else if (r.col === 'links') links.push(d); else parents.push(d);
  });
  const counts = {};
  (await all('SELECT col,COUNT(*) AS n FROM docs GROUP BY col')).forEach((r) => { counts[r.col] = r.n; });
  const matches = (await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE col='rounds' AND json_extract(data,'$.kind')='match'").first()).n;
  const media = (await env.DB.prepare("SELECT COALESCE(SUM(json_array_length(data,'$.media')),0) AS n FROM docs WHERE col='lessons' AND json_type(data,'$.media')='array'").first()).n;
  const act = {}, perUser = {};
  (await all("SELECT player,col,COUNT(*) AS n,MAX(updated) AS last FROM docs WHERE col IN ('logs','rounds','lessons') AND player IS NOT NULL GROUP BY player,col")).forEach((r) => {
    act[r.player] = Math.max(act[r.player] || 0, r.last);
    (perUser[r.player] = perUser[r.player] || {})[r.col] = r.n;
  });
  const fbBy = {};
  (await all("SELECT coach,COUNT(*) AS n,MAX(updated) AS last FROM docs WHERE col='feedback' GROUP BY coach")).forEach((r) => {
    fbBy[r.coach] = r.n; act[r.coach] = Math.max(act[r.coach] || 0, r.last);
  });
  const members = users.map((u) => {
    const me = 'u_' + u.id, p = P[me] || {}, c = C[me];
    const asCoach = links.filter((l) => l.coachId === me), asPlayer = links.filter((l) => l.playerId === me);
    const kids = parents.filter((x) => x.parentId === me), myParents = parents.filter((x) => x.playerId === me);
    const pu = perUser[me] || {};
    const isCoach = !!p.coach || asCoach.length > 0;
    const isParent = !!p.parent || kids.length > 0;
    const isPlayer = asPlayer.length > 0 || myParents.length > 0 || !!(pu.logs || pu.rounds || pu.lessons) || (!isCoach && !isParent);
    return {
      id: me, space: p.space || null, field: fid(p.field), sports: sportsOf(p), name: p.name || '(프로필 없음)', email: u.email, created: u.created, last: act[me] || null,
      roles: [isPlayer && 'player', isCoach && 'coach', isParent && 'parent'].filter(Boolean),
      under14: !!(c && c.age14 === false), consent: !!c,
      players: asCoach.filter((l) => l.status === 'active').length, pending: asCoach.filter((l) => l.status === 'pending').length,
      coaches: asPlayer.filter((l) => l.status === 'active').length, kids: kids.length, parents: myParents.length,
      logs: pu.logs || 0, rounds: pu.rounds || 0, lessons: pu.lessons || 0, feedback: fbBy[me] || 0,
    };
  });
  return J({
    now: Date.now(), members,
    totals: {
      users: users.length,
      players: members.filter((m) => m.roles.includes('player')).length,
      coaches: members.filter((m) => m.roles.includes('coach')).length,
      parents: members.filter((m) => m.roles.includes('parent')).length,
      under14: members.filter((m) => m.under14).length,
      active7: members.filter((m) => m.last && m.last > Date.now() - 7 * 864e5).length,
      linksActive: links.filter((l) => l.status === 'active').length, linksPending: links.filter((l) => l.status === 'pending').length,
      parentLinks: parents.length,
      logs: counts.logs || 0, lessons: counts.lessons || 0, rounds: counts.rounds || 0, matches, feedback: counts.feedback || 0, media,
    },
  });
}

async function makePcode(env, ME) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  for (let t = 0; t < 10; t++) {
    const b = new Uint8Array(6); crypto.getRandomValues(b);
    code = [...b].map((x) => A[x % A.length]).join('');
    if (!(await getDoc(env, 'pcodes', code)) && !(await getDoc(env, 'codes', code))) break;
  }
  await env.DB.prepare("DELETE FROM docs WHERE col='pcodes' AND owner=?").bind(ME).run();
  await putDoc(env, 'pcodes', code, { playerId: ME, createdAt: Date.now() }, { owner: ME });
  const p = (await getDoc(env, 'profiles', ME)) || {};
  await putDoc(env, 'profiles', ME, { ...p, pcode: code }, { owner: ME });
  return J({ code });
}
async function joinParent(env, ME, b) {
  const code = str(b.code, 10).toUpperCase().replace(/\s/g, '');
  const c = code && (await getDoc(env, 'pcodes', code));
  if (!c) {
    if (code && (await getDoc(env, 'codes', code))) return fail('코치 초대 코드예요. 자녀에게 받은 학부모 코드를 입력해 주세요.', 404);
    return fail('코드를 찾지 못했어요. 다시 확인해 주세요.', 404);
  }
  if (c.playerId === ME) return fail('내 코드예요. 자기 자신과는 연결할 수 없어요.');
  const diff = await sameSpace(env, ME, c.playerId);
  if (diff) return fail('자녀 계정은 ' + SPACE_NAME[diff] + ' 회원이에요. 사용 방식이 같아야 연결할 수 있어요. 변경이 필요하면 문의해 주세요.', 409);
  const id = ME + '__' + c.playerId;
  if (await getDoc(env, 'parents', id)) return fail('이미 연결된 자녀예요.', 409);
  await putDoc(env, 'parents', id, { parentId: ME, playerId: c.playerId, status: 'active', createdAt: Date.now() }, { owner: ME, player: c.playerId });
  const me = (await getDoc(env, 'profiles', ME)) || {};
  await putDoc(env, 'profiles', ME, { ...me, parent: true }, { owner: ME });
  const p = await getDoc(env, 'profiles', c.playerId);
  return J({ ok: true, childName: p ? p.name : '' });
}

async function ai(env, userId, b) {
  // 무료 운영 중에는 꺼둠. 정식 오픈 때 Cloudflare 변수 AI_ENABLED=true 와 ANTHROPIC_API_KEY 를 등록하세요.
  if (env.AI_ENABLED !== 'true') return fail('AI 정리는 정식 오픈 때 열려요.', 503);
  if (!env.ANTHROPIC_API_KEY) return fail('AI 정리가 아직 설정되지 않았어요. 관리자에게 문의하세요.', 503);
  const prompt = str(b.prompt, 30000);
  if (!prompt) return fail('내용이 없어요.');
  const day = new Date().toISOString().slice(0, 10);
  const limit = +(env.AI_DAILY_LIMIT || 20);
  const row = await env.DB.prepare('SELECT count FROM ai_usage WHERE user_id=? AND day=?').bind(userId, day).first();
  if (row && row.count >= limit) return fail(`오늘 AI 정리는 ${limit}회까지 쓸 수 있어요. 내일 다시 시도해 주세요.`, 429);
  await env.DB.prepare('INSERT INTO ai_usage(user_id,day,count) VALUES(?,?,1) ON CONFLICT(user_id,day) DO UPDATE SET count=count+1').bind(userId, day).run();
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 1200, messages: [{ role: 'user', content: prompt }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return fail('AI 응답을 받지 못했어요. (' + ((j.error && j.error.message) || r.status) + ')', 502);
  const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return J({ text });
}

/* ---------------- 요금제 · 아카데미 (src/billing.js) ---------------- */
let _billing = null;
function billing() {
  return _billing || (_billing = makeBilling({ J, fail, getDoc, putDoc, delDoc, rowsIn, rand, sha, str, fid, linkSport }));
}
let _pay = null;
function pay() { return _pay || (_pay = makePay({ J, fail, getDoc, putDoc, rand, str })); }

/* ---------------- router ---------------- */

/* ---------------- 푸시 알림 (Web Push, 표준 암호화 aes128gcm + VAPID) ---------------- */
const b64u = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const ub64 = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
const cat = (...a) => { const n = a.reduce((x, y) => x + y.length, 0), o = new Uint8Array(n); let i = 0; a.forEach((y) => { o.set(y, i); i += y.length; }); return o; };
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
// 서버 알림 열쇠(VAPID): 처음 한 번 자동으로 만들어 D1에 보관해요(따로 설정할 것 없음)
async function vapidKeys(env) {
  const cur = await getDoc(env, 'sys', 'vapid');
  if (cur && cur.pub && cur.jwk) return cur;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), at: Date.now() };
  await putDoc(env, 'sys', 'vapid', v, {});
  return v;
}
async function vapidJWT(env, aud) {
  const v = await vapidKeys(env);
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.PUSH_SUBJECT || 'mailto:noreply@feedup.app' })));
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(h + '.' + p));
  return { jwt: h + '.' + p + '.' + b64u(sig), pub: v.pub };
}
async function encryptPush(sub, text) {
  const uaPub = ub64(sub.keys.p256dh), auth = ub64(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = (await hmac(await hmac(auth, shared), cat(enc.encode('WebPush: info\u0000'), uaPub, asPub, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(enc.encode('Content-Encoding: aes128gcm\u0000'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, cat(enc.encode('Content-Encoding: nonce\u0000'), new Uint8Array([1])))).slice(0, 12);
  const k = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, cat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}
const PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;
const pushOk = (env, ep) => PUSH_HOSTS.test(ep) || (env.PUSH_ALLOW_LOCAL === '1' && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(ep));
async function sendPush(env, sub, msg) {
  const { jwt, pub } = await vapidJWT(env, new URL(sub.endpoint).origin);
  const body = await encryptPush(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high', Authorization: 'vapid t=' + jwt + ', k=' + pub } });
  return r.status;
}
// 한 사람의 모든 기기로 보내요. 만료된 구독은 지워요.
async function pushTo(env, userId, msg) {
  const rows = (await env.DB.prepare("SELECT id,data FROM docs WHERE col='pushsub' AND owner=?").bind(userId).all()).results || [];
  let ok = 0;
  for (const r of rows) {
    const sub = JSON.parse(r.data);
    const m = sub.lang === 'en' && msg.en ? Object.assign({}, msg, msg.en, { en: undefined }) : msg;
    try {
      const st = await sendPush(env, sub, m);
      if (st === 404 || st === 410) await delDoc(env, 'pushsub', r.id); else if (st < 300) ok++;
    } catch (e) { console.error('push', e); }
  }
  return ok;
}
async function pushSub(env, ME, b) {
  const sub = b && b.sub, ep = sub && str(sub.endpoint, 1000);
  if (!ep || !sub.keys || !sub.keys.p256dh || !sub.keys.auth || !pushOk(env, ep)) return fail('알림을 켜지 못했어요. 다른 브라우저로 시도해 주세요.');
  const id = 'p' + (await sha(ep)).slice(0, 40);
  await putDoc(env, 'pushsub', id, { endpoint: ep, keys: { p256dh: str(sub.keys.p256dh, 200), auth: str(sub.keys.auth, 100) }, lang: b.lang === 'en' ? 'en' : 'ko', at: Date.now() }, { owner: ME });
  return J({ ok: true });
}
async function pushUnsub(env, ME, b) {
  const ep = str(b && b.endpoint, 1000);
  if (ep) { const id = 'p' + (await sha(ep)).slice(0, 40); const d = await env.DB.prepare("SELECT owner FROM docs WHERE col='pushsub' AND id=?").bind(id).first(); if (d && d.owner === ME) await delDoc(env, 'pushsub', id); }
  return J({ ok: true });
}
// 매일 오후 2시(한국): 내일 레슨·수업이 있는 선수·회원과 코치·트레이너에게 알림
async function runReminders(env, when) {
  const kst = new Date((when || Date.now()) + 9 * 3600e3);
  const t = new Date(kst.getTime() + 864e5).toISOString().slice(0, 10);
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const label = t.slice(5).replace('-', '.') + '(' + WD[new Date(t + 'T00:00:00Z').getUTCDay()] + ')';
  const hm = (x) => { const m = /^(\d{2}):(\d{2})$/.exec(x || ''); if (!m) return x || ''; const h = +m[1]; return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + '시' + (m[2] !== '00' ? ' ' + (+m[2]) + '분' : ''); };
  const all = async (q, ...b) => ((await env.DB.prepare(q).bind(...b).all()).results || []).map((r) => JSON.parse(r.data));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], WDE = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const labelEn = WDE[new Date(t + 'T00:00:00Z').getUTCDay()] + ', ' + MON[+t.slice(5, 7) - 1] + ' ' + (+t.slice(8, 10));
  const hmEn = (x) => { const m = /^(\d{2}):(\d{2})$/.exec(x || ''); if (!m) return x || ''; const h = +m[1]; return ((h % 12) || 12) + ':' + m[2] + (h < 12 ? ' AM' : ' PM'); };
  const golf = (await all("SELECT data FROM docs WHERE col='gclass' AND json_extract(data,'$.date')=?", t)).filter((c) => c.status !== 'done').map((c) => ({ coach: c.coachId, who: c.playerId, time: c.time, memo: c.memo, pt: false }));
  const pt = (await all("SELECT data FROM docs WHERE col='ptdocs' AND json_extract(data,'$.kind')='class' AND json_extract(data,'$.date')=?", t)).filter((c) => c.status !== 'done').map((c) => ({ coach: c.author, who: c.memberId, time: c.time, memo: c.memo, pt: true }));
  const list = golf.concat(pt);
  if (!list.length) return { date: t, sent: 0 };
  const ids = [...new Set(list.flatMap((x) => [x.coach, x.who]))];
  const names = {};
  (await rowsIn(env, 'profiles', 'id', ids)).forEach((r) => { names[r.id] = JSON.parse(r.data).name || ''; });
  let sent = 0;
  for (const x of list) {
    sent += await pushTo(env, x.who, { title: x.pt ? '내일 PT 수업이 있어요' : '내일 레슨이 있어요', body: label + ' ' + hm(x.time) + ' · ' + (names[x.coach] || (x.pt ? '트레이너' : '코치')) + (x.memo ? ' · ' + x.memo : ''), url: x.pt ? '/pt' : '/', tag: 'remind-' + t, en: { title: x.pt ? 'You have a PT session tomorrow' : 'You have a lesson tomorrow', body: labelEn + ' ' + hmEn(x.time) + ' · ' + (names[x.coach] || (x.pt ? 'Trainer' : 'Coach')) + (x.memo ? ' · ' + x.memo : '') } });
  }
  const byCoach = {};
  list.forEach((x) => { (byCoach[x.coach + (x.pt ? ':pt' : '')] = byCoach[x.coach + (x.pt ? ':pt' : '')] || []).push(x); });
  for (const k of Object.keys(byCoach)) {
    const xs = byCoach[k].sort((a, b) => (a.time || '').localeCompare(b.time || '')), pt = k.endsWith(':pt'), c = k.replace(':pt', '');
    sent += await pushTo(env, c, { title: '내일 ' + (pt ? '수업' : '레슨') + ' ' + xs.length + '건이 있어요', body: label + ' ' + xs.map((x) => hm(x.time) + ' ' + (names[x.who] || '')).join(', '), url: pt ? '/pt' : '/', tag: 'remindc-' + t, en: { title: xs.length + (pt ? ' session' : ' lesson') + (xs.length > 1 ? 's' : '') + ' tomorrow', body: labelEn + ' ' + xs.map((x) => hmEn(x.time) + ' ' + (names[x.who] || '')).join(', ') } });
  }
  return { date: t, lessons: list.length, sent };
}
export async function scheduledReminders(env) {
  if (!env.DB) return;
  try { await minorPolicyStart(env); } catch (e) { console.error('minor policy start', e); }
  const r = await runReminders(env);
  try { r.minorCancelled = await minorExpiry(env); } catch (e) { console.error('minor expiry', e); }
  try { r.subs = await billing().expiryReminders(env, pushTo); } catch (e) { console.error('sub reminders', e); }
  // 건강정보 접근기록(hlog)은 1년 보관 뒤 지워요. 기록 내용이 아니라 '누가 언제 봤는지'만 담긴 기록이에요
  try { r.hlogPurged = ((await env.DB.prepare("DELETE FROM docs WHERE col='hlog' AND updated < ?").bind(Date.now() - HLOG_KEEP_DAYS * 864e5).run()).meta || {}).changes || 0; } catch (e) { console.error('hlog purge', e); }
  return r;
}

/* ---------------- PT 의견 보내기 ---------------- */
async function ptFeedback(env, ME, b) {
  const text = str(b.text, 2000).trim();
  if (!text) return fail('내용을 적어 주세요.');
  const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM docs WHERE col='ptfeedback' AND owner=?").bind(ME).first()).n;
  if (n >= 100) return fail('의견을 너무 많이 보냈어요. 감사합니다!', 429);
  const p = (await getDoc(env, 'profiles', ME)) || {};
  await putDoc(env, 'ptfeedback', 'f' + rand(8), { name: p.name || '', text, at: Date.now() }, { owner: ME });
  return J({ ok: true });
}
async function ptFeedbackList(env) {
  const r = (await env.DB.prepare("SELECT d.id,d.data,u.email FROM docs d LEFT JOIN users u ON ('u_'||u.id)=d.owner WHERE d.col='ptfeedback' ORDER BY d.updated DESC LIMIT 300").all()).results || [];
  return J({ feedback: r.map((x) => ({ id: x.id, email: x.email || '', ...JSON.parse(x.data) })) });
}

// 관리자 전용 페이지(/pt 미리보기 등)에서 쓰는 확인 함수
export async function adminUser(req, env) {
  if (!env.DB) return null;
  const user = await currentUser(req, env);
  return user && (await isAdmin(env, user)) ? user : null;
}
export async function onRequest({ request: req, env, params }) {
  const path = '/' + [].concat(params.path || []).join('/');
  const m = req.method;
  try {
    if (!env.DB) return fail('서버 설정 오류: D1 데이터베이스(DB)가 연결되지 않았어요.', 500);
    // 신규 보호자 동의 정책 시행 시각을 가입 처리보다 먼저 확정해요 (첫 실행 때 한 번 기록, 이후엔 메모리 값)
    await minorPolicyStart(env);
    if (m !== 'GET') {
      const o = req.headers.get('origin');
      if (o && new URL(o).host !== new URL(req.url).host) return fail('허용되지 않은 요청이에요.', 403);
    }
    // 포트원 웹훅: 로그인 없이 오지만 서명이 맞을 때만 처리 (src/pay.js)
    if (path === '/pay/webhook' && m === 'POST') return await pay().webhook(req, env);
    // 무료 체험 공개 조건 (가입 화면 안내용, 로그인 전). 개인정보 없음
    if (path === '/trial/info' && m === 'GET') { const c = await billing().trialPublic(env); return J(c); }
    if (path === '/auth/signup' && m === 'POST') return await signup(req, env);
    if (path === '/auth/login' && m === 'POST') return await login(req, env);
    if (path === '/auth/logout' && m === 'POST') return await logout(req, env);

    const user = await currentUser(req, env);
    if (!user) return fail('로그인이 필요해요.', 401);
    const ME = 'u_' + user.id;
    // 보호자 동의 확인 전 만 14세 미만: 읽기·동의·탈퇴·로그아웃만 가능
    if (m !== 'GET' && !['/consent', '/consent/guardian', '/health/consent', '/account/delete', '/auth/logout'].includes(path) && (await minorBlocked(env, ME, user)))
      return fail('보호자 동의가 확인된 뒤 이용할 수 있어요. 문의: feedup@feedup.kr', 403);
    if (m === 'POST' && MINOR_NEW_PROCESSING.includes(path) && (await minorNeedsConsent(env, ME)))
      return fail('만 14세 미만 회원은 보호자 동의가 확인된 뒤 이용할 수 있어요. 문의: feedup@feedup.kr', 403);

    if (path === '/me' && m === 'GET') return J({ user: { id: user.id, email: user.email }, me: ME, admin: await isAdmin(env, user), legacyMember: (await isLegacyMinor(env, null, user.created)) });
    if (path === '/push/key' && m === 'GET') return J({ key: (await vapidKeys(env)).pub });
    if (path === '/push/sub' && m === 'POST') return await pushSub(env, ME, await body(req));
    if (path === '/push/unsub' && m === 'POST') return await pushUnsub(env, ME, await body(req));
    if (path === '/push/test' && m === 'POST') { const n = await pushTo(env, ME, { title: 'FeedUp 알림 테스트', body: '알림이 잘 와요! 레슨·수업 하루 전 오후 2시에 알려 드릴게요.', en: { title: 'FeedUp test notification', body: 'Notifications work! We\'ll remind you at 2 PM the day before each lesson/session.' }, url: '/' }); return n ? J({ ok: true, sent: n }) : fail('이 기기로 알림을 보내지 못했어요. 알림을 껐다가 다시 켜 주세요.'); }
    if (path === '/admin/remind' && m === 'POST') return (await isAdmin(env, user)) ? J(await runReminders(env, Date.now())) : fail('관리자만 쓸 수 있어요.', 403);
    if (path === '/ptfeedback' && m === 'POST') return await ptFeedback(env, ME, await body(req));
    if (path === '/admin/ptfeedback' && m === 'GET') return (await isAdmin(env, user)) ? await ptFeedbackList(env) : fail('관리자만 볼 수 있어요.', 403);
    if (path === '/admin/sports' && m === 'POST') return (await isAdmin(env, user)) ? await adminSports(env, await body(req)) : fail('관리자만 바꿀 수 있어요.', 403);
    if (path === '/admin/space' && m === 'POST') return (await isAdmin(env, user)) ? await adminSpace(env, await body(req)) : fail('관리자만 바꿀 수 있어요.', 403);
    if (path === '/admin/minors' && (m === 'GET' || m === 'POST')) return (await isAdmin(env, user)) ? await adminMinors(env, user, m === 'POST' ? await body(req) : {}) : fail('관리자만 볼 수 있어요.', 403);
    if (path === '/admin/biz' && (m === 'GET' || m === 'POST')) return (await isAdmin(env, user)) ? await adminBiz(env, m === 'POST' ? await body(req) : {}, J, fail) : fail('관리자만 바꿀 수 있어요.', 403);
    if (path === '/admin/overview' && m === 'GET') return (await isAdmin(env, user)) ? await adminOverview(env) : fail('관리자만 볼 수 있어요.', 403);
    if (path === '/state' && m === 'GET') return J(await state(env, ME));
    if (path === '/pay/config' && m === 'GET') return pay().config(env, await isAdmin(env, user));
    if (path === '/pay/prepare' && m === 'POST') return await pay().prepare(env, ME, user, await isAdmin(env, user), await body(req), billing());
    if (path === '/pay/complete' && m === 'POST') return await pay().complete(env, ME, await body(req));
    if (path === '/trial/start' && m === 'POST') return await billing().startTrial(env, ME, await body(req), await getDoc(env, 'profiles', ME));
    if (path === '/billing/request' && m === 'POST') {
      const bb = await body(req);
      if (!bb.cancel && (await minorNeedsConsent(env, ME))) return fail('만 14세 미만 회원은 보호자 동의가 확인된 뒤 이용할 수 있어요. 문의: feedup@feedup.kr', 403);
      return await billing().requestPlan(env, ME, bb, await getDoc(env, 'profiles', ME));
    }
    if (path === '/academy' && m === 'GET') return await billing().overview(env, ME, new URL(req.url));
    if (path === '/academy/create' && m === 'POST') return await billing().create(env, ME, await body(req));
    if (path === '/academy/join' && m === 'POST') return await billing().join(env, ME, await body(req));
    if (path === '/academy/manage' && m === 'POST') return await billing().manage(env, ME, await body(req));
    if (path === '/academy/transfer' && m === 'POST') return await billing().transfer(env, ME, await body(req), sameSpace);
    if (path.startsWith('/admin/billing') || path === '/admin/verify') {
      if (!(await isAdmin(env, user))) return fail('관리자만 쓸 수 있어요.', 403);
      const B = billing();
      if (path === '/admin/billing' && m === 'GET') return await B.adminBilling(env);
      if (path === '/admin/billing/sub' && m === 'POST') return await B.adminSub(env, user, await body(req));
      if (path === '/admin/billing/payment' && m === 'POST') return await B.adminPayment(env, user, await body(req));
      if (path === '/admin/billing/refund' && m === 'POST') return await B.adminRefund(env, user, await body(req));
      if (path === '/admin/billing/enforce' && m === 'POST') return await B.adminEnforce(env, user, await body(req));
      if (path === '/admin/verify' && m === 'POST') return await B.adminVerify(env, user, await body(req));
      if (path === '/admin/billing/trial' && (m === 'GET' || m === 'POST')) return await B.adminTrial(env, user, m === 'POST' ? await body(req) : {}, m);
      if (path === '/admin/billing/growth' && m === 'GET') return await B.adminGrowth(env, new URL(req.url));
    }
    if (path === '/docs' && m === 'POST') return await write(env, ME, await body(req));
    if (path === '/code' && m === 'POST') return await makeCode(env, ME, await body(req));
    if (path === '/join' && m === 'POST') return await joinCode(env, ME, await body(req));
    if (path === '/pcode' && m === 'POST') return await makePcode(env, ME);
    if (path === '/consent' && m === 'POST') return await giveConsent(env, ME, await body(req), user);
    if (path === '/consent/guardian' && m === 'POST') return await guardianRequest(env, ME, await body(req), user);
    if (path === '/health/consent' && m === 'POST') return await healthConsent(env, ME, await body(req), user);
    if (path === '/account/delete' && m === 'POST') return await deleteAccount(req, env, user);
    if (path === '/media' && m === 'POST') return await mediaPut(req, env, ME, new URL(req.url));
    if (path === '/upload/start' && m === 'POST') return await bigStart(env, ME, await body(req));
    if (path === '/upload/part' && m === 'PUT') return await bigPart(req, env, ME, new URL(req.url));
    if (path === '/upload/done' && m === 'POST') return await bigDone(env, ME, await body(req));
    if (path === '/fbmedia' && m === 'POST') return await fbMediaPut(req, env, ME, new URL(req.url));
    if (path === '/ptmedia' && m === 'POST') return await ptMediaPut(req, env, ME, new URL(req.url));
    if (path === '/swmedia' && m === 'POST') return await swMediaPut(req, env, ME, new URL(req.url));
    if (path.startsWith('/media/') && (m === 'GET' || m === 'HEAD')) return await mediaGet(req, env, ME, decodeURIComponent(path.slice(7)));
    if (path.startsWith('/media/') && m === 'DELETE') return await mediaDelete(env, ME, decodeURIComponent(path.slice(7)));
    if (path === '/pjoin' && m === 'POST') return await joinParent(env, ME, await body(req));
    if (path === '/ai' && m === 'POST') return await ai(env, user.id, await body(req));
    return fail('없는 경로예요.', 404);
  } catch (e) {
    console.error(e);
    return fail('서버 오류가 났어요. 잠시 뒤 다시 시도해 주세요.', 500);
  }
}
