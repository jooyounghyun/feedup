// FeedUp 요금제 · 아카데미 · 로그인 제한 (src/api.js 에서 불러 써요)
// 데이터는 모두 기존 docs 표에 새 컬렉션으로 저장해요. 표 구조(스키마) 변경은 없어요.
//   subs/<c_코치ID | a_아카데미ID>  구독 (요금제, 시작일, 만료일, 신청 내역)
//   payments/<id>                    실제 입금 (관리자 기록 + 포트원 결제, src/pay.js). 예상 매출과 구분
//   academies/<아카데미ID>           아카데미 (대표, 이름)
//   amember/<회원ID>                 아카데미 소속 (대표·프로, 승인 상태). 한 사람은 한 아카데미에만
//   acodes/<코드>                    프로 초대 코드
//   sys/billing                      유료 운영 스위치 (enforce). 기본 꺼짐 = 기존과 똑같이 동작
//   ratelimit/<키>                   로그인·가입 시도 제한
//   verify/<회원ID>                  관리자 이메일 확인 표시 (메일 발송 서비스 연결 전 임시)
//   sys/trial                        무료 체험 설정 (켜기, 기간, 인원, 대상, 기능). 기본 꺼짐
//   trials/<c_코치ID | a_아카데미ID>  무료 체험 기록 (시작 당시 조건을 그대로 저장 → 설정을 바꿔도 이미 시작한 체험은 그대로)
//   trials/u_<회원ID>                 이 회원이 무료 체험을 시작했다는 표시 (한 사람 최초 1회)

/* ---------------- 확정 요금제 (이외 요금은 대표 결정 전까지 추가 금지) ---------------- */
export const PLANS = {
  c20m: { id: 'c20m', kind: 'coach', name: '개인 코치 · 선수 20명 · 월간', players: 20, months: 1, price: 50000 },
  c20y: { id: 'c20y', kind: 'coach', name: '개인 코치 · 선수 20명 · 연간', players: 20, months: 12, price: 400000 },
  c40m: { id: 'c40m', kind: 'coach', name: '개인 코치 · 선수 40명 · 월간', players: 40, months: 1, price: 70000 },
  c40y: { id: 'c40y', kind: 'coach', name: '개인 코치 · 선수 40명 · 연간', players: 40, months: 12, price: 500000 },
  a20m: { id: 'a20m', kind: 'academy', name: '아카데미 · 선수 20명 · 월간', players: 20, pros: 4, months: 1, price: 100000 },
  a20y: { id: 'a20y', kind: 'academy', name: '아카데미 · 선수 20명 · 연간', players: 20, pros: 4, months: 12, price: 900000 },
  a40m: { id: 'a40m', kind: 'academy', name: '아카데미 · 선수 40명 · 월간', players: 40, pros: 4, months: 1, price: 120000 },
  a40y: { id: 'a40y', kind: 'academy', name: '아카데미 · 선수 40명 · 연간', players: 40, pros: 4, months: 12, price: 1000000 },
};
export const ACADEMY_MAX_PROS = 4;
// 부가세: 요금표 가격은 부가세 10% 포함 최종 판매가 (대표 승인 2026-12-18, docs/approval-vat-refund.md).
// 부가세 = 최종 가격 ÷ 11 (원 미만 반올림), 공급가액 = 최종 가격 − 부가세. 결제창(vatAmount)·결제 기록에 같은 값을 써요.
export const vatOf = (total) => Math.round((+total || 0) / 11);
export const splitVat = (total) => { const t = Math.round(+total || 0), vat = vatOf(t); return { supplyAmount: t - vat, vatAmount: vat }; };
const EXPIRING_DAYS = 7;

export const kstDay = (t) => new Date((t == null ? Date.now() : t) + 9 * 3600e3).toISOString().slice(0, 10);
const dms = (d) => Date.parse(d + 'T00:00:00Z');
export const dayDiff = (a, b) => Math.round((dms(b) - dms(a)) / 864e5);
export const addDays = (d, n) => new Date(dms(d) + n * 864e5).toISOString().slice(0, 10);
// 시작일 + n개월 - 1일 (1/15 시작 1개월 → 2/14). 다음 달에 같은 날이 없으면 그 달 말일 (1/31 → 2/28)
export function planEnd(start, months) {
  const [y, m, d] = start.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  if (t.getUTCDate() !== d) return new Date(Date.UTC(y, m + months, 0)).toISOString().slice(0, 10);
  return addDays(t.toISOString().slice(0, 10), -1);
}
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(dms(d));
export const monthly = (plan) => (plan ? Math.round(plan.price / plan.months) : 0);

// 이번 결제가 실제로 사주는 이용 기간 (연장이면 남은 기간 다음 날부터). extend() 와 같은 규칙
export function payPeriod(cur, plan, today) {
  const v = subView(cur, today);
  const start = (v.ok || v.state === 'scheduled') && cur.end >= today ? addDays(cur.end, 1) : today;
  return { start, end: planEnd(start, plan.months) };
}

/* ---------------- 무료 체험 (대표 지시 2026-12-19, docs/trial-growth.md) ----------------
 * 카드 등록·자동 결제·자동 유료 전환 없음. 체험 시작일부터 기간을 세요(가입일 아님). 당일 포함 days 일.
 * 체험이 끝나도 기록은 그대로. 유료 운영(enforce) 중에는 끝난 뒤 새 코치 기록 작성·선수 추가만 막혀요(열람 가능).
 */
