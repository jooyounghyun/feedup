// FeedUp Worker 진입점: /api/* 는 서버 로직, /pt 는 PT 앱(골프와 같은 계정 시스템, 기록은 따로), 나머지는 public 폴더의 화면 파일
import { onRequest, scheduledReminders } from './api.js';
import PT_PAGE from './pt.html';
import { fillBiz } from './biz.js';

// 사업자·고객센터 정보가 들어가는 화면 (wrangler.jsonc 의 assets.run_worker_first 와 같게 유지)
const BIZ_PAGES = new Set(['/', '/index.html', '/about', '/about.html', '/terms', '/terms.html']);

const PAGE = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex, nofollow' };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const path = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
      return onRequest({ request, env, params: { path } });
    }
    if (url.pathname === '/pt' || url.pathname === '/pt/') {
      return new Response(PT_PAGE, { headers: PAGE });
    }
    if (BIZ_PAGES.has(url.pathname) && (request.method === 'GET' || request.method === 'HEAD')) {
      // 조건부 요청 헤더 없이 원본을 받아, 관리자가 바꾼 연락처가 브라우저 저장본에 가려지지 않게 해요
      const res = await env.ASSETS.fetch(new Request(url.toString(), { method: request.method }));
      if (res.ok && (res.headers.get('content-type') || '').startsWith('text/html')) return fillBiz(res, env);
      return res;
    }
    return env.ASSETS.fetch(request);
  },
  // 매일 05:00 UTC(한국 오후 2시): 내일 레슨·PT 수업 알림 (wrangler.jsonc 의 triggers.crons)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduledReminders(env));
  },
};
