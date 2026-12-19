#!/usr/bin/env node
// 약관 정식 시행 준비: 실제 운영 배포일을 시행일로 넣고 초안 표시를 없애고 약관 버전을 올려요.
// 대표 승인 후, 운영 배포 직전에 개발 브랜치에서 한 번만 실행합니다 (이 스크립트는 파일만 바꾸고 배포·DB 변경은 하지 않아요).
//
//   node tools/finalize-terms.mjs --date 2026-12-22            # 바꿀 내용만 보여 줌 (기본: 미리 보기)
//   node tools/finalize-terms.mjs --date 2026-12-22 --write    # 실제로 파일을 고침
//   (--version 2026-12-22 로 약관 버전 문자열을 따로 정할 수 있어요. 기본값은 날짜)
//
// 바뀌는 것
//   public/terms.html : 부칙 3곳 "[2026년 ○월 ○일]" → "YYYY년 M월 D일", 맨 위 "정식 시행 전 초안" 안내 → 시행일 안내
//   src/api.js, public/index.html, src/pt.html : TERMS_VERSION → 새 버전
// 약관 버전이 바뀌면 기존 회원은 다음 접속 때 동의 화면을 다시 보고 동의해야 이용할 수 있어요(이전 동의는 history 에 남음).
// 보호자 동의가 확인된 만 14세 미만 회원은 재동의해도 이용이 막히지 않고 '새 버전 보호자 재확인 필요'로만 표시돼요.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const date = arg('--date'), write = process.argv.includes('--write');
if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || Number.isNaN(Date.parse(date + 'T00:00:00Z'))) {
  console.error('사용법: node tools/finalize-terms.mjs --date YYYY-MM-DD [--version 문자열] [--write]');
  process.exit(2);
}
const version = arg('--version') || date;
if (!/^[0-9A-Za-z._-]{4,30}$/.test(version) || /draft/i.test(version)) { console.error('버전 문자열이 올바르지 않아요: ' + version); process.exit(2); }
const [y, m, d] = date.split('-').map(Number);
const ko = `${y}년 ${m}월 ${d}일`;

const PLACE = '[2026년 ○월 ○일]';
const DRAFT_RE = /<div class="draft">정식 시행 전 초안입니다\.[^<]*(<a [^>]*>[^<]*<\/a>)[^<]*<\/div>/;
const VER_RE = /(const TERMS_VERSION ?= ?')([^']+)(')/;

const changes = [];
function edit(rel, fn) {
  const p = ROOT + rel, before = readFileSync(p, 'utf8'), after = fn(before);
  if (after === before) throw new Error(rel + ': 바뀐 내용이 없어요 (이미 정식 시행 처리됐거나 문구가 달라졌어요)');
  changes.push([rel, p, after]);
}
edit('public/terms.html', (s) => {
  const n = s.split(PLACE).length - 1;
  if (n !== 3) throw new Error('public/terms.html: 시행일 자리 ' + PLACE + ' 가 3곳이 아니에요 (' + n + '곳)');
  if (!DRAFT_RE.test(s)) throw new Error('public/terms.html: 초안 안내 문구를 찾지 못했어요');
  s = s.split(PLACE).join(ko);
  s = s.replace(DRAFT_RE, (_, link) => `<div class="draft">${ko}부터 시행합니다. 요금과 이용권 내용은 ${link}에서 볼 수 있습니다.</div>`);
  if (/초안|○/.test(s)) throw new Error('public/terms.html: 아직 "초안" 또는 "○" 표시가 남아 있어요');
  return s;
});
for (const rel of ['src/api.js', 'public/index.html', 'src/pt.html']) {
  edit(rel, (s) => {
    const mm = s.match(VER_RE);
    if (!mm) throw new Error(rel + ': TERMS_VERSION 을 찾지 못했어요');
    if (mm[2] === version) throw new Error(rel + ': 이미 버전이 ' + version + ' 이에요');
    console.log(`${rel}: TERMS_VERSION ${mm[2]} → ${version}`);
    return s.replace(VER_RE, `$1${version}$3`);
  });
}
console.log(`public/terms.html: 시행일 3곳 → ${ko}, 초안 안내 제거`);
if (!write) { console.log('\n미리 보기만 했어요. 실제로 고치려면 --write 를 붙여 주세요.'); process.exit(0); }
for (const [rel, p, after] of changes) writeFileSync(p, after);
console.log('\n고쳤어요. 이어서: bash tests/run.sh → 커밋 → (대표 승인 후) 배포');