export const TRIAL_MAX_DAYS = 90;      // 관리자가 고를 수 있는 체험 기간 상한
export const TRIAL_MAX_EXTEND = 90;    // 한 번에 연장할 수 있는 일수 상한
export const TRIAL_DEFAULT = {
  enabled: false, days: 30, players: 20, pros: ACADEMY_MAX_PROS,
  targets: { coach: true, academy: true },
  features: { players: true, coachWrite: true },
  existing: true,             // 체험을 처음 켠 날(launchedAt) 이전 가입 회원도 대상인지 (대표 결정 2026-12-19: 기존 회원도 바로 포함, B안)
  launchedAt: null,
};
const clampInt = (v, lo, hi, d) => { const n = Math.floor(+v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export function trialCfg(raw) {
  const r = raw || {}, D = TRIAL_DEFAULT;
  return {
    enabled: !!r.enabled,
    days: clampInt(r.days, 1, TRIAL_MAX_DAYS, D.days),
    players: clampInt(r.players, 1, 200, D.players),
    pros: clampInt(r.pros, 1, ACADEMY_MAX_PROS, D.pros),
    targets: { coach: r.targets ? r.targets.coach !== false : true, academy: r.targets ? r.targets.academy !== false : true },
    features: { players: r.features ? r.features.players !== false : true, coachWrite: r.features ? r.features.coachWrite !== false : true },
    existing: r.existing === undefined ? TRIAL_DEFAULT.existing : !!r.existing,
    launchedAt: typeof r.launchedAt === 'number' ? r.launchedAt : null,
    updatedAt: r.updatedAt || null, updatedBy: r.updatedBy || null,
  };
}
// 체험 기록 → 화면·권한용 상태. scheduled 는 생기지 않지만(시작일=오늘) 방어용
export function trialView(t, today) {
  today = today || kstDay();
  if (!t || !isDate(t.start) || !isDate(t.end)) return null;
  const state = t.start > today ? 'scheduled' : t.end < today ? 'ended' : 'active';
  return {
    state, ok: state === 'active', kind: t.kind || null, start: t.start, end: t.end,
    days: dayDiff(t.start, t.end) + 1, daysLeft: dayDiff(today, t.end), players: t.players, pros: t.pros,
    features: { players: !t.features || t.features.players !== false, coachWrite: !t.features || t.features.coachWrite !== false },
    extended: (t.history || []).filter((h) => h.what === 'extend').length,
  };
}
// 유료 구독 상태 + 체험. 유료 이용 중이면 유료가 우선, 정지(suspended)면 체험도 쓸 수 없어요
export function withTrial(sub, trialDoc, today) {
  const t = trialView(trialDoc, today);
  if (!t) return sub;
  const out = { ...sub, trial: t };
  if (!sub.ok && t.ok && sub.state !== 'suspended') Object.assign(out, { state: 'trial', ok: true, limit: t.players, maxPros: t.pros, daysLeft: t.daysLeft });
  return out;
}
// 체험 종료 알림 날짜 (앱 안 안내·웹 푸시 공통)
export const TRIAL_NOTICE_DAYS = [7, 3, 1];
// 체험 시작 전 안내 문구 버전 (동의 기록에 같이 저장)
export const TRIAL_NOTICE_VERSION = '2026-12-trial-v1';
// 결제 전 안내 문구 버전 (주문 기록에 같이 저장)
export const PAY_NOTICE_VERSION = '2026-12-pay-v1';

/* ---------------- 환불 계산 (대표 승인 2026-12-18, docs/approval-vat-refund.md 3장) ----------------
 * 모든 금액은 부가세 포함 최종 결제 금액 기준. 원 미만은 버림(소비자에게 유리하게).
 *  - 결제 후 7일 이내 + 미사용(이용 시작 전 포함)        → 전액 환불
 *  - 7일 이후 고객 변심 중도 해지                          → 결제금액 − 사용금액 − 잔여 이용금액의 10%
 *  - 회사 귀책 해지                                        → 결제금액 − 사용금액 (위약금 없음, 배상은 법령 기준 별도)
 *  - 법정 청약철회 / 7일 이내 사용 후 변심                 → 법령 판단 필요: 자동 금액 없음(관리자 확인)
 * 사용금액 = 결제금액 × 이용 일수 ÷ 전체 이용 기간 일수. 이용 일수 = 시작일부터 해지 신청일까지(당일 포함).
 * 연간 이용권도 실제 결제 금액·전체 일수로 계산 (월간 정상가 소급 없음).
 */
export const REFUND_PENALTY_RATE = 0.1;
export const WITHDRAW_DAYS = 7;
export function refundQuote(q) {
  const amount = Math.round(+q.amount || 0), reason = q.reason;
  const ok = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(dms(d));
  if (!(amount > 0)) return { error: '결제 금액을 확인해 주세요.' };
  if (!['change', 'company', 'legal'].includes(reason)) return { error: '해지 사유를 골라 주세요.' };
  if (![q.paidDate, q.start, q.end, q.requestDate].every(ok)) return { error: '날짜를 확인해 주세요.' };
  if (q.end < q.start) return { error: '이용 종료일이 시작일보다 빨라요.' };
  if (q.requestDate < q.paidDate) return { error: '해지 신청일이 결제일보다 빨라요.' };
  const totalDays = dayDiff(q.start, q.end) + 1;
  const notStarted = q.requestDate < q.start;
  const usedDays = notStarted ? 0 : Math.min(totalDays, dayDiff(q.start, q.requestDate) + 1);
  const usedAmount = Math.floor((amount * usedDays) / totalDays);
  const remaining = amount - usedAmount;
  const daysSincePaid = dayDiff(q.paidDate, q.requestDate);
  const within7 = daysSincePaid <= WITHDRAW_DAYS;
  const unused = notStarted || q.used === false;
  const base = { amount, ...splitVat(amount), reason, paidDate: q.paidDate, start: q.start, end: q.end, requestDate: q.requestDate,
    totalDays, usedDays, usedAmount, remaining, daysSincePaid, within7, unused, penalty: 0 };
  let r;
  if (reason === 'legal') r = { ...base, mode: 'legal', refund: null, note: '법정 청약철회: 관련 법령에 따라 금액을 정해요 (대표 확인 후 직접 입력).' };
  else if (within7 && unused) r = { ...base, mode: 'full', usedDays: 0, usedAmount: 0, remaining: amount, refund: amount, note: '결제 후 7일 이내 미사용: 전액 환불.' };
  else if (reason === 'company') r = { ...base, mode: 'company', refund: remaining, note: '회사 귀책: 위약금 없이 사용금액만 공제. 배상은 관련 법령 기준으로 별도 확인.' };
  else if (within7) r = { ...base, mode: 'review', refund: null, reference: remaining, note: '결제 후 7일 이내에 이용한 경우: 법정 청약철회 해당 여부를 확인해 금액을 정해요 (대표 확인 후 직접 입력). 참고값은 위약금 없이 사용금액만 뺀 금액이에요.' };
  else {
    const penalty = Math.floor(remaining * REFUND_PENALTY_RATE);
    r = { ...base, mode: 'change', penalty, refund: remaining - penalty, note: '7일 이후 고객 변심 중도 해지: 결제금액 − 사용금액 − 잔여 이용금액의 10%.' };
  }
  if (r.refund != null) Object.assign(r, refundVat(amount, r.refund));
  return r;
}
// 환불 금액의 부가세 정산: 남는 매출(결제 − 환불)의 부가세를 먼저 정하고, 원래 부가세와의 차이를 환불 부가세로 (합계가 항상 맞게)
export function refundVat(amount, refund) {
  const orig = splitVat(amount), kept = splitVat(amount - refund);
  return { refundVatAmount: orig.vatAmount - kept.vatAmount, refundSupplyAmount: orig.supplyAmount - kept.supplyAmount, keptAmount: amount - refund, keptVatAmount: kept.vatAmount, keptSupplyAmount: kept.supplyAmount };
}

// 구독 상태 계산: none(없음) requested(신청함) scheduled(시작 전) active expiring(7일 이내 만료) expired suspended
export function subView(sub, today) {
  today = today || kstDay();
  if (!sub) return { state: 'none', ok: false, limit: 0, requested: null };
  const plan = PLANS[sub.plan] || null;
  const v = {
    plan: sub.plan || null, planName: plan ? plan.name : null, kind: plan ? plan.kind : null,
    start: sub.start || null, end: sub.end || null, requested: sub.requested || null,
    limit: plan ? plan.players : 0, maxPros: plan && plan.pros ? plan.pros : 0,
    price: plan ? plan.price : 0, months: plan ? plan.months : 0, monthly: monthly(plan),
  };
  if (sub.status === 'suspended') v.state = 'suspended';
  else if (sub.status !== 'active' || !plan || !isDate(sub.end) || !isDate(sub.start)) v.state = sub.requested ? 'requested' : 'none';
  else if (sub.start > today) v.state = 'scheduled';
  else if (sub.end < today) v.state = 'expired';
  else v.state = dayDiff(today, sub.end) <= EXPIRING_DAYS ? 'expiring' : 'active';
  if (v.end && ['active', 'expiring', 'expired', 'scheduled'].includes(v.state)) v.daysLeft = dayDiff(today, v.end);
  v.ok = v.state === 'active' || v.state === 'expiring';
  if (!v.ok) v.limit = 0;
  return v;
}

// 연장: 남은 기간이 있으면 시작일은 그대로 두고 만료일만 늘려요(이용이 끊기지 않게). 없으면 오늘부터.
export function extend(cur, plan, today) {
  const v = subView(cur, today);
  if ((v.ok || v.state === 'scheduled') && cur.end >= today) return { plan: plan.id, start: cur.start, end: planEnd(addDays(cur.end, 1), plan.months) };
  return { plan: plan.id, start: today, end: planEnd(today, plan.months) };
}

/* ---------------- 공통 ---------------- */
export function makeBilling(h) {
  const { J, fail, getDoc, putDoc, delDoc, rowsIn, rand, sha, str, fid, linkSport } = h;
  const parse = (r) => JSON.parse(r.data);

  async function billingOn(env) { const s = await getDoc(env, 'sys', 'billing'); return !!(s && s.enforce); }
  async function getTrialCfg(env) { return trialCfg(await getDoc(env, 'sys', 'trial')); }
  // 유료 구독 + 무료 체험을 합친 이용 상태 (권한 판단은 항상 서버에서 이 값으로)
  async function subFor(env, subject) {
    return withTrial(subView(await getDoc(env, 'subs', subject)), await getDoc(env, 'trials', subject));
  }

  /* ----- 아카데미 소속 ----- */
  async function memberOf(env, uid) {
    const m = await getDoc(env, 'amember', uid);
    if (!m || !m.academyId) return null;
    const a = await getDoc(env, 'academies', m.academyId);
    if (!a) return null;
    const owner = a.ownerId === uid;
    // 소속 프로는 대표 포함 최대 4명 (대표는 항상 프로로 셈)
    return { id: m.academyId, academy: a, member: m, owner, active: m.status === 'active', pro: m.status === 'active' };
  }
  async function membersOf(env, academyId) {
    return (await rowsIn(env, 'amember', 'coach', [academyId])).map((r) => ({ id: r.id, ...parse(r) })).filter((m) => m.academyId === academyId);
  }
  async function prosOf(env, academyId, a) {
    a = a || (await getDoc(env, 'academies', academyId));
    return (await membersOf(env, academyId)).filter((m) => m.status === 'active').map((m) => m.id);
  }
  // 코치 한 명의 골프 선수 연결 (status 상관없이)
  async function golfLinksOf(env, coaches) {
    const rows = await rowsIn(env, 'links', 'coach', coaches);
    const out = [];
    for (const r of rows) {
      const l = parse(r);
      if (r.id.endsWith('__pt')) continue;
      if ((await linkSport(env, l)) !== 'golf') continue;
      out.push({ id: r.id, ...l });
    }
    return out;
  }
  // 코치의 모든 종목 연결 (골프 선수 + PT 회원). 이용권 인원은 종목을 합쳐 사람 기준으로 세요 (대표 결정 2026-12-19: PT 도 골프와 같은 인원 제한)
  async function allLinksOf(env, coaches) {
    return (await rowsIn(env, 'links', 'coach', coaches)).map((r) => ({ id: r.id, ...parse(r) }));
  }
  // 코치 기능을 켠 회원 (골프 코치 또는 PT 트레이너)
  const coachOf = (prof) => !!(prof && (prof.coach || (prof.coaches && Object.values(prof.coaches).some(Boolean))));
  // 이용 범위: 아카데미 소속 프로면 아카데미 구독, 아니면 개인 코치 구독
  async function entitlement(env, coachId) {
    const am = await memberOf(env, coachId);
    if (am && am.pro) {
      const sub = await subFor(env, 'a_' + am.id);
      return { scope: 'academy', academyId: am.id, academyName: am.academy.name, owner: am.owner, sub, subject: 'a_' + am.id };
    }
    return { scope: 'coach', sub: await subFor(env, 'c_' + coachId), subject: 'c_' + coachId, owner: !!(am && am.owner), academyId: am ? am.id : null, academyName: am ? am.academy.name : null, pendingAcademy: !!(am && !am.active) };
  }
  // 인원 계산에 들어가는 선수·회원 (아카데미는 전체 프로 합산, 골프·PT 합산, 같은 사람은 한 번만)
  // 요금제 인원: 골프 선수와 PT 회원을 합쳐 같은 사람은 한 번 (대표 결정 2026-12-19). golfOnly 는 유료 운영 전 예전 셈법(골프만)
  async function scopePlayers(env, ent, coachId, golfOnly) {
    const coaches = ent.scope === 'academy' ? await prosOf(env, ent.academyId) : [coachId];
    const set = new Set();
    (await (golfOnly ? golfLinksOf : allLinksOf)(env, coaches)).forEach((l) => { if (l.status === 'active') set.add(l.playerId); });
    return set;
  }
  // 새 선수 승인 전 검사. 문제가 없으면 null
  async function canAddPlayer(env, coachId, playerId) {
    const ent = await entitlement(env, coachId);
    const on = await billingOn(env);
    if (ent.sub.state === 'trial') {
      // 체험 조건(인원·선수 추가 기능)은 유료 운영 중에만 적용해요. 운영 전에는 체험을 시작해도 기존보다 불리해지지 않게
      if (!on) return null;
      if (!ent.sub.trial.features.players) return '무료 체험에서는 선수 추가를 쓸 수 없어요. 요금제를 이용해 주세요.';
    }
    if (!ent.sub.ok) {
      if (on) return ent.scope === 'academy' ? '아카데미 요금제 이용 기간이 아니에요. 아카데미 대표에게 문의해 주세요.' : '요금제 이용 기간이 아니에요. 내 정보 → 요금제에서 신청해 주세요.';
      return null; // 유료 운영 전: 기존과 똑같이 제한 없음
    }
    // 유료 운영 전에는 예전과 같이 골프 선수만 셉니다 (PT 회원을 합쳐 세면서 기존 권한이 줄지 않게)
    const set = await scopePlayers(env, ent, coachId, !on);
    if (set.has(playerId)) return null;
    if (set.size >= ent.sub.limit) return ent.sub.state === 'trial' ? '무료 체험 선수 인원(' + ent.sub.limit + '명)이 다 찼어요. 요금제를 이용하면 더 등록할 수 있어요.' : (ent.scope === 'academy' ? '아카데미' : '요금제') + ' 선수 인원(' + ent.sub.limit + '명)이 다 찼어요. 더 큰 요금제로 바꾸거나 연결을 정리해 주세요.';
    return null;
  }
  // 코치가 쓰는 기록(피드백·숙제·일정·코치 레슨·코치 항목): 유료 운영 중에는 구독이 있어야 해요
  async function coachWriteOk(env, coachId) {
    if (!(await billingOn(env))) return true;
    const sub = (await entitlement(env, coachId)).sub;
    if (sub.state === 'trial') return sub.trial.features.coachWrite;
    return sub.ok;
  }
  /* ----- 동시 요청 보호 -----
     D1(SQLite)은 SQL 문장 하나를 한 번에 하나씩 처리해요. 그래서 "정원 확인"과 "저장"을 UPDATE 한 문장의 WHERE 안에 넣으면
     승인 요청이 동시에 와도 정원을 넘길 수 없어요. (JS에서 먼저 하는 확인은 빠른 안내용이고, 최종 판정은 이 문장이에요) */
  // 골프 연결만: PT 연결(__pt) 제외, 예전 연결은 코치 가입 종목으로 판단 (linkSport 와 같은 규칙)
  const GOLF = (t) => `(${t}.id NOT LIKE '%!_!_pt' ESCAPE '!' AND COALESCE(json_extract(${t}.data,'$.sport'), (SELECT COALESCE(json_extract(p.data,'$.field.id'), json_extract(p.data,'$.field')) FROM docs p WHERE p.col='profiles' AND p.id=${t}.coach), 'golf')='golf')`;
  const ACTIVE = (t) => `json_extract(${t}.data,'$.status')='active'`;
  const ACTIVE_PROS = `SELECT m.id FROM docs m WHERE m.col='amember' AND m.coach=? AND json_extract(m.data,'$.status')='active'`;
  async function guardedUpdate(env, col, id, data, meta, cond, binds) {
    const r = await env.DB.prepare(
      'UPDATE docs SET data=?, owner=?, player=?, coach=?, updated=? WHERE col=? AND id=?' + (cond ? ' AND ' + cond : '')
    ).bind(JSON.stringify(data), meta.owner || null, meta.player || null, meta.coach || null, Date.now(), col, id, ...binds).run();
    return (r.meta && r.meta.changes) || 0;
  }
  async function insertOnce(env, col, id, data, meta) {
    const r = await env.DB.prepare('INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(col,id) DO NOTHING')
      .bind(col, id, meta.owner || null, meta.player || null, meta.coach || null, JSON.stringify(data), Date.now()).run();
    return (r.meta && r.meta.changes) || 0;
  }
  // 선수·회원 연결 승인: 중복 등록·정원을 한 문장으로 확인하며 저장. 실패하면 이유 문구, 성공하면 null
  // 골프·PT 모두 같은 정원 규칙. 아카데미 중복 등록 검사는 골프만 (아카데미는 골프 기능)
  async function approveLink(env, coachId, linkId, cur, sport) {
    const golf = (sport || 'golf') === 'golf';
    const on = await billingOn(env);
    // 유료 운영 전 PT 승인: 예전과 같이 인원 제한 없이 바로 승인 (기존 권한 유지)
    if (!golf && !on) {
      const n = await guardedUpdate(env, 'links', linkId, { ...cur, status: 'active', approvedAt: Date.now() }, { coach: cur.coachId, player: cur.playerId }, `json_extract(data,'$.status')<>'active'`, []);
      return n || ((await getDoc(env, 'links', linkId)) || {}).status === 'active' ? null : '연결 정보가 바뀌었어요. 새로고침 후 다시 시도해 주세요.';
    }
    const dupOf = async () => (golf ? await academyDup(env, coachId, cur.playerId) : null);
    const pre = (await dupOf()) || (await canAddPlayer(env, coachId, cur.playerId));
    if (pre) return pre;
    const ent = await entitlement(env, coachId);
    const conds = [`json_extract(data,'$.status')<>'active'`], binds = [];
    if (golf && ent.scope === 'academy') {
      // 같은 아카데미의 다른 프로에게 이미 활성 연결된 선수면 안 돼요
      conds.push(`NOT EXISTS (SELECT 1 FROM docs l WHERE l.col='links' AND l.player=? AND l.coach<>? AND l.coach IN (${ACTIVE_PROS}) AND ${ACTIVE('l')} AND ${GOLF('l')})`);
      binds.push(cur.playerId, coachId, ent.academyId);
    }
    if (ent.sub.ok && (ent.sub.state !== 'trial' || (await billingOn(env)))) {
      const scope = ent.scope === 'academy' ? `l.coach IN (${ACTIVE_PROS})` : 'l.coach=?';
      // 유료 운영 중: 골프 선수 + PT 회원 합산(같은 사람 한 번). 운영 전: 예전과 같이 골프 선수만
      conds.push(`(SELECT COUNT(DISTINCT l.player) FROM docs l WHERE l.col='links' AND ${scope} AND ${ACTIVE('l')}${on ? '' : ` AND ${GOLF('l')}`} AND l.player<>?) < ?`);
      binds.push(ent.scope === 'academy' ? ent.academyId : coachId, cur.playerId, ent.sub.limit);
    }
    const next = { ...cur, status: 'active', approvedAt: Date.now() };
    const n = await guardedUpdate(env, 'links', linkId, next, { coach: cur.coachId, player: cur.playerId }, conds.join(' AND '), binds);
    if (n) return null;
    const now = await getDoc(env, 'links', linkId);
    if (now && now.status === 'active') return null; // 다른 요청이 먼저 승인함
    return (await dupOf()) || (await canAddPlayer(env, coachId, cur.playerId)) || '동시에 들어온 다른 요청 때문에 승인하지 못했어요. 새로고침 후 다시 시도해 주세요.';
  }
  const PAY_MSG = '요금제 이용 기간이 끝나서 새 기록을 쓸 수 없어요. 지난 기록은 계속 볼 수 있어요. (내 정보 → 요금제)';
  // 같은 아카데미의 다른 프로에게 이미 등록·요청된 선수인지
  async function academyDup(env, coachId, playerId) {
    const am = await memberOf(env, coachId);
    if (!am || !am.pro) return null;
    const pros = (await prosOf(env, am.id, am.academy)).filter((x) => x !== coachId);
    if (!pros.length) return null;
    const dup = (await golfLinksOf(env, pros)).find((l) => l.playerId === playerId);
    return dup ? '이미 같은 아카데미(' + am.academy.name + ')의 다른 프로에게 등록된 선수예요. 담당 변경은 아카데미 대표가 할 수 있어요.' : null;
  }

  /* ----- 코치 화면용 요금제 정보 (state 에 같이 보내요) ----- */
  async function billingState(env, ME, prof) {
    const am = await memberOf(env, ME);
    const isCoach = coachOf(prof);
    if (!isCoach && !am) return null;
    const ent = await entitlement(env, ME);
    const used = (await scopePlayers(env, ent, ME)).size;
    const out = { enforce: await billingOn(env), scope: ent.scope, sub: ent.sub, used, plans: Object.values(PLANS) };
    out.trial = await trialState(env, ME, prof);
    if (am) out.academy = { id: am.id, name: am.academy.name, owner: am.owner, status: am.member.status, pro: am.pro };
    return out;
  }

  /* ----- 무료 체험: 대상 확인 · 시작 ----- */
  // 이 회원이 체험할 대상(개인 코치 c_ / 아카데미 대표 a_)과 시작 가능 여부. 화면 안내와 서버 판정에 같이 써요
  async function trialCheck(env, ME, prof, cfg) {
    cfg = cfg || (await getTrialCfg(env));
    const am = await memberOf(env, ME);
    const isCoach = coachOf(prof);
    let kind = null, subject = null;
    if (am && am.owner) { kind = 'academy'; subject = 'a_' + am.id; }
    else if (am && am.pro) return { ok: false, why: 'pro', msg: '아카데미 소속 프로는 아카데미 대표가 체험을 시작해요.' };
    else if (isCoach) { kind = 'coach'; subject = 'c_' + ME; }
    else return { ok: false, why: 'notcoach', msg: '코치 기능을 먼저 켜 주세요.' };
    const base = { kind, subject };
    const no = (why, msg) => ({ ...base, ok: false, why, msg });
    const mine = await getDoc(env, 'trials', 'u_' + ME), rec = await getDoc(env, 'trials', subject);
    if (rec) return no('used', '이미 무료 체험을 이용했어요.');
    if (mine) return no('used', '무료 체험은 한 사람당 처음 한 번만 이용할 수 있어요.');
    if (!cfg.enabled) return no('off', '지금은 무료 체험을 받지 않아요.');
    if (!cfg.targets[kind]) return no('target', kind === 'academy' ? '아카데미는 지금 무료 체험 대상이 아니에요.' : '개인 코치는 지금 무료 체험 대상이 아니에요.');
    // 유료 요금제를 쓴 적이 있으면(개인·아카데미 모두) 체험 대상이 아니에요. 이용 중이면 당연히 아니고요
    for (const sj of [...new Set([subject, 'c_' + ME])]) {
      const sub = await getDoc(env, 'subs', sj);
      if (sub && (sub.start || (sub.history || []).some((x) => x.what === 'approve' || x.what === 'set'))) return no('paid', '이미 유료 요금제를 이용한 적이 있어 무료 체험 대상이 아니에요.');
      const paid = await env.DB.prepare("SELECT 1 AS x FROM docs WHERE col='payments' AND json_extract(data,'$.subject')=? LIMIT 1").bind(sj).first();
      if (paid) return no('paid', '이미 유료 요금제를 이용한 적이 있어 무료 체험 대상이 아니에요.');
    }
    if (!cfg.existing && cfg.launchedAt) {
      const u = await env.DB.prepare('SELECT created FROM users WHERE id=?').bind(ME.slice(2)).first();
      if (u && u.created < cfg.launchedAt) return no('existing', '무료 체험은 체험 시작(' + kstDay(cfg.launchedAt) + ') 이후 가입한 회원부터 이용할 수 있어요.');
    }
    return { ...base, ok: true };
  }
  // 체험 시작: 기록 2개(대상·사람)를 한 번에 넣어요. 둘 중 하나라도 이미 있으면 통째로 실패 → 중복·동시 시작 방지
  async function startTrial(env, ME, b, prof) {
    const cfg = await getTrialCfg(env);
    const chk = await trialCheck(env, ME, prof, cfg);
    if (!chk.ok) return fail(chk.msg, chk.why === 'used' || chk.why === 'paid' ? 409 : 403);
    if (!b || b.agree !== true) return fail('무료 체험 안내를 확인하고 동의해 주세요.');
    const today = kstDay(), now = Date.now();
    const rec = {
      subject: chk.subject, kind: chk.kind, by: ME, start: today, end: addDays(today, cfg.days - 1), days: cfg.days,
      players: cfg.players, pros: chk.kind === 'academy' ? cfg.pros : 0, features: { ...cfg.features },
      startedAt: now, notice: { version: TRIAL_NOTICE_VERSION, at: now }, history: [{ what: 'start', start: today, end: addDays(today, cfg.days - 1), at: now, by: ME }],
    };
    const ins = (id, data) => env.DB.prepare('INSERT INTO docs(col,id,owner,player,coach,data,updated) VALUES(?,?,?,?,?,?,?)')
      .bind('trials', id, ME, null, chk.kind === 'academy' ? chk.subject.slice(2) : null, JSON.stringify(data), now);
    try {
      await env.DB.batch([ins(chk.subject, rec), ins('u_' + ME, { subject: chk.subject, at: now })]);
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String(e && e.message))) return fail('이미 무료 체험을 이용했어요.', 409);
      throw e;
    }
    return J({ ok: true, trial: trialView(rec, today) });
  }
  async function trialPublic(env) { const c = await getTrialCfg(env); return { enabled: c.enabled, days: c.days, players: c.players, pros: c.pros, targets: c.targets }; }
  // 화면용: 체험 설정 요약 + 내 체험 상태 + 시작 가능 여부
  async function trialState(env, ME, prof) {
    const cfg = await getTrialCfg(env);
    const chk = await trialCheck(env, ME, prof, cfg);
    const rec = chk.subject ? await getDoc(env, 'trials', chk.subject) : null;
    return {
      enabled: cfg.enabled, days: cfg.days, players: cfg.players, pros: cfg.pros, targets: cfg.targets,
      canStart: chk.ok, why: chk.ok ? null : chk.why, msg: chk.ok ? null : chk.msg, kind: chk.kind || null,
      mine: rec ? trialView(rec) : null, noticeDays: TRIAL_NOTICE_DAYS,
    };
  }

  /* ----- 코치·대표: 요금제 신청 (결제 없이 관리자 승인) ----- */
  // 요금제를 신청·결제할 수 있는 대상 확인 → { subject } 또는 { err }
  async function planSubject(env, ME, plan, prof) {
    const am = await memberOf(env, ME);
    if (plan.kind === 'academy') {
      if (!am || !am.owner) return { err: fail('아카데미 요금제는 아카데미 대표만 신청할 수 있어요.', 403) };
      return { subject: 'a_' + am.id };
    }
    if (am && am.pro) return { err: fail('아카데미 소속 프로는 아카데미 요금제로 이용해요. 대표에게 문의해 주세요.', 409) };
    if (!coachOf(prof)) return { err: fail('코치 기능을 먼저 켜 주세요.', 403) };
    return { subject: 'c_' + ME };
  }
  async function requestPlan(env, ME, b, prof) {
    const plan = PLANS[b.plan];
    if (!plan) return fail('요금제를 골라 주세요.');
    const who = await planSubject(env, ME, plan, prof);
    if (who.err) return who.err;
    const subject = who.subject;
    const cur = (await getDoc(env, 'subs', subject)) || { subject, status: 'none', history: [] };
    if (b.cancel) cur.requested = null;
    else cur.requested = { plan: plan.id, at: Date.now(), by: ME };
    cur.updatedAt = Date.now();
    await putDoc(env, 'subs', subject, cur, subject.startsWith('c_') ? { owner: ME } : { coach: subject.slice(2) });
    return J({ ok: true, sub: subView(cur) });
  }

  /* ----- 아카데미 ----- */
  async function newCode(env) {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code;
    for (let t = 0; t < 10; t++) {
      const u = new Uint8Array(7); crypto.getRandomValues(u);
      code = [...u].map((x) => A[x % A.length]).join('');
      if (!(await getDoc(env, 'acodes', code)) && !(await getDoc(env, 'codes', code)) && !(await getDoc(env, 'pcodes', code))) break;
    }
    return code;
  }
  async function academyCode(env, academyId) {
    await env.DB.prepare("DELETE FROM docs WHERE col='acodes' AND coach=?").bind(academyId).run();
    const code = await newCode(env);
    await putDoc(env, 'acodes', code, { academyId, createdAt: Date.now() }, { coach: academyId });
    const a = await getDoc(env, 'academies', academyId);
    await putDoc(env, 'academies', academyId, { ...a, code }, { owner: a.ownerId, coach: academyId });
    return code;
  }
  async function create(env, ME, b) {
    const name = str(b.name, 40).trim();
    if (!name) return fail('아카데미 이름을 적어 주세요.');
    const busy = '이미 아카데미에 소속돼 있어요. 한 계정은 아카데미 하나에만 속할 수 있어요.';
    if (await getDoc(env, 'amember', ME)) return fail(busy, 409);
    const id = 'a' + rand(6);
    // 소속 기록을 먼저 "없을 때만" 넣어요. 동시에 두 번 눌러도 아카데미는 하나만 생겨요
    if (!(await insertOnce(env, 'amember', ME, { academyId: id, role: 'owner', status: 'active', at: Date.now() }, { owner: ME, coach: id }))) return fail(busy, 409);
    await putDoc(env, 'academies', id, { ownerId: ME, name, createdAt: Date.now() }, { owner: ME, coach: id });
    const code = await academyCode(env, id);
    return J({ ok: true, id, code });
  }
  async function join(env, ME, b) {
    const code = str(b.code, 10).toUpperCase().replace(/\s/g, '');
    const c = code && (await getDoc(env, 'acodes', code));
    if (!c) return fail('아카데미 초대 코드를 찾지 못했어요. 다시 확인해 주세요.', 404);
    const cur = await getDoc(env, 'amember', ME);
    if (cur) return fail(cur.academyId === c.academyId ? (cur.status === 'active' ? '이미 이 아카데미 소속이에요.' : '이미 요청했어요. 대표 승인을 기다리는 중이에요.') : '이미 다른 아카데미에 소속돼 있어요. 먼저 나간 뒤 다시 시도해 주세요.', 409);
    const a = await getDoc(env, 'academies', c.academyId);
    if (!a) return fail('아카데미를 찾지 못했어요.', 404);
    if (!(await insertOnce(env, 'amember', ME, { academyId: c.academyId, role: 'pro', status: 'pending', at: Date.now() }, { owner: ME, coach: c.academyId })))
      return fail('이미 아카데미에 가입 요청했거나 소속돼 있어요.', 409);
    return J({ ok: true, name: a.name });
  }
  async function ownerOnly(env, ME) {
    const am = await memberOf(env, ME);
    return am && am.owner ? am : null;
  }
  async function manage(env, ME, b) {
    const am = await ownerOnly(env, ME);
    const act = b.action;
    if (act === 'leave') {
      const me = await memberOf(env, ME);
      if (!me) return J({ ok: true });
      if (me.owner) return fail('대표는 나갈 수 없어요. 아카데미를 없애려면 다른 프로를 모두 내보낸 뒤 "아카데미 닫기"를 눌러 주세요.', 409);
      await delDoc(env, 'amember', ME); return J({ ok: true });
    }
    if (!am) return fail('아카데미 대표만 할 수 있어요.', 403);
    const id = am.id;
    if (act === 'code') return J({ code: await academyCode(env, id) });
    if (act === 'rename') {
      const name = str(b.name, 40).trim(); if (!name) return fail('이름을 적어 주세요.');
      await putDoc(env, 'academies', id, { ...am.academy, name }, { owner: ME, coach: id }); return J({ ok: true });
    }
    if (act === 'close') {
      const ms = await membersOf(env, id);
      if (ms.some((m) => m.id !== ME)) return fail('다른 프로(승인 대기 포함)가 남아 있어요. 먼저 내보내 주세요.', 409);
      await env.DB.prepare("DELETE FROM docs WHERE col IN ('acodes','amember') AND coach=?").bind(id).run();
      await delDoc(env, 'academies', id);
      return J({ ok: true });
    }
    const target = str(b.id, 60);
    const m = await getDoc(env, 'amember', target);
    if (!m || m.academyId !== id || target === ME) return fail('소속 프로를 찾지 못했어요.', 404);
    if (act === 'approve') {
      if (m.status === 'active') return J({ ok: true });
      // 구독 중이면 들어올 프로의 선수까지 더해도 인원 안인지 확인 (같은 선수는 한 번만)
      // 무료 체험 조건(프로 수·선수 인원)은 유료 운영 중에만 적용해요
      const full = await subFor(env, 'a_' + id), on = await billingOn(env);
      const sub = full.state === 'trial' && !on ? { ok: false } : full;
      const maxPros = full.state === 'trial' && on ? Math.min(ACADEMY_MAX_PROS, full.maxPros || ACADEMY_MAX_PROS) : ACADEMY_MAX_PROS;
      if ((await prosOf(env, id, am.academy)).length >= maxPros) return fail('소속 프로는 대표 포함 아카데미당 최대 ' + maxPros + '명이에요.', 409);
      if (sub.ok) {
        const pros = await prosOf(env, id, am.academy);
        const set = new Set();
        (await (on ? allLinksOf : golfLinksOf)(env, [...pros, target])).forEach((l) => { if (l.status === 'active') set.add(l.playerId); });
        if (set.size > sub.limit) return fail('이 프로의 선수까지 더하면 아카데미 인원(' + sub.limit + '명)을 넘어요. 요금제를 바꾸거나 선수 연결을 정리해 주세요.', 409);
      }
      // 최종 판정: 대표 포함 4명, 구독 중이면 선수 합계까지 한 문장으로 확인하며 저장 (동시 승인 보호)
      const conds = [`json_extract(data,'$.status')<>'active'`, `json_extract(data,'$.academyId')=?`, `(SELECT COUNT(*) FROM docs m WHERE m.col='amember' AND m.coach=? AND json_extract(m.data,'$.status')='active') < ?`];
      const binds = [id, id, maxPros];
      if (sub.ok) {
        conds.push(`(SELECT COUNT(DISTINCT l.player) FROM docs l WHERE l.col='links' AND (l.coach IN (${ACTIVE_PROS}) OR l.coach=?) AND ${ACTIVE('l')}${on ? '' : ` AND ${GOLF('l')}`}) <= ?`);
        binds.push(id, target, sub.limit);
      }
      const n = await guardedUpdate(env, 'amember', target, { ...m, status: 'active', approvedAt: Date.now() }, { owner: target, coach: id }, conds.join(' AND '), binds);
      if (!n) {
        const now = await getDoc(env, 'amember', target);
        if (now && now.status === 'active' && now.academyId === id) return J({ ok: true });
        return fail('동시에 들어온 다른 승인 때문에 정원(대표 포함 ' + maxPros + '명 또는 선수 인원)을 넘어 승인하지 못했어요.', 409);
      }
      return J({ ok: true });
    }
    if (act === 'remove') { await delDoc(env, 'amember', target); return J({ ok: true }); }
    return fail('지원하지 않는 작업이에요.');
  }
  // 프로 간 담당 변경: 기존 연결을 새 프로로 옮겨요. 지난 피드백·숙제는 쓴 프로 이름으로 그대로 남아요.
  async function transfer(env, ME, b, sameSpace) {
    const am = await ownerOnly(env, ME);
    if (!am) return fail('아카데미 대표만 담당을 바꿀 수 있어요.', 403);
    const player = str(b.player, 60), from = str(b.from, 60), to = str(b.to, 60);
    const pros = await prosOf(env, am.id, am.academy);
    if (!pros.includes(from) || !pros.includes(to) || from === to) return fail('소속 프로를 확인해 주세요.', 400);
    const fromId = from + '__' + player, toId = to + '__' + player;
    // 기존 연결을 "읽은 그대로의 원문"으로 받아 둬요. 저장할 때 이 원문과 같을 때만 옮겨요(그 사이 바뀌면 취소)
    const row = await env.DB.prepare("SELECT data FROM docs WHERE col='links' AND id=?").bind(fromId).first();
    const old = row ? JSON.parse(row.data) : null;
    if (!old || old.status !== 'active' || old.coachId !== from || old.playerId !== player || (await linkSport(env, old)) !== 'golf') return fail('이 프로가 담당하는 선수가 아니에요.', 404);
    const ex = await getDoc(env, 'links', toId);
    if (ex) return fail('이미 그 프로와 연결된 선수예요.', 409);
    const diff = await sameSpace(env, player, to);
    if (diff) return fail('선수와 프로의 사용 방식(아카데미/개인)이 달라 옮길 수 없어요. 관리자에게 문의해 주세요.', 409);
    // 이번 요청만의 표시. 예전 연결 삭제는 "이번 요청이 새 연결을 만들었을 때만" 일어나요
    const tid = 't' + rand(10);
    const now = Date.now();
    const next = { coachId: to, playerId: player, status: 'active', sport: 'golf', createdAt: now, approvedAt: now, transferredFrom: from, transferredBy: ME, transferId: tid };
    const memberActive = `EXISTS (SELECT 1 FROM docs m WHERE m.col='amember' AND m.id=? AND m.coach=? AND json_extract(m.data,'$.status')='active')`;
    // batch 는 한 트랜잭션: 둘 다 되거나 둘 다 안 돼요
    const res = await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO docs(col,id,owner,player,coach,data,updated) SELECT 'links',?,NULL,?,?,?,? WHERE " +
        // ① 기존 연결이 읽은 원문 그대로 (해제·다른 담당 변경·재연결이 끼어들면 실패)
        "EXISTS (SELECT 1 FROM docs WHERE col='links' AND id=? AND data=?)" +
        // ② 지금도 이 아카데미 대표이고, 두 프로 모두 활성 소속
        " AND EXISTS (SELECT 1 FROM docs a WHERE a.col='academies' AND a.id=? AND json_extract(a.data,'$.ownerId')=?)" +
        ' AND ' + memberActive + ' AND ' + memberActive +
        // ③ 이 아카데미에서 이 선수의 다른 활성 연결이 없어요 (중복 활성 연결 방지)
        ` AND NOT EXISTS (SELECT 1 FROM docs l WHERE l.col='links' AND l.player=? AND l.id<>? AND l.coach IN (${ACTIVE_PROS}) AND ${ACTIVE('l')} AND ${GOLF('l')})` +
        ' ON CONFLICT(col,id) DO NOTHING'
      ).bind(toId, player, to, JSON.stringify(next), now, fromId, row.data, am.id, ME, from, am.id, to, am.id, player, fromId, am.id),
      // ④ 기존 연결 삭제: 원문이 그대로이고, 이번 요청(tid)이 새 연결을 만든 경우에만
      env.DB.prepare("DELETE FROM docs WHERE col='links' AND id=? AND data=? AND EXISTS (SELECT 1 FROM docs WHERE col='links' AND id=? AND json_extract(data,'$.transferId')=?)")
        .bind(fromId, row.data, toId, tid),
    ]);
    const ch = (r) => (r && r.meta && r.meta.changes) || 0;
    if (ch(res[0]) === 1 && ch(res[1]) === 1) return J({ ok: true });
    // 한 트랜잭션이라 한쪽만 될 수는 없지만, 만약을 위해 이번 요청이 만든 새 연결만 되돌려요
    if (ch(res[0])) await env.DB.prepare("DELETE FROM docs WHERE col='links' AND id=? AND json_extract(data,'$.transferId')=?").bind(toId, tid).run();
    return fail('그 사이 연결이 바뀌어서 옮기지 못했어요. 새로고침 후 다시 확인해 주세요.', 409);
  }

  /* ----- 대표 통합 조회 + 아카데미 성장 리포트 (개인 메모·사진은 보내지 않고 숫자만) ----- */
  const hwLines = (t) => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 10);
  function playerStats(pid, data, from, to, today) {
    const end = to < today ? to : today;
    const logs = {};
    data.logs.filter((l) => l.playerId === pid).forEach((l) => {
      const d = logs[l.date] || (logs[l.date] = { checks: {}, minutes: 0 });
      Object.keys(l.checks || {}).forEach((k) => { if (l.checks[k]) d.checks[k] = true; });
      d.minutes += +l.minutes || 0;
    });
    let days = 0, minutes = 0;
    Object.entries(logs).forEach(([d, x]) => { if (d >= from && d <= end) { if (Object.keys(x.checks).length) days++; minutes += x.minutes; } });
    const src = data.lessons.concat(data.homework).filter((l) => l.playerId === pid && hwLines(l.homework).length);
    let hwTot = 0, hwDone = 0;
    for (let d = from; d <= end; d = addDays(d, 1)) {
      let best = null;
      src.forEach((l) => { if (l.date > d) return; if (!best || best.date < l.date || (best.date === l.date && (best.createdAt || 0) < (l.createdAt || 0))) best = l; });
      if (!best || addDays(best.date, 6) < d) continue;
      const n = hwLines(best.homework).length, ch = (logs[d] || { checks: {} }).checks;
      hwTot += n;
      for (let i = 0; i < n; i++) if (ch['hw:' + best._id + ':' + i]) hwDone++;
    }
    const inR = (x) => x >= from && x <= to;
    const lessons = data.lessons.filter((l) => l.playerId === pid && inR(l.date)).length;
    const feedback = data.feedback.filter((f) => f.playerId === pid && inR(kstDay(f.at))).length;
    const rounds = data.rounds.filter((r) => r.playerId === pid && inR(r.date)).length;
    return { days, minutes, lessons, feedback, rounds, hwDone, hwTot, hwRate: hwTot ? Math.round(hwDone / hwTot * 100) : null };
  }
  async function overview(env, ME, url) {
    const am = await memberOf(env, ME);
    if (!am) return J({ academy: null });
    const a = am.academy;
    const base = { academy: { id: am.id, name: a.name, owner: am.owner, status: am.member.status, pro: am.pro } };
    const ownerP = await getDoc(env, 'profiles', a.ownerId);
    base.academy.ownerName = ownerP ? ownerP.name : '';
    if (!am.owner) return J(base); // 프로는 소속 정보만. 다른 프로의 선수는 볼 수 없어요
    const members = await membersOf(env, am.id);
    const pros = await prosOf(env, am.id, a);
    const links = (await golfLinksOf(env, pros)).filter((l) => l.status === 'active');
    const playerIds = [...new Set(links.map((l) => l.playerId))];
    const profs = {};
    (await rowsIn(env, 'profiles', 'id', [...members.map((m) => m.id), ...playerIds])).forEach((r) => { profs[r.id] = parse(r); });
    const weeks = Math.max(1, Math.min(12, +(url.searchParams.get('weeks') || 8)));
    const today = kstDay();
    const mon = addDays(today, -((new Date(dms(today)).getUTCDay() + 6) % 7));
    const from = addDays(mon, -7 * (weeks - 1));
    const rows = async (col) => (await rowsIn(env, col, 'player', playerIds)).map((r) => ({ _id: r.id, ...parse(r) }));
    const data = { logs: await rows('logs'), lessons: await rows('lessons'), homework: await rows('homework'), feedback: (await rows('feedback')).filter((f) => pros.includes(f.coachId)), rounds: await rows('rounds') };
    const last = {};
    ['logs', 'lessons', 'rounds'].forEach((c) => data[c].forEach((x) => { last[x.playerId] = Math.max(last[x.playerId] || 0, x.updatedAt || x.createdAt || 0); }));
    const p4 = addDays(today, -27);
    const players = playerIds.map((pid) => ({
      id: pid, name: (profs[pid] && profs[pid].name) || '(이름 없음)', pros: links.filter((l) => l.playerId === pid).map((l) => l.coachId),
      last: last[pid] || null, stats: playerStats(pid, data, p4, today, today),
    }));
    const trend = [];
    for (let w = 0; w < weeks; w++) {
      const s = addDays(from, 7 * w), e = addDays(s, 6);
      if (s > today) break;
      const t = { week: s, days: 0, minutes: 0, lessons: 0, feedback: 0, hwDone: 0, hwTot: 0, active: 0 };
      playerIds.forEach((pid) => { const x = playerStats(pid, data, s, e, today); t.days += x.days; t.minutes += x.minutes; t.lessons += x.lessons; t.feedback += x.feedback; t.hwDone += x.hwDone; t.hwTot += x.hwTot; if (x.days) t.active++; });
      t.hwRate = t.hwTot ? Math.round(t.hwDone / t.hwTot * 100) : null;
      trend.push(t);
    }
    const sub = await subFor(env, 'a_' + am.id);
    return J({
      ...base, code: a.code || null, sub, maxPros: ACADEMY_MAX_PROS, enforce: await billingOn(env),
      plans: Object.values(PLANS).filter((p) => p.kind === 'academy'),
      members: members.map((m) => ({ id: m.id, name: (profs[m.id] && profs[m.id].name) || '(이름 없음)', status: m.status, owner: m.id === a.ownerId, pro: pros.includes(m.id), players: links.filter((l) => l.coachId === m.id).length })),
      players, totalPlayers: playerIds.length, trend, range: { from: p4, to: today },
    });
  }

  /* ----- 로그인·가입 시도 제한 (docs 의 ratelimit 컬렉션) ----- */
  async function rlLocked(env, key) {
    const d = await getDoc(env, 'ratelimit', key);
    return d && d.until && d.until > Date.now() ? Math.ceil((d.until - Date.now()) / 60000) : 0;
  }
  async function rlHit(env, key, max, win) {
    const now = Date.now();
    let d = await getDoc(env, 'ratelimit', key);
    if (!d || now - d.first > win || (d.until && d.until <= now)) d = { n: 0, first: now };
    d.n++;
    if (d.n >= max) d.until = now + win;
    await putDoc(env, 'ratelimit', key, d, {});
  }
  const rlKey = async (kind, v) => kind + '_' + (await sha(kind + ':' + v)).slice(0, 40);
  const ipOf = (req) => req.headers.get('cf-connecting-ip') || 'local';

  /* ----- 관리자 ----- */
  async function adminBilling(env) {
    const all = async (q, ...b) => ((await env.DB.prepare(q).bind(...b).all()).results || []);
    const today = kstDay();
    const users = await all('SELECT id,email,created FROM users');
    const docs = await all("SELECT col,id,data FROM docs WHERE col IN ('profiles','links','subs','academies','amember','verify','payments')");
    const P = {}, S = {}, A = {}, M = {}, V = {}, pays = [], links = [];
    docs.forEach((r) => {
      const d = parse(r);
      if (r.col === 'profiles') P[r.id] = d; else if (r.col === 'subs') S[r.id] = d; else if (r.col === 'academies') A[r.id] = d;
      else if (r.col === 'amember') M[r.id] = d; else if (r.col === 'verify') V[r.id] = d; else if (r.col === 'payments') pays.push({ id: r.id, ...d });
      else if (!r.id.endsWith('__pt')) links.push(d);
    });
    const golf = [];
    for (const l of links) if ((l.sport || fid((P[l.coachId] || {}).field)) === 'golf') golf.push(l);
    const email = {}, created = {};
    users.forEach((u) => { email['u_' + u.id] = u.email; created['u_' + u.id] = u.created; });
    const activeBy = {}, pendingBy = {};
    golf.forEach((l) => { const t = l.status === 'active' ? activeBy : pendingBy; (t[l.coachId] = t[l.coachId] || new Set()).add(l.playerId); });
    const paidOf = (subject) => pays.filter((p) => p.subject === subject);
    const month = today.slice(0, 7);
    // 테스트 결제는 실제 매출에서 빼고, 취소·부분 취소는 취소 금액만큼 빼요
    const net = (p) => (+p.amount || 0) - (p.cancelled ? (p.cancelledAmount != null ? +p.cancelledAmount || 0 : +p.amount || 0) : 0);
    const sumPaid = (L, m) => L.filter((p) => !p.test && (!m || String(p.date).slice(0, 7) === m)).reduce((a, p) => a + net(p), 0);
    // 공급가액·부가세 합계 (취소 반영 후 실제 금액 기준, 테스트 제외)
    const sumVat = (L, m) => L.filter((p) => !p.test && (!m || String(p.date).slice(0, 7) === m)).reduce((a, p) => a + splitVat(net(p)).vatAmount, 0);
    const proOf = (uid) => { const m = M[uid]; return m && m.status === 'active' && A[m.academyId] ? m.academyId : null; };
    // 개인 코치: 코치 기능을 켰거나 선수 연결이 있는 회원 중 아카데미 소속 프로가 아닌 사람
    const coaches = Object.keys(email).filter((uid) => { const p = P[uid] || {}; return (p.coach || (p.coaches && p.coaches.golf) || activeBy[uid] || pendingBy[uid]) && !proOf(uid); }).map((uid) => {
      const sv = subView(S['c_' + uid], today);
      return { subject: 'c_' + uid, id: uid, name: (P[uid] || {}).name || '(프로필 없음)', email: email[uid], created: created[uid], verified: !!(V[uid] && V[uid].verified),
        players: (activeBy[uid] || new Set()).size, pending: (pendingBy[uid] || new Set()).size, sub: sv, paid: sumPaid(paidOf('c_' + uid)) };
    });
    const academies = Object.entries(A).map(([aid, a]) => {
      const mem = Object.entries(M).filter(([, m]) => m.academyId === aid);
      const pros = mem.filter(([, m]) => m.status === 'active').map(([uid]) => uid);
      const set = new Set(); pros.forEach((uid) => (activeBy[uid] || new Set()).forEach((p) => set.add(p)));
      const sv = subView(S['a_' + aid], today);
      return { subject: 'a_' + aid, id: aid, name: a.name, ownerName: (P[a.ownerId] || {}).name || '', ownerEmail: email[a.ownerId] || '', ownerVerified: !!(V[a.ownerId] && V[a.ownerId].verified), created: a.createdAt,
        pros: pros.map((uid) => ({ id: uid, name: (P[uid] || {}).name || '', players: (activeBy[uid] || new Set()).size })), pendingPros: mem.filter(([, m]) => m.status !== 'active').length,
        players: set.size, sub: sv, paid: sumPaid(paidOf('a_' + aid)) };
    });
    const live = (L) => L.filter((x) => x.sub.ok);
    const mrr = (L) => live(L).reduce((a, x) => a + x.sub.monthly, 0);
    const pc = pays.filter((p) => String(p.subject).startsWith('c_')), pa = pays.filter((p) => String(p.subject).startsWith('a_'));
    const names = {}; coaches.forEach((c) => { names[c.subject] = c.name; }); academies.forEach((a) => { names[a.subject] = a.name; });
    return J({
      today, enforce: await billingOn(env), plans: Object.values(PLANS), coaches, academies,
      payments: pays.sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.at || 0) - (a.at || 0)).slice(0, 200).map((p) => ({ ...splitVat(p.amount), ...p, name: names[p.subject] || p.name || '' })),
      totals: {
        coaches: coaches.length, academies: academies.length, academyPros: academies.reduce((a, x) => a + x.pros.length, 0), academyPlayers: academies.reduce((a, x) => a + x.players, 0),
        paidCoaches: live(coaches).length, paidAcademies: live(academies).length,
        expiring: coaches.concat(academies).filter((x) => x.sub.state === 'expiring').length,
        expired: coaches.concat(academies).filter((x) => x.sub.state === 'expired').length,
        requested: coaches.concat(academies).filter((x) => x.sub.requested).length,
        mrrCoach: mrr(coaches), mrrAcademy: mrr(academies), mrr: mrr(coaches) + mrr(academies),
        paidMonthCoach: sumPaid(pc, month), paidMonthAcademy: sumPaid(pa, month), paidMonth: sumPaid(pays, month),
        paidTotalCoach: sumPaid(pc), paidTotalAcademy: sumPaid(pa), paidTotal: sumPaid(pays),
        vatMonth: sumVat(pays, month), supplyMonth: sumPaid(pays, month) - sumVat(pays, month), vatTotal: sumVat(pays), supplyTotal: sumPaid(pays) - sumVat(pays),
      },
    });
  }
  async function subjectOk(env, subject) {
    if (/^c_u_[a-z0-9]{4,40}$/.test(subject)) return !!(await getDoc(env, 'profiles', subject.slice(2))) && 'coach';
    if (/^a_a[a-z0-9]{4,40}$/.test(subject)) return !!(await getDoc(env, 'academies', subject.slice(2))) && 'academy';
    return false;
  }
  async function adminSub(env, admin, b) {
    const subject = str(b.subject, 60), kind = await subjectOk(env, subject);
    if (!kind) return fail('대상을 찾지 못했어요.', 404);
    const cur = (await getDoc(env, 'subs', subject)) || { subject, status: 'none', history: [] };
    const today = kstDay(), act = b.action;
    const meta = subject.startsWith('c_') ? { owner: subject.slice(2) } : { coach: subject.slice(2) };
    const log = (what) => { cur.history = [...(cur.history || []).slice(-49), { what, plan: cur.plan || null, start: cur.start || null, end: cur.end || null, at: Date.now(), by: admin.email }]; };
    if (act === 'reject') { cur.requested = null; log('reject'); }
    else if (act === 'suspend') { cur.status = 'suspended'; log('suspend'); }
    else if (act === 'resume') { cur.status = 'active'; log('resume'); }
    else if (act === 'approve' || act === 'set') {
      const plan = PLANS[b.plan || (cur.requested && cur.requested.plan)];
      if (!plan || plan.kind !== kind) return fail(kind === 'coach' ? '개인 코치 요금제를 골라 주세요.' : '아카데미 요금제를 골라 주세요.');
      let start = b.start, end = b.end;
      if (act === 'approve' && !isDate(start)) ({ start, end } = extend(cur, plan, today)); // 남은 기간이 있으면 시작일은 두고 만료일만 연장
      if (!isDate(start)) return fail('시작일을 확인해 주세요.');
      if (!isDate(end)) end = planEnd(start, plan.months);
      if (end < start) return fail('만료일이 시작일보다 빨라요.');
      Object.assign(cur, { plan: plan.id, start, end, status: 'active' });
      if (act === 'approve') cur.requested = null;
      log(act);
    } else return fail('지원하지 않는 작업이에요.');
    cur.updatedAt = Date.now();
    await putDoc(env, 'subs', subject, cur, meta);
    return J({ ok: true, sub: subView(cur, today) });
  }
  async function adminPayment(env, admin, b) {
    if (b.del) { const id = str(b.id, 40); if (!/^pay[a-z0-9]+$/.test(id)) return fail('잘못된 기록이에요.'); await delDoc(env, 'payments', id); return J({ ok: true }); }
    const subject = str(b.subject, 60);
    if (!(await subjectOk(env, subject))) return fail('대상을 찾지 못했어요.', 404);
    const amount = Math.round(+b.amount || 0);
    if (!(amount > 0 && amount <= 100000000)) return fail('금액을 확인해 주세요.');
    const date = isDate(b.date) ? b.date : kstDay();
    const sub = await getDoc(env, 'subs', subject);
    const id = 'pay' + rand(6);
    // 결제(입금) 기록은 탈퇴해도 남도록 owner 를 비워 둬요 (전자상거래법 보관 의무 검토 필요)
    await putDoc(env, 'payments', id, { subject, amount, ...splitVat(amount), date, plan: (sub && sub.plan) || null, method: ['transfer', 'card', 'cash', 'other'].includes(b.method) ? b.method : 'transfer', memo: str(b.memo, 200), at: Date.now(), by: admin.email }, {});
    return J({ ok: true, id });
  }
  // 환불 계산·기록 (대표 승인 기준, refundQuote). 실제 카드 취소는 하지 않아요:
  //   포트원 결제 → 계산 근거만 저장, 취소는 포트원 콘솔에서 (웹훅으로 취소 금액 자동 반영)
  //   직접 입금 기록(계좌이체 등) → 대표가 직접 돌려준 뒤 환불 금액을 기록 (매출·부가세 합계에서 빠짐)
  async function adminRefund(env, admin, b) {
    const id = str(b.id, 40);
    if (!/^pay[a-z0-9]+$/.test(id)) return fail('잘못된 기록이에요.');
    const p = await getDoc(env, 'payments', id);
    if (!p) return fail('결제 기록을 찾지 못했어요.', 404);
    if (p.cancelled) return fail('이미 취소·환불된 결제예요.');
    const plan = PLANS[p.plan];
    const per = p.period || (plan && isDate(p.date) ? { start: p.date, end: planEnd(p.date, plan.months) } : {});
    const start = isDate(b.start) ? b.start : per.start, end = isDate(b.end) ? b.end : per.end;
    const q = refundQuote({ amount: p.amount, reason: b.reason, paidDate: p.date, start, end, requestDate: isDate(b.requestDate) ? b.requestDate : kstDay(), used: b.used !== false });
    if (q.error) return fail(q.error);
    if (!b.record) return J({ ok: true, quote: q, period: per.start ? per : null, method: p.method || null });
    let refund = q.refund;
    if (refund == null) { // 법정 청약철회·7일 이내 사용: 대표가 확인한 금액을 직접 입력
      refund = Math.round(+b.amount);
      if (!(Number.isFinite(refund) && refund > 0 && refund <= p.amount)) return fail('환불 금액을 입력해 주세요 (결제 금액 이하).');
    }
    if (!(refund > 0)) return fail('환불할 금액이 없어요.');
    const calc = { mode: q.mode, reason: q.reason, requestDate: q.requestDate, start: q.start, end: q.end, totalDays: q.totalDays, usedDays: q.usedDays, usedAmount: q.usedAmount, penalty: q.penalty,
      refund, ...refundVat(p.amount, refund), manual: q.refund == null, memo: str(b.memo, 200), at: Date.now(), by: admin.email };
    if (p.method === 'portone') {
      await putDoc(env, 'payments', id, { ...p, refundCalc: calc }, {});
      return J({ ok: true, quote: q, recorded: 'calc', refund: calc, msg: '계산 근거를 저장했어요. 실제 취소는 포트원 콘솔에서 해 주세요.' });
    }
    await putDoc(env, 'payments', id, { ...p, refundCalc: calc, cancelled: refund === p.amount ? 'REFUNDED' : 'PARTIAL_REFUNDED', cancelledAmount: refund, cancelledAt: Date.now() }, {});
    return J({ ok: true, quote: q, recorded: 'refund', refund: calc });
  }
  async function adminEnforce(env, admin, b) {
    await putDoc(env, 'sys', 'billing', { enforce: !!b.on, at: Date.now(), by: admin.email }, {});
    return J({ ok: true, enforce: !!b.on });
  }
  async function adminVerify(env, admin, b) {
    const id = str(b.id, 60);
    if (!(await getDoc(env, 'profiles', id))) return fail('회원을 찾지 못했어요.', 404);
    if (b.verified) await putDoc(env, 'verify', id, { verified: true, how: 'admin', at: Date.now(), by: admin.email }, { owner: id });
    else await delDoc(env, 'verify', id);
    return J({ ok: true });
  }

  /* ----- 관리자: 무료 체험 설정 · 회원별 연장 · 목록 ----- */
  async function trialList(env) {
    const rows = (await env.DB.prepare("SELECT id,data FROM docs WHERE col='trials' AND id NOT LIKE 'u!_%' ESCAPE '!'").all()).results || [];
    const today = kstDay(), out = [];
    for (const r of rows) {
      const t = parse(r);
      let name = '', email = '';
      if (r.id.startsWith('a_')) { const a = await getDoc(env, 'academies', r.id.slice(2)); name = a ? a.name : '(닫힌 아카데미)'; }
      else { const p = await getDoc(env, 'profiles', r.id.slice(2)); name = p ? p.name : '(탈퇴 회원)'; }
      const u = t.by ? await env.DB.prepare('SELECT email FROM users WHERE id=?').bind(String(t.by).slice(2)).first() : null;
      email = u ? u.email : '';
      const sub = subView(await getDoc(env, 'subs', r.id), today);
      out.push({ subject: r.id, kind: t.kind, name, email, startedAt: t.startedAt, ...trialView(t, today), paid: sub.ok || sub.state === 'scheduled', paidState: sub.state, history: (t.history || []).slice(-20) });
    }
    return out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  }
  async function adminTrial(env, admin, b, m) {
    const cur = trialCfg(await getDoc(env, 'sys', 'trial'));
    if (m === 'GET') return J({ cfg: cur, defaults: TRIAL_DEFAULT, maxDays: TRIAL_MAX_DAYS, maxExtend: TRIAL_MAX_EXTEND, today: kstDay(), trials: await trialList(env) });
    if (b.action === 'config') {
      // 바뀐 설정은 이후에 체험을 시작하는 회원부터 적용돼요. 이미 시작한 체험 기록은 건드리지 않아요
      const raw = (await getDoc(env, 'sys', 'trial')) || {};
      const next = trialCfg({ ...cur, ...pick(b, ['enabled', 'days', 'players', 'pros', 'existing']), targets: b.targets || cur.targets, features: b.features || cur.features });
      if (next.enabled && !cur.launchedAt) next.launchedAt = Date.now();
      else next.launchedAt = cur.launchedAt;
      next.updatedAt = Date.now(); next.updatedBy = admin.email;
      const { updatedAt, updatedBy, ...snap } = next;
      await putDoc(env, 'sys', 'trial', { ...next, history: [...(raw.history || []).slice(-49), { ...snap, at: next.updatedAt, by: admin.email }] }, {});
      return J({ ok: true, cfg: next });
    }
    if (b.action === 'extend') {
      const subject = str(b.subject, 60);
      const t = await getDoc(env, 'trials', subject);
      if (!t || subject.startsWith('u_')) return fail('체험 기록을 찾지 못했어요.', 404);
      const days = Math.floor(+b.days);
      if (!(days >= 1 && days <= TRIAL_MAX_EXTEND)) return fail('연장 일수는 1~' + TRIAL_MAX_EXTEND + '일 사이로 적어 주세요. (체험 기간 단축은 할 수 없어요)');
      const today = kstDay();
      // 이미 끝난 체험은 오늘부터 다시 이어지게, 진행 중이면 만료일 다음 날부터 늘려요. 줄이는 방법은 없어요
      const base = t.end >= today ? t.end : addDays(today, -1);
      const end = addDays(base, days);
      const next = { ...t, end, history: [...(t.history || []).slice(-49), { what: 'extend', days, from: t.end, end, memo: str(b.memo, 200), at: Date.now(), by: admin.email }] };
      const n = await guardedUpdate(env, 'trials', subject, next, { owner: t.by || null, coach: subject.startsWith('a_') ? subject.slice(2) : null }, "json_extract(data,'$.end')=?", [t.end]);
      if (!n) return fail('다른 변경과 겹쳤어요. 새로고침 후 다시 시도해 주세요.', 409);
      return J({ ok: true, trial: trialView(next, today) });
    }
    return fail('지원하지 않는 작업이에요.');
  }
  const pick = (o, keys) => { const r = {}; keys.forEach((k) => { if (o[k] !== undefined) r[k] = o[k]; }); return r; };

  /* ----- 관리자: 성장 지표 ----- */
  // month(YYYY-MM) 기준 월간, 그 해 연간, 전체. 테스트 결제 제외, 취소 금액 반영
  async function adminGrowth(env, url) {
    const all = async (q, ...b) => ((await env.DB.prepare(q).bind(...b).all()).results || []);
    const today = kstDay();
    const qm = url && url.searchParams.get('month');
    const month = /^\d{4}-\d{2}$/.test(qm || '') ? qm : today.slice(0, 7), year = month.slice(0, 4);
    const inM = (t) => t != null && kstDay(t).slice(0, 7) === month, inY = (t) => t != null && kstDay(t).slice(0, 4) === year;
    const users = await all('SELECT id,created FROM users');
    // 종목 구분: 회원의 주 종목(가입한 앱, 프로필 field) 기준. 골프·PT를 같이 쓰면 주 종목 하나로만 셉니다 (합계 = 골프 + PT)
    const sportOf = {};
    (await all("SELECT id,data FROM docs WHERE col='profiles'")).forEach((r) => { const f = (parse(r) || {}).field; sportOf[r.id] = ((typeof f === 'string' ? f : f && f.id) || 'golf') === 'pt' ? 'pt' : 'golf'; });
    const userSport = (uid) => sportOf[uid] || 'golf';
    // 체험·결제 대상(c_<회원> 개인 코치, a_<아카데미> 아카데미=골프)의 종목
    const subjSport = (subj) => (String(subj || '').startsWith('c_') ? userSport(String(subj).slice(2)) : 'golf');
    const pays = (await all("SELECT data FROM docs WHERE col='payments'")).map(parse).filter((p) => !p.test);
    const net = (p) => (+p.amount || 0) - (p.cancelled ? (p.cancelledAmount != null ? +p.cancelledAmount || 0 : +p.amount || 0) : 0);
    const rev = (f, sp) => pays.filter((p) => f(String(p.date || '')) && (!sp || subjSport(p.subject) === sp)).reduce((a, p) => a + net(p), 0);
    const subs = {}; (await all("SELECT id,data FROM docs WHERE col='subs'")).forEach((r) => { subs[r.id] = parse(r); });
    const trials = (await all("SELECT id,data FROM docs WHERE col='trials' AND id NOT LIKE 'u!_%' ESCAPE '!'")).map((r) => ({ subject: r.id, ...parse(r) }));
    // 체험 후 유료 전환: 체험 시작 이후 그 대상의 실제 결제(테스트 제외)나 관리자 승인 유료 구독이 생긴 경우
    const convAt = (t) => {
      const ps = pays.filter((p) => p.subject === t.subject && net(p) > 0 && (p.at || Date.parse(p.date)) >= t.startedAt).map((p) => p.at || Date.parse(p.date));
      const hs = ((subs[t.subject] || {}).history || []).filter((h) => (h.what === 'approve' || h.what === 'set') && h.at >= t.startedAt).map((h) => h.at);
      const xs = ps.concat(hs);
      return xs.length ? Math.min(...xs) : null;
    };
    const tv = trials.map((t) => ({ ...t, view: trialView(t, today), conv: convAt(t) }));
    const endDay = (t) => t.view.end, ended = (t) => t.view.state === 'ended';
    const finished = tv.filter((t) => ended(t) || t.conv);
    const converted = tv.filter((t) => t.conv);
    const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
    // 체험 중 활동: 체험 기간 안에 승인된 선수 연결, 쓰인 레슨·피드백
    const coachesOf = async (t) => t.subject.startsWith('a_') ? (await all("SELECT id FROM docs WHERE col='amember' AND coach=? AND json_extract(data,'$.status')='active'", t.subject.slice(2))).map((r) => r.id) : [t.subject.slice(2)];
    const during = [];
    let dPlayers = 0, dLessons = 0, dFeedback = 0, dPt = 0;
    for (const t of tv) {
      const cs = await coachesOf(t);
      const from = Date.parse(t.view.start + 'T00:00:00+09:00'), to = Date.parse(addDays(t.view.end, 1) + 'T00:00:00+09:00');
      let pl = 0, le = 0, fb = 0, pr = 0;
      if (cs.length) {
        const ph = cs.map(() => '?').join(',');
        // 선수 등록: 골프 선수와 PT 회원 모두 (같은 사람은 한 번)
        pl = ((await env.DB.prepare(`SELECT COUNT(DISTINCT player) AS n FROM docs WHERE col='links' AND coach IN (${ph}) AND json_extract(data,'$.approvedAt')>=? AND json_extract(data,'$.approvedAt')<?`).bind(...cs, from, to).first()) || {}).n || 0;
        le = ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM docs WHERE col='lessons' AND coach IN (${ph}) AND json_extract(data,'$.createdAt')>=? AND json_extract(data,'$.createdAt')<?`).bind(...cs, from, to).first()) || {}).n || 0;
        fb = ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM docs WHERE col='feedback' AND coach IN (${ph}) AND json_extract(data,'$.createdAt')>=? AND json_extract(data,'$.createdAt')<?`).bind(...cs, from, to).first()) || {}).n || 0;
        // PT 트레이너가 쓴 기록(수업·일정·피드백·회원권·인바디)
        pr = ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM docs WHERE col='ptdocs' AND coach IN (${ph}) AND json_extract(data,'$.createdAt')>=? AND json_extract(data,'$.createdAt')<?`).bind(...cs, from, to).first()) || {}).n || 0;
      }
      dPlayers += pl; dLessons += le; dFeedback += fb; dPt += pr;
      during.push({ subject: t.subject, kind: t.kind, sport: subjSport(t.subject), start: t.view.start, end: t.view.end, state: t.view.state, converted: !!t.conv, players: pl, lessons: le, feedback: fb, ptRecords: pr });
    }
    // 활동 회원: 최근 30일 안에 기록을 쓴 코치·선수 (근사값: 코치는 피드백·숙제·레슨·일정, 선수는 연습일지·레슨·라운드)
    const since = Date.now() - 30 * 864e5;
    // 쓴 사람만 셈: 선수가 쓴 레슨은 선수 활동, 코치가 쓴 레슨은 코치 활동 (상대방을 활동으로 세지 않음)
    const ids = async (q) => new Set((await all(q, since)).map((r) => r.u).filter(Boolean));
    const gCoach = await ids("SELECT DISTINCT coach AS u FROM docs WHERE (col IN ('feedback','homework','gclass') OR (col='lessons' AND json_extract(data,'$.author')='coach')) AND coach LIKE 'u!_%' ESCAPE '!' AND updated>=?");
    const gPlayer = await ids("SELECT DISTINCT player AS u FROM docs WHERE (col IN ('logs','rounds') OR (col='lessons' AND COALESCE(json_extract(data,'$.author'),'player')='player')) AND player LIKE 'u!_%' ESCAPE '!' AND updated>=?");
    // PT: 트레이너가 회원에게 쓴 기록(coach 칸)과 트레이너 자신의 운동(cex), 회원이 직접 쓴 기록(쓴 사람 = 회원)
    const pTrainer = await ids("SELECT DISTINCT COALESCE(coach, owner) AS u FROM docs WHERE col='ptdocs' AND (coach LIKE 'u!_%' ESCAPE '!' OR json_extract(data,'$.kind')='cex') AND updated>=?");
    const pMember = await ids("SELECT DISTINCT player AS u FROM docs WHERE col='ptdocs' AND player LIKE 'u!_%' ESCAPE '!' AND json_extract(data,'$.author')=player AND updated>=?");
    const uni = (...xs) => new Set(xs.flatMap((x) => [...x])).size;
    const activeCoaches = uni(gCoach, pTrainer), activePlayers = uni(gPlayer, pMember);
    const block = (f, sp) => {
      const us = (u) => !sp || userSport('u_' + u.id) === sp, ts = (t) => !sp || subjSport(t.subject) === sp;
      return {
        signups: users.filter((u) => us(u) && f(u.created)).length,
        trialStarts: tv.filter((t) => ts(t) && f(t.startedAt)).length,
        trialEnds: tv.filter((t) => ts(t) && ended(t) && f(Date.parse(endDay(t) + 'T12:00:00+09:00'))).length,
        conversions: converted.filter((t) => ts(t) && f(t.conv)).length,
      };
    };
    const M = block(inM), Y = block(inY), T = block(() => true);
    // 종목별(골프·PT): 가입·체험·전환·매출은 주 종목 기준, 활동은 그 종목에 기록을 쓴 사람 기준 (두 종목 모두 활동하면 양쪽에 셈. 합계는 중복 제외)
    const bySport = {};
    for (const sp of ['golf', 'pt']) {
      const fin = finished.filter((t) => subjSport(t.subject) === sp), cv = converted.filter((t) => subjSport(t.subject) === sp);
      bySport[sp] = {
        month_: { ...block(inM, sp), revenue: rev((d) => d.slice(0, 7) === month, sp) },
        year_: { ...block(inY, sp), revenue: rev((d) => d.slice(0, 4) === year, sp) },
        total: { ...block(() => true, sp), revenue: rev(() => true, sp), users: users.filter((u) => userSport('u_' + u.id) === sp).length },
        trialNow: tv.filter((t) => subjSport(t.subject) === sp && t.view.state === 'active' && !t.conv).length,
        conversionRate: rate(cv.length, fin.length), finished: fin.length, converted: cv.length,
        activeCoaches: (sp === 'golf' ? gCoach : pTrainer).size, activePlayers: (sp === 'golf' ? gPlayer : pMember).size,
      };
    }
    return J({
      today, month, year,
      month_: { ...M, revenue: rev((d) => d.slice(0, 7) === month) },
      year_: { ...Y, revenue: rev((d) => d.slice(0, 4) === year) },
      total: { ...T, revenue: rev(() => true), users: users.length },
      trialNow: tv.filter((t) => t.view.state === 'active' && !t.conv).length,
      conversionRate: rate(converted.length, finished.length), finished: finished.length, converted: converted.length,
      activeCoaches, activePlayers, bySport,
      duringTrial: { players: dPlayers, lessons: dLessons, feedback: dFeedback, ptRecords: dPt, list: during.sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 200) },
      notes: ['전환율 = 유료 전환 ÷ (체험이 끝났거나 전환한 체험)', '활동 회원은 최근 30일 기록 기준 근사값(골프: 피드백·숙제·레슨·일정·연습일지·라운드, PT: 수업·일정·피드백·회원권·인바디·운동·식단·통증 기록). 합계는 같은 사람을 한 번만 셈', '종목은 회원의 주 종목(가입한 앱) 기준, 아카데미는 골프', '매출은 결제일 기준, 테스트 결제 제외, 취소 금액 차감(부가세 포함)'],
    });
  }

  /* ----- 매일 알림: 만료 7일·1일 전, 만료일, 만료 다음 날 (무료 웹 푸시) ----- */
  async function expiryReminders(env, pushTo) {
    const today = kstDay();
    const rows = (await env.DB.prepare("SELECT id,data FROM docs WHERE col='subs'").all()).results || [];
    let sent = 0;
    for (const r of rows) {
      const s = parse(r);
      if (s.status !== 'active' || !isDate(s.end)) continue;
      const left = dayDiff(today, s.end);
      if (![7, 1, 0, -1].includes(left)) continue;
      let to = r.id.slice(2);
      if (r.id.startsWith('a_')) { const a = await getDoc(env, 'academies', to); if (!a) continue; to = a.ownerId; }
      const title = left < 0 ? 'FeedUp 요금제 기간이 끝났어요' : left === 0 ? 'FeedUp 요금제가 오늘 끝나요' : 'FeedUp 요금제가 ' + left + '일 뒤 끝나요';
      sent += await pushTo(env, to, { title, body: '만료일 ' + s.end + ' · 연장은 내 정보 → 요금제에서 신청해 주세요.', url: '/', tag: 'sub-' + r.id + '-' + left,
        en: { title: left < 0 ? 'Your FeedUp plan has ended' : left === 0 ? 'Your FeedUp plan ends today' : 'Your FeedUp plan ends in ' + left + ' day(s)', body: 'Ends ' + s.end + ' · Renew in My page → Plan.' } });
    }
    // 무료 체험 종료 7·3·1일 전 (유료 이용 중이면 보내지 않아요). 자동 결제·자동 전환은 없다는 안내를 같이 보내요
    const trs = (await env.DB.prepare("SELECT id,data FROM docs WHERE col='trials' AND id NOT LIKE 'u!_%' ESCAPE '!'").all()).results || [];
    for (const r of trs) {
      const t = trialView(parse(r), today);
      if (!t || !t.ok || !TRIAL_NOTICE_DAYS.includes(t.daysLeft)) continue;
      if (subView(await getDoc(env, 'subs', r.id), today).ok) continue;
      let to = r.id.slice(2);
      if (r.id.startsWith('a_')) { const a = await getDoc(env, 'academies', to); if (!a) continue; to = a.ownerId; }
      sent += await pushTo(env, to, { title: 'FeedUp 무료 체험이 ' + t.daysLeft + '일 뒤 끝나요', body: '종료일 ' + t.end + ' · 자동 결제는 없어요. 계속 쓰려면 내 정보 → 요금제에서 선택해 주세요. 기록은 그대로 남아요.', url: '/', tag: 'trial-' + r.id + '-' + t.daysLeft,
        en: { title: 'Your FeedUp free trial ends in ' + t.daysLeft + ' day(s)', body: 'Ends ' + t.end + ' · No automatic payment. Choose a plan in My page → Plan. Your records stay.' } });
    }
    // 오래된 로그인 제한 기록 정리
    await env.DB.prepare("DELETE FROM docs WHERE col='ratelimit' AND updated<?").bind(Date.now() - 2 * 864e5).run();
    return sent;
  }

  return {
    billingOn, memberOf, entitlement, canAddPlayer, approveLink, coachWriteOk, academyDup, PAY_MSG, billingState, requestPlan, planSubject,
    create, join, manage, transfer, overview, rlLocked, rlHit, rlKey, ipOf,
    adminBilling, adminSub, adminPayment, adminRefund, adminEnforce, adminVerify, expiryReminders,
    trialState, trialPublic, startTrial, adminTrial, adminGrowth, subFor,
  };
}
