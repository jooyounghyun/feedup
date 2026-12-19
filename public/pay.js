// FeedUp 결제창 (포트원 V2). 금액·주문은 서버가 정하고, 결제 후 서버가 포트원에서 직접 확인해 구독을 연장해요.
(function () {
  const SDK = 'https://cdn.portone.io/v2/browser-sdk.js';
  async function api(path, body) {
    const r = await fetch('/api' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('오류 ' + r.status));
    return j;
  }
  let sdk = null;
  function loadSdk() {
    if (window.PortOne) return Promise.resolve();
    return sdk || (sdk = new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = SDK; s.onload = ok;
      s.onerror = () => { sdk = null; no(new Error('결제창을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.')); };
      document.head.appendChild(s);
    }));
  }
  let cfg = null;
  async function config() { if (!cfg) { try { cfg = await api('/pay/config'); } catch { cfg = { enabled: false }; } } return cfg; }
  async function done(paymentId) {
    // 웹훅이 먼저 처리했을 수도 있어서, 잠깐 기다리며 몇 번 확인해요
    let last;
    for (let i = 0; i < 4; i++) {
      try { const r = await api('/pay/complete', { paymentId }); if (r.state === 'paid') return r; last = r; }
      catch (e) { last = e; if (!/잠시/.test(e.message)) throw e; }
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (last instanceof Error) throw last;
    throw new Error('결제 확인이 늦어지고 있어요. 잠시 뒤 새로고침해 주세요.');
  }
  // 결제 시작. 성공하면 서버 응답(구독 정보) 반환, 사용자가 닫으면 null
  async function start(plan) {
    // KG이니시스 결제창에 넘길 휴대전화번호 (서버에 저장하지 않아요)
    const phone = window.prompt('결제에 필요한 휴대전화번호를 입력해 주세요. (예: 01012345678)\n결제대행사(KG이니시스)에만 전달되고 FeedUp에는 저장되지 않아요.', '');
    if (phone === null) return null;
    const o = await api('/pay/prepare', { plan, phone, agree: true }); // 직전 확인 창(결제 전 안내)에서 '결제'를 눌렀을 때만 여기까지 와요
    await loadSdk();
    const back = location.origin + location.pathname + '?paydone=1';
    const res = await window.PortOne.requestPayment({
      storeId: o.storeId, channelKey: o.channelKey, paymentId: o.paymentId, orderName: o.orderName,
      totalAmount: o.totalAmount, vatAmount: o.vatAmount, currency: o.currency, payMethod: o.payMethod, customer: o.customer, redirectUrl: back,
    });
    if (!res) return null;
    if (res.code !== undefined && res.code !== null) { if (/CANCEL/i.test(String(res.code)) || /취소/.test(res.message || '')) return null; throw new Error(res.message || '결제가 완료되지 않았어요.'); }
    return done(o.paymentId);
  }
  // 모바일: 결제 후 redirectUrl 로 돌아왔을 때 이어서 확인
  async function resume() {
    const q = new URLSearchParams(location.search);
    if (!q.get('paydone') || !q.get('paymentId')) return null;
    history.replaceState(null, '', location.pathname);
    if (q.get('code')) return { error: q.get('message') || '결제가 완료되지 않았어요.' };
    try { return await done(q.get('paymentId')); } catch (e) { return { error: e.message }; }
  }
  window.FeedupPay = { config, start, resume };
})();
