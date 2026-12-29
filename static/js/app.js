const API = '';
    let selectedAlias = null;
    let detailHours = 1;
    let charts = {};
    let refreshTimer = 30;
    let countdownInterval;
    let detailRefreshCounter = 0;   // กราฟในหน้า detail รีเฟรชทุก 60 วิ (ประหยัด bandwidth)
    let latestAccountsCache = {}; // เก็บข้อมูล latest แต่ละ account
    let currentTab = 'overview';

    // ===== ETag cache (ประหยัด bandwidth: server ตอบ 304 ไม่มี body เมื่อข้อมูลไม่เปลี่ยน) =====
    const _etagStore = new Map();   // url -> { etag, data }
    async function fetchJSON(url){
      const hit = _etagStore.get(url);
      const headers = {};
      if(hit && hit.etag) headers['If-None-Match'] = hit.etag;
      let res;
      try {
        res = await fetch(url, { headers });
      } catch(e){
        if(hit) return hit.data;   // เน็ตหลุด → ใช้ค่าเดิม
        throw e;
      }
      if(res.status === 304 && hit) return hit.data;
      if(!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const etag = (res.headers && res.headers.get) ? res.headers.get('ETag') : null;
      if(etag) _etagStore.set(url, { etag, data });
      return data;
    }

    // === แยกบัญชีจริง / ทดลอง ===
    const MODES = ['real','demo','all'];
    let acctMode = (localStorage.getItem('acctMode') || 'real');
    if(!MODES.includes(acctMode)) acctMode = 'real';

    function apiQs(){
      return acctMode === 'all' ? '' : ('?mode=' + encodeURIComponent(acctMode));
    }

    function updateModeButtons(){
      document.querySelectorAll('.mode-btn').forEach(b=>{
        b.classList.toggle('active', b.dataset.mode === acctMode);
      });
      const lbl = $('mode-label');
      if(lbl) lbl.textContent = acctMode === 'real' ? 'บัญชีจริง' : (acctMode === 'demo' ? 'บัญชีทดลอง' : 'ทุกบัญชี');
    }

    function setAcctMode(m){
      if(!MODES.includes(m)) return;
      acctMode = m;
      localStorage.setItem('acctMode', m);
      updateModeButtons();
      applyModeBg();
      selectedAlias = null;
      const dp = $('detail-panel'); if(dp) dp.style.display = 'none';
      latestAccountsCache = {};
      if(window.onTabLoaded) window.onTabLoaded(currentTab || 'overview');
    }

    // === สีพื้นหลังแยกตามโหมด (จริง / ทดลอง / ทั้งหมด) ===
    const MODE_BG_KEY = 'acctModeBg';
    const MODE_BG_DEFAULT = { real: '#08160f', demo: '#171207', all: '#0a0e1a' };
    let modeBg = (function(){
      try { return Object.assign({}, MODE_BG_DEFAULT, JSON.parse(localStorage.getItem(MODE_BG_KEY) || '{}')); }
      catch(e) { return Object.assign({}, MODE_BG_DEFAULT); }
    })();

    function applyModeBg(){
      const c = modeBg[acctMode] || MODE_BG_DEFAULT[acctMode];
      document.documentElement.style.setProperty('--bg-mode', c);
    }

    function previewModeBg(mode, color){
      modeBg[mode] = color;
      const hex = $('bghex-' + mode);
      if(hex) hex.textContent = color.toUpperCase();
      if(mode === acctMode) applyModeBg();
    }

    function saveModeBg(){
      ['real','demo','all'].forEach(function(m){
        const el = $('bgc-' + m);
        if(el && el.value) modeBg[m] = el.value;
      });
      localStorage.setItem(MODE_BG_KEY, JSON.stringify(modeBg));
      applyModeBg();
      showToast('✓ บันทึกสีพื้นหลังแล้ว');
    }

    function resetModeBg(){
      modeBg = Object.assign({}, MODE_BG_DEFAULT);
      localStorage.setItem(MODE_BG_KEY, JSON.stringify(modeBg));
      applyModeBg();
      if(currentTab === 'settings') loadSettings();
      showToast('↺ กลับค่าเริ่มต้นแล้ว');
    }

    // ===== เปลี่ยน Username / Password ของ Dashboard (Basic Auth) =====
    async function saveAuthCreds(){
      const cur=$('auth-cur').value;
      const user=$('auth-user').value.trim();
      const p1=$('auth-new').value;
      const p2=$('auth-new2').value;
      if(!cur){ showToast('กรุณากรอกรหัสผ่านปัจจุบัน','var(--red)'); return; }
      if(!/^[A-Za-z0-9._-]{3,32}$/.test(user)){ showToast('Username ใช้ได้ 3-32 ตัว (a-z A-Z 0-9 . _ -)','var(--red)'); return; }
      if(p1.length<6 || p1.length>64){ showToast('Password ใหม่ต้องยาว 6-64 ตัวอักษร','var(--red)'); return; }
      if(p1!==p2){ showToast('ยืนยัน Password ใหม่ไม่ตรงกัน','var(--red)'); return; }
      try {
        const res = await fetch(API+'/api/settings/auth', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({current_password:cur, username:user, password:p1})
        });
        if(res.ok){
          showToast('✓ เปลี่ยน Username/Password แล้ว — กำลังให้ล็อกอินใหม่...');
          setTimeout(()=>{ window.location.href = window.location.pathname; }, 1300);
        } else {
          let msg='เปลี่ยนไม่สำเร็จ';
          try{ const j=await res.json(); if(j && j.detail) msg = (typeof j.detail==='string') ? j.detail : msg; }catch(e){}
          showToast('✗ '+msg,'var(--red)');
        }
      } catch(e){ showToast('✗ เปลี่ยนไม่สำเร็จ: '+e.message,'var(--red)'); }
    }

    const $ = id => document.getElementById(id);
    const fmt = (n, d=2) => n==null?'—':(+n).toFixed(d);
    const fmtN = (n, d=2) => {
      if(n==null) return '—';
      const v=+n; return (v>=0?'+':'')+v.toFixed(d);
    };

    // Parse timestamp to Date, treating no-tz strings as UTC+7
    function parseToBangkok(s) {
      if(!s) return null;
      try {
        const hasTz = s.includes('Z')||/[+-]\d{2}:?\d{2}$/.test(s);
        if(hasTz) return new Date(s);
        return new Date(s.replace(' ','T')+'+07:00');
      } catch(e) { return null; }
    }

    function fmtDate(s) {
      if(!s) return '—';
      const d = parseToBangkok(s);
      if(!d||isNaN(d.getTime())) return s;
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone:'Asia/Bangkok',
        year:'numeric',month:'2-digit',day:'2-digit',
        hour:'2-digit',minute:'2-digit',second:'2-digit'
      }).format(d);
    }

    function toChartLabel(s, showDate=false) {
      const d = parseToBangkok(s);
      if(!d||isNaN(d.getTime())) return '';
      const opts = showDate
        ? {timeZone:'Asia/Bangkok',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}
        : {timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit'};
      return new Intl.DateTimeFormat('sv-SE', opts).format(d);
    }

    // Convert Date to Bangkok ISO string (no tz suffix) for API query
    function toBangkokISO(d) {
      const p = new Intl.DateTimeFormat('sv-SE', {
        timeZone:'Asia/Bangkok',
        year:'numeric',month:'2-digit',day:'2-digit',
        hour:'2-digit',minute:'2-digit',second:'2-digit'
      }).format(d).split(' ');
      return p[0]+'T'+p[1];
    }

    function toBangkokLocalInput(d) {
      const p = new Intl.DateTimeFormat('sv-SE', {
        timeZone:'Asia/Bangkok',
        year:'numeric',month:'2-digit',day:'2-digit',
        hour:'2-digit',minute:'2-digit'
      }).format(d).split(' ');
      return p[0]+'T'+p[1];
    }

    // วันเวลาแบบย่อ เช่น 25/11/26 09:30
    function fmtShort(s) {      const d = parseToBangkok(s);
      if(!d || isNaN(d.getTime())) return '';
      return new Intl.DateTimeFormat('en-GB', {
        timeZone:'Asia/Bangkok',
        day:'2-digit', month:'2-digit', year:'2-digit',
        hour:'2-digit', minute:'2-digit', hour12:false
      }).format(d).replace(',', '');
    }

    // ===== เวลา server (broker) ของแต่ละบัญชี =====
    function fmtBrokerClock(offsetSec, ms){
      const t = (ms || Date.now()) + (offsetSec || 0) * 1000;
      try {
        return new Intl.DateTimeFormat('en-GB', {
          timeZone:'UTC', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
        }).format(new Date(t));
      } catch(e){ return '--:--:--'; }
    }

    function brokerOffsetLabel(offsetSec){
      const h = (offsetSec || 0) / 3600;
      const sign = h >= 0 ? '+' : '-';
      const abs = Math.abs(h);
      const hh = Math.floor(abs);
      const mm = Math.round((abs - hh) * 60);
      return 'GMT' + sign + hh + (mm ? ':' + String(mm).padStart(2,'0') : '');
    }

    // อัปเดตนาฬิกา server ของทุกการ์ด (เรียกทุก 1 วินาที)
    function tickServerClocks(){
      const nodes = document.querySelectorAll('.srv-clock');
      if(!nodes.length) return;
      nodes.forEach(function(el){
        const off = parseInt(el.getAttribute('data-offset') || '0', 10) || 0;
        el.textContent = fmtBrokerClock(off);
      });
    }

    // snapshot.ts เป็นเวลา broker ของแต่ละบัญชี แต่ช่วงเวลาที่ผู้ใช้เลือกเป็น Bangkok
    // ฟังก์ชันนี้เลื่อนหน้าต่างเวลาให้ตรงกับนาฬิกา broker ของ alias นั้น
    function brokerDeltaMinutes(alias) {
      const acc = latestAccountsCache[alias] || {};
      const offSec = (acc.broker_offset == null ? 720 : acc.broker_offset);  // วินาที (broker - UTC)
      return (offSec / 60) - 420;   // Bangkok = UTC+7 (420 นาที)
    }

    function shiftIsoForBroker(isoStr, alias) {
      const delta = brokerDeltaMinutes(alias);
      if(!delta) return isoStr;
      const d = new Date(isoStr.replace(' ', 'T') + '+07:00');
      if(isNaN(d.getTime())) return isoStr;
      return toBangkokISO(new Date(d.getTime() + delta * 60000));
    }

    function showToast(msg, color='var(--green)') {
      const t=$('toast'); t.textContent=msg; t.style.borderColor=color;
      t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),3000);
    }

    function ddColor(pct) {
      if(pct<5) return 'var(--green)';
      if(pct<15) return 'var(--yellow)';
      return 'var(--red)';
    }

    // แถว DD ต่อวันในปฏิทิน P&L
    // ใช้ Max DD (floating loss) ที่ EA ส่งมาเป็นหลัก ถ้าไม่มีข้อมูลจึง fallback เป็น balance DD
    function dayExtraHtml(d, faded) {
      const op = faded ? ' style="opacity:0.6"' : '';
      const ddFloat  = d.max_dd_float || 0;
      const ddLots   = d.max_dd_float_lots || 0;
      const maxDd    = d.max_dd || 0;
      const maxDdAmt = d.max_dd_amt || 0;
      const maxLots  = d.max_lots || 0;
      if (ddFloat > 0) {
        return `<div class="day-extra"${op}><div style="color:var(--red)">DD: ${fmt(ddFloat)}</div><div>L: ${fmt(ddLots,2)}</div></div>`;
      }
      if (maxDdAmt > 0 || maxDd > 0) {
        return `<div class="day-extra"${op}><div style="color:${ddColor(maxDd)}">DD: ${fmt(maxDdAmt)} (${fmt(maxDd,1)}%)</div><div>L: ${fmt(maxLots,2)}</div></div>`;
      }
      return '';
    }

    function getStatus(ts) {
      if(!ts) return 'offline';
      const d = parseToBangkok(ts);
      if(!d) return 'offline';
      const diff = (Date.now()-d.getTime())/1000;
      if(diff<120) return 'online';
      if(diff<300) return 'stale';
      return 'offline';
    }

    // Clock
    setInterval(()=>{
      const el = $('clock');
      if(el) el.textContent = new Intl.DateTimeFormat('sv-SE',{
        timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit',second:'2-digit'
      }).format(new Date())+' (UTC+7)';
      tickServerClocks();
    },1000);

    // Auto refresh
    function startCountdown() {
      clearInterval(countdownInterval);
      refreshTimer=30;
      countdownInterval=setInterval(()=>{
        refreshTimer--;
        const el = $('countdown');
        if(el) el.textContent=refreshTimer+'s';
        if(refreshTimer<=0){
          refreshTimer=30;
          if(document.hidden) return;   // ไม่ poll ตอนแท็บถูกซ่อน/ไม่มีใครดู → ประหยัด bandwidth
          loadOverview();
          detailRefreshCounter = (detailRefreshCounter + 1) % 2;
          if(selectedAlias && detailRefreshCounter === 0) refreshDetail();   // กราฟรีเฟรชทุก 60 วิ
        }
      },1000);
    }
    startCountdown();
    // เปิดแท็บกลับมา → รีเฟรชทันที
    document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) refreshTimer = 1; });

    // ใช้โหมด + สีพื้นหลังที่บันทึกไว้ ตั้งแต่โหลดหน้า (ต้องอยู่หลังการประกาศ $)
    updateModeButtons();
    applyModeBg();

    window.onTabLoaded = async function(name) {
      currentTab = name;
      if(name==='overview') loadOverview();
      if(name==='settings') loadSettings();
      if(name==='detail'||name==='history'||name==='pnl') {
        await populateAccountSelects();
      }
      if(name==='pnl') loadPnlTab();
      if(name==='alerts') loadAlertsTab();
    };

    function switchTab(name, btn) {
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      const t = $('tab-'+name);
      if(t) t.classList.add('active');
      if(btn) btn.classList.add('active');
      if(window.onTabLoaded) window.onTabLoaded(name);
    }

    // ===== snapshot ล่าสุดของ overview (แสดงทันทีโดยไม่ต้องรอ network) =====
    const OVERVIEW_SNAP_KEY = 'overviewSnapshot_v1';

    function readOverviewSnapshot(){
      try {
        const raw = localStorage.getItem(OVERVIEW_SNAP_KEY);
        if(!raw) return { accounts: [], ts: 0 };
        const obj = JSON.parse(raw);
        if(!obj || obj.mode !== acctMode || !Array.isArray(obj.accounts)) return { accounts: [], ts: 0 };
        return { accounts: obj.accounts, ts: obj.ts || 0 };
      } catch(e){ return { accounts: [], ts: 0 }; }
    }

    function saveOverviewSnapshot(accounts){
      try {
        localStorage.setItem(OVERVIEW_SNAP_KEY, JSON.stringify({ mode: acctMode, ts: Date.now(), accounts: accounts }));
      } catch(e){}
    }

    // ป้ายบอกสถานะข้อมูล: สด (จาก server) / cache (ข้อมูลเก่า) / กำลังโหลด
    function setFreshness(state, atMs){
      const el = $('data-freshness');
      if(!el) return;
      const d = atMs ? new Date(atMs) : new Date();
      let hhmmss = '';
      try {
        hhmmss = new Intl.DateTimeFormat('en-GB', {
          timeZone:'Asia/Bangkok', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
        }).format(d);
      } catch(e) { hhmmss = ''; }

      el.classList.remove('live','cache','loading');
      if(state === 'live'){
        el.classList.add('live');
        el.textContent = '✓ สด ' + hhmmss;
        el.title = 'อัปเดตล่าสุดจาก server แล้ว (' + hhmmss + ')';
      } else if(state === 'cache'){
        el.classList.add('cache');
        el.textContent = '⧗ cache ' + hhmmss;
        el.title = 'กำลังแสดงข้อมูลจาก cache (' + hhmmss + ') ระหว่างรอข้อมูลใหม่จาก server';
      } else {
        el.classList.add('loading');
        el.textContent = '⏳ กำลังอัปเดต';
        el.title = 'กำลังโหลดข้อมูลใหม่จาก server';
      }
    }

    async function loadOverview() {
      const grid=$('accounts-grid');
      if(!grid) return; // Not on overview tab
      const showHidden = $('chk-show-hidden')&&$('chk-show-hidden').checked;

      // 0) วาดค่าล่าสุดที่เคยเห็นทันที (ก่อนรอเน็ต)
      const snapObj = readOverviewSnapshot();
      const snap = snapObj.accounts;
      const snapList = showHidden ? snap : snap.filter(a=>a.active!==0);
      if(snapList.length){
        setFreshness('cache', snapObj.ts);
        paint(snapList, true);
      } else {
        setFreshness('loading');
      }

      // 1) ยิง /api/latest + /api/realized-profits พร้อมกัน (มี ETag → 304 เมื่อไม่เปลี่ยน)
      const realizedPromise = fetchJSON(API+'/api/realized-profits'+apiQs())
        .catch(()=>null);

      let allAccounts=[];
      try {
        allAccounts = await fetchJSON(API+'/api/latest'+apiQs());
      } catch(e) {}
      
      const accounts = showHidden?allAccounts:allAccounts.filter(a=>a.active!==0);

      paint(accounts, false);
      setFreshness('live');
      if(allAccounts.length) saveOverviewSnapshot(allAccounts);

      // วาดการ์ด — เป็น function declaration จึงถูก hoist เรียกใช้ก่อนบรรทัดนี้ได้
      function paint(accounts, fromCache){
      if(!accounts.length){
        const modeTxt = acctMode==='real' ? 'บัญชีจริง (Real)' : acctMode==='demo' ? 'บัญชีทดลอง (Demo)' : 'บัญชี';
        grid.innerHTML=`<div class="empty"><h2>ยังไม่มี${modeTxt}</h2><p>รอข้อมูลจาก MT5 EA...<br>หรือสลับโหมดมุมขวาบนเพื่อดูบัญชีประเภทอื่น</p></div>`;
      } else {
        grid.innerHTML='';
        accounts.sort((a,b)=>(a.display_name||a.alias).localeCompare(b.display_name||b.alias));
        accounts.forEach(acc=>{
          latestAccountsCache[acc.alias] = acc; // cache ข้อมูลล่าสุด
          const dd=acc.drawdown_pct||0;
          const eDD=acc.equity_dd_pct||0;
          const ddColor_=ddColor(dd);
          const eDDColor_=ddColor(eDD);
          const profitClass=acc.profit>=0?'positive':'negative';
          const status=getStatus(acc.received_at);
          const accType=acc.account_type||'unknown';
          const typeBadge = accType==='real' ? '<span class="acc-badge real" title="บัญชีจริง">REAL</span>'
                          : accType==='demo' ? '<span class="acc-badge demo" title="บัญชีทดลอง">DEMO</span>'
                          : accType==='contest' ? '<span class="acc-badge contest">CONTEST</span>'
                          : '<span class="acc-badge unknown" title="ยังไม่ทราบประเภท">?</span>';
          const card=document.createElement('div');
          card.className='account-card'+(selectedAlias===acc.alias?' selected':'')+(fromCache?' from-cache':'');
          card.onclick=()=>selectAccount(acc.alias,card);

          // lots ในวงเล็บต่อท้ายกำไร (ใช้ vol_* จาก EA; ถ้าไม่มีข้อมูลก็ไม่แสดง)
          const lotsInParen = v => (v==null || v==='') ? '' : ` <span class="metric-lots">(${fmt(v,2)})</span>`;
          const hasExt = (acc.dd_today!=null || acc.dd_week!=null || acc.dd_total!=null);
          const extBlock = hasExt ? `
        <div class="mt5dd-grid">
          <div class="mt5dd-item">
            <div class="mt5dd-label">DD Today <span>(floating)</span></div>
            <div class="mt5dd-val" style="color:var(--red)">${acc.dd_today==null?'—':fmt(acc.dd_today)}</div>
            <div class="mt5dd-sub">${acc.dd_today_lots==null?'—':fmt(acc.dd_today_lots,2)}${acc.dd_today_at?' · '+fmtShort(acc.dd_today_at):''}</div>
          </div>
          <div class="mt5dd-item">
            <div class="mt5dd-label">DD Week <span>(floating)</span></div>
            <div class="mt5dd-val" style="color:var(--red)">${acc.dd_week==null?'—':fmt(acc.dd_week)}</div>
            <div class="mt5dd-sub">${acc.dd_week_lots==null?'—':fmt(acc.dd_week_lots,2)}${acc.dd_week_at?' · '+fmtShort(acc.dd_week_at):''}</div>
          </div>
          <div class="mt5dd-item">
            <div class="mt5dd-label">DD Total <span>(floating)</span></div>
            <div class="mt5dd-val" style="color:var(--red)">${acc.dd_total==null?'—':fmt(acc.dd_total)}</div>
            <div class="mt5dd-sub">${acc.dd_total_lots==null?'—':fmt(acc.dd_total_lots,2)}${acc.dd_total_at?' · '+fmtShort(acc.dd_total_at):''}</div>
          </div>
        </div>` : '';
          card.innerHTML=`
        <div class="card-header">
          <div>
            <div class="account-name">${typeBadge} ${acc.display_name||acc.alias}</div>
            <div class="account-num">${acc.alias} · #${acc.account_number} · ${acc.broker||'—'} · 1:${acc.leverage}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <span class="srv-clock" data-offset="${acc.broker_offset||0}" title="เวลา server ของบัญชีนี้ (${brokerOffsetLabel(acc.broker_offset||0)})">${fmtBrokerClock(acc.broker_offset||0)}</span>
            ${fromCache?'<span class="stale-chip" title="ข้อมูลจาก cache — ยังไม่ได้รับการอัปเดตจาก server">cache</span>':''}
            <div class="status-dot ${status}"></div>
          </div>
        </div>
        <div class="metrics-grid">
          <div class="metric"><div class="metric-label">Balance</div><div class="metric-value">${fmt(acc.balance)} <span style="font-size:10px;color:var(--muted)">${acc.currency||'USD'}</span></div></div>
          <div class="metric"><div class="metric-label">Equity</div><div class="metric-value">${fmt(acc.equity)}</div></div>
          <div class="metric"><div class="metric-label">Withdrawal (นับจากเริ่มบันทึก)</div><div class="metric-value" id="nw-${acc.alias}" style="color:var(--yellow)">...</div></div>
          <div class="metric"><div class="metric-label">Deposit (นับจากเริ่มบันทึก)</div><div class="metric-value" id="nd-${acc.alias}" style="color:var(--accent)">...</div></div>
          
          <div class="metric"><div class="metric-label">Profit Today</div><div class="metric-value"><span class="metric-val" id="rt-${acc.alias}">${acc.realized_today==null?'...':fmtN(acc.realized_today)}</span>${lotsInParen(acc.vol_today)}</div></div>
          <div class="metric"><div class="metric-label">Profit This Week</div><div class="metric-value"><span class="metric-val" id="rw-${acc.alias}">${acc.realized_week==null?'...':fmtN(acc.realized_week)}</span>${lotsInParen(acc.vol_week)}</div></div>
          
          <div class="metric"><div class="metric-label">Profit All-Time</div><div class="metric-value"><span class="metric-val" id="ra-${acc.alias}">${acc.realized_all==null?'...':fmtN(acc.realized_all)}</span>${lotsInParen(acc.vol_total)}</div></div>
          <div class="metric"><div class="metric-label">Floating Profit</div><div class="metric-value ${profitClass}">${fmtN(acc.profit)}${lotsInParen(acc.total_lots)}</div></div>
          
          <div class="metric"><div class="metric-label">Margin Level</div><div class="metric-value ${acc.margin_level>200?'positive':acc.margin_level>100?'warn':'negative'}">${fmt(acc.margin_level)}%</div></div>
          <div class="metric"><div class="metric-label">Free Margin</div><div class="metric-value">${fmt(acc.free_margin)}</div></div>
          
          <div class="metric" style="grid-column: 1 / -1;"><div class="metric-label">Open Orders</div><div class="metric-value">${acc.open_orders||0} <span style="font-size:10px;color:var(--muted)">(${fmt(acc.total_lots,2)} lots)</span> <span style="font-size:10px;color:var(--green)">▲Buy:${acc.buy_orders||0}</span> <span style="font-size:10px;color:var(--red)">▼Sell:${acc.sell_orders||0}</span></div></div>
        </div>
        <div class="dd-bar-wrap">
          <div class="dd-bar-label"><span>Bal DD <span style="font-size:9px;color:var(--muted)">(from peak)</span></span><span style="color:${ddColor_}">${fmt(dd,2)}%</span></div>
          <div class="dd-bar-bg"><div class="dd-bar-fill" style="width:${Math.min(dd,100)}%;background:${ddColor_}"></div></div>
          <div class="dd-bar-label" style="margin-top:6px"><span>Eq DD <span style="font-size:9px;color:var(--muted)">(floating)</span></span><span style="color:${eDDColor_}">${fmt(eDD,2)}%</span></div>
          <div class="dd-bar-bg"><div class="dd-bar-fill" style="width:${Math.min(eDD,100)}%;background:${eDDColor_}"></div></div>
        </div>
        ${extBlock}
        <div class="card-footer">อัพเดท: ${fmtDate(acc.received_at)}</div>
        <div class="card-actions">
          <button class="icon-btn" onclick="event.stopPropagation();showRenameModal('${acc.alias}','${(acc.display_name||acc.alias).replace(/'/g,"&#39;")}')">✏️ ตั้งชื่อ</button>
          <button class="icon-btn warn" onclick="event.stopPropagation();toggleAccount('${acc.alias}')">${acc.active!==0?'🙈 ซ่อน':'👁 แสดง'}</button>
        </div>
      `;
          if(acc.active===0) card.classList.add('hidden-acc');
          grid.appendChild(card);
        });
      }
      }

      // 1.5. อัปเดตค่า realized จากผลลัพธ์ที่ยิงไว้ตั้งแต่ต้น (ไม่บล็อกการแสดงผล)
      realizedPromise.then(stats=>{
        if(!stats) return;
        for(let alias in stats){
          const s = stats[alias];
          // เก็บ net_withdrawal + baseline_withdrawal ลง cache เพื่อให้ chart/table ใช้ได้
          if(latestAccountsCache[alias]) {
            latestAccountsCache[alias].net_withdrawal = s.net_withdrawal;
            latestAccountsCache[alias].baseline_withdrawal = s.baseline_withdrawal ?? 0;
            latestAccountsCache[alias].net_deposit_since = s.net_deposit_since;
          }
          const update = (id, val, isProfit=true, customColor=null) => {
            const el = document.getElementById(id+'-'+alias);
            if(el){
              el.textContent = isProfit ? fmtN(val) : fmt(val);
              el.className = 'metric-val '+(isProfit ? (val>=0?'positive':'negative') : '');
              if(!isProfit) el.style.color = customColor || 'var(--yellow)';
            }
          };
          update('rt', s.realized_today);
          update('rw', s.realized_week);
          update('ra', s.realized_all);
          if(s.net_withdrawal != null) update('nw', s.net_withdrawal, false);
          if(s.net_deposit_since != null) update('nd', s.net_deposit_since, false, 'var(--accent)');
        }
        // อัปเดต snapshot ล่าสุด (ให้ครั้งถัดไปแสดงค่าพร้อม lots/realized ทันที)
        try { saveOverviewSnapshot(Object.values(latestAccountsCache)); } catch(e){}
      }).catch(e=>console.error('Failed to load realized stats',e));

      // 2. Fetch /api/alltime asynchronously and update the banner later
      fetchJSON(API+'/api/alltime'+apiQs()).then(atData => {
        const activeAliases=new Set(accounts.map(a=>a.alias));
        const activeAtData=atData.filter(d=>activeAliases.has(d.alias));
        if(activeAtData.length && $('alltime-banner') && $('alltime-grid')){
          $('alltime-banner').style.display='block';
          const maxDD=activeAtData.reduce((a,b)=>b.max_drawdown_pct>a.max_drawdown_pct?b:a,activeAtData[0]);
          const maxPr=activeAtData.reduce((a,b)=>b.max_profit>a.max_profit?b:a,activeAtData[0]);
          const minPr=activeAtData.reduce((a,b)=>b.min_profit<a.min_profit?b:a,activeAtData[0]);
          const withML=activeAtData.filter(a=>a.min_margin_level!=null&&a.min_margin_level>0);
          const minML=withML.length?withML.reduce((a,b)=>b.min_margin_level<a.min_margin_level?b:a,withML[0]):activeAtData[0];
          $('alltime-grid').innerHTML=`
        <div class="alltime-item"><div class="al-label">📉 Drawdown มากที่สุด</div><div class="al-account">${maxDD.alias}</div><div class="al-val" style="color:var(--red)">${fmt(maxDD.max_drawdown_pct)}%</div></div>
        <div class="alltime-item"><div class="al-label">📈 กำไรมากที่สุด</div><div class="al-account">${maxPr.alias}</div><div class="al-val" style="color:var(--green)">+${fmt(maxPr.max_profit)}</div></div>
        <div class="alltime-item"><div class="al-label">📉 ขาดทุนมากที่สุด</div><div class="al-account">${minPr.alias}</div><div class="al-val" style="color:var(--red)">${fmt(minPr.min_profit)}</div></div>
        <div class="alltime-item"><div class="al-label">⚠️ Margin Level ต่ำสุด</div><div class="al-account">${minML.alias}</div><div class="al-val" style="color:var(--yellow)">${fmt(minML.min_margin_level)}%</div></div>
      `;
        } else if($('alltime-banner')) {
          $('alltime-banner').style.display='none';
        }
      }).catch(e=>{});
    }

    function selectAccount(alias, card) {
      selectedAlias=alias;
      document.querySelectorAll('.account-card').forEach(c=>c.classList.remove('selected'));
      if(card) card.classList.add('selected');
      $('detail-panel').style.display='block';
      refreshDetail();
    }

    async function refreshDetail() {
      if(!selectedAlias) return;
      const titleEl = $('dp-title');
      if(!titleEl) return;   // อยู่คนละแท็บแล้ว ไม่ต้องโหลดกราฟ
      titleEl.innerHTML=selectedAlias+' <span class="spinner"></span>';

      // ใช้ fetchJSON (ETag → 304 ประหยัด bandwidth) + ไม่ให้ error ทำให้กราฟพัง
      const safe = (url) => fetchJSON(url).catch(()=>null);
      let hist={data:[]}, stats={}, at={};

      if(detailHours===0){
        // ALL-TIME
        try {
          const [h,s,a]=await Promise.all([
            safe(`${API}/api/history_all/${selectedAlias}?limit=2000&field=balance,equity,drawdown_pct,profit,open_orders,total_lots,ts,withdrawal`),
            safe(`${API}/api/stats/${selectedAlias}?days=3650`),
            safe(`${API}/api/alltime/${selectedAlias}`)
          ]);
          hist = h || hist; stats = s || {}; at = a || {};
        } catch(e){ titleEl.textContent=selectedAlias; return; }
      } else {
        const hrs=detailHours;
        const endNow=new Date();
        const startNow=new Date(endNow-hrs*3600000);
        // เลื่อนหน้าต่างเวลาให้ตรงกับนาฬิกา broker ของบัญชีนี้ (ts ใน DB เป็นเวลา broker)
        const startISO=shiftIsoForBroker(toBangkokISO(startNow), selectedAlias);
        const endISO=shiftIsoForBroker(toBangkokISO(endNow), selectedAlias);
        try {
          const [h,s,a]=await Promise.all([
            safe(`${API}/api/history/${selectedAlias}?start=${startISO}&end=${endISO}&limit=2000&field=balance,equity,drawdown_pct,profit,open_orders,total_lots,ts,withdrawal`),
            safe(`${API}/api/stats/${selectedAlias}?days=${Math.max(1,Math.ceil(hrs/24))}`),
            safe(`${API}/api/alltime/${selectedAlias}`)
          ]);
          hist = h || hist; stats = s || {}; at = a || {};
        } catch(e){ titleEl.textContent=selectedAlias; return; }
      }

      $('dp-title').textContent=selectedAlias+(detailHours===0?' (ALL TIME)':'');

      const strip=$('stats-strip');
      const la=latestAccountsCache[selectedAlias]||{};
      const sb=(l,v,c)=>`<div class="stat-box"><div class="label">${l}</div><div class="val"${c?' style="color:'+c+'"':''}>${v}</div></div>`;
      const sbAt=(l,v,c)=>`<div class="stat-box" style="border:1px solid #1e4a6e"><div class="label" style="color:var(--accent)">&#127942; ${l}</div><div class="val"${c?' style="color:'+c+'"':''}>${v}</div></div>`;
      strip.innerHTML=
        sb('Avg Balance',fmt(stats.avg_balance))+
        sb('Max Balance',fmt(stats.max_balance),'var(--green)')+
        sb('Min Balance',fmt(stats.min_balance),'var(--red)')+
        sb('Max Equity',fmt(stats.max_equity),'var(--green)')+
        sb('Min Equity',fmt(stats.min_equity),'var(--red)')+
        sb('Max Profit',fmtN(stats.max_profit),'var(--green)')+
        sb('Min Profit',fmtN(stats.min_profit),'var(--red)')+
        sb('Max Drawdown',fmt(stats.max_drawdown_pct)+'%',ddColor(stats.max_drawdown_pct))+
        sb('Avg Drawdown',fmt(stats.avg_drawdown_pct)+'%')+
        sb('Max Orders',stats.max_open_orders||0)+
        sb('Avg Margin Lv',fmt(stats.avg_margin_level)+'%')+
        sb('Snapshots',hist.count||0)+
        sb('DD Today (floating)',la.dd_today==null?'—':fmt(la.dd_today),'var(--red)')+
        sb('DD Week (floating)',la.dd_week==null?'—':fmt(la.dd_week),'var(--red)')+
        sb('DD Total (floating)',la.dd_total==null?'—':fmt(la.dd_total),'var(--red)')+
        sb('Stats Since',la.stats_start?fmtDate(la.stats_start):'All-Time','var(--muted)')+
        sb('เวลา Server',`<span class="srv-clock" data-offset="${la.broker_offset||0}" style="font-size:13px">${fmtBrokerClock(la.broker_offset||0)}</span> <span style="font-size:11px;color:var(--muted)">${brokerOffsetLabel(la.broker_offset||0)}</span>`)+
        sb('Total Withdrawal',fmt(latestAccountsCache[selectedAlias]?.net_withdrawal??latestAccountsCache[selectedAlias]?.withdrawal??0),'var(--yellow)')+
        sb('Total Deposit',fmt(latestAccountsCache[selectedAlias]?.net_deposit_since??latestAccountsCache[selectedAlias]?.net_deposit??0),'var(--accent)')+
        sbAt('All-Time Max DD',fmt(at.max_drawdown_pct)+'%','var(--red)')+
        sbAt('All-Time Max Profit',fmtN(at.max_profit),'var(--green)')+
        sbAt('All-Time Min Profit',fmtN(at.min_profit),'var(--red)')+
        sbAt('All-Time Max Balance',fmt(at.max_balance),'var(--green)')+
        sbAt('All-Time Min Balance',fmt(at.min_balance),'var(--red)');

      const data=hist.data||[];
      const showDate=detailHours===0||detailHours>=24;
      const labels=data.map(d=>toChartLabel(d.ts,showDate));

      const chartDefaults={
        responsive:true, maintainAspectRatio:true, animation:false,
        plugins:{legend:{labels:{color:'#64748b',font:{size:11}}}},
        scales:{
          x:{ticks:{color:'#64748b',maxTicksLimit:8,font:{size:10}},grid:{color:'#1e2d52'}},
          y:{ticks:{color:'#64748b',font:{size:10}},grid:{color:'#1e2d52'}}
        }
      };

      const makeChart=(id,cfg)=>{
        if(charts[id]) charts[id].destroy();
        charts[id]=new Chart($(id).getContext('2d'),cfg);
      };

      makeChart('chart-be',{type:'line',data:{labels,datasets:[
        {label:'Balance',data:data.map(d=>d.balance),borderColor:'#00d4ff',backgroundColor:'rgba(0,212,255,.05)',borderWidth:1.5,pointRadius:0,tension:.3},
        {label:'Equity',data:data.map(d=>d.equity),borderColor:'#7c3aed',backgroundColor:'rgba(124,58,237,.05)',borderWidth:1.5,pointRadius:0,tension:.3}
      ]},options:chartDefaults});

      makeChart('chart-dd',{type:'line',data:{labels,datasets:[
        {label:'DD%',data:data.map(d=>d.drawdown_pct),borderColor:'#ff4444',backgroundColor:'rgba(255,68,68,.1)',borderWidth:1.5,pointRadius:0,fill:true,tension:.3}
      ]},options:chartDefaults});

      makeChart('chart-pl',{type:'bar',data:{labels,datasets:[{
        label:'Profit',data:data.map(d=>d.profit),
        backgroundColor:data.map(d=>d.profit>=0?'rgba(0,230,118,.6)':'rgba(255,68,68,.6)'),borderRadius:2
      }]},options:{...chartDefaults,animation:false}});

      makeChart('chart-orders',{type:'line',data:{labels,datasets:[
        {label:'Orders',data:data.map(d=>d.open_orders),borderColor:'#ffd600',borderWidth:1.5,pointRadius:0,tension:.3,yAxisID:'y'},
        {label:'Lots',data:data.map(d=>d.total_lots),borderColor:'#ff7043',borderWidth:1.5,pointRadius:0,tension:.3,yAxisID:'y1'}
      ]},options:{...chartDefaults,scales:{
        x:{...chartDefaults.scales.x},
        y:{...chartDefaults.scales.y,position:'left'},
        y1:{...chartDefaults.scales.y,position:'right',grid:{display:false}}
      }}});

      // Withdrawal chart (ถ้ามีข้อมูล) — หักยอดก่อนเริ่มบันทึกออก
      const withdrawalEl = $('chart-withdrawal');
      const withdrawalBox = $('withdrawal-chart-box');
      const wBaseline = latestAccountsCache[selectedAlias]?.baseline_withdrawal ?? 0;
      const netWithdrawalData = data.map(d => Math.max(0, (d.withdrawal||0) - wBaseline));
      const hasWithdrawal = netWithdrawalData.some(v => v > 0);
      if(withdrawalBox) withdrawalBox.style.display = hasWithdrawal ? 'block' : 'none';
      if(withdrawalEl && hasWithdrawal) {
        makeChart('chart-withdrawal',{type:'line',data:{labels,datasets:[
          {label:'Withdrawal (นับจากเริ่มบันทึก)',data:netWithdrawalData,borderColor:'#ffa726',backgroundColor:'rgba(255,167,38,.1)',fill:true,borderWidth:1.5,pointRadius:0,tension:.3}
        ]},options:chartDefaults});
      }
    }

    function setRange(hours,label,btn) {
      detailHours=hours;
      document.querySelectorAll('.range-btn').forEach(b=>b.classList.remove('active'));
      if(btn) btn.classList.add('active');
      if(selectedAlias) refreshDetail();
    }

    async function loadHistoryTable() {
      const alias=$('hist-account-sel').value;
      if(!alias){showToast('กรุณาเลือก Account','var(--yellow)');return;}
      let start=$('hist-start').value||toBangkokLocalInput(new Date(Date.now()-86400000));
      let end=$('hist-end').value||toBangkokLocalInput(new Date());
      const limit=$('hist-limit').value;
      if(start&&start.length===16) start+=':00';
      if(end&&end.length===16) end+=':59';
      start=shiftIsoForBroker(start, alias);
      end=shiftIsoForBroker(end, alias);
      const wrap=$('history-table-wrap');
      wrap.innerHTML='<div style="text-align:center;padding:30px;color:var(--muted)">กำลังโหลด...</div>';
      const hist=await fetchJSON(`${API}/api/history/${alias}?start=${start}&end=${end}&limit=${limit}&field=balance,equity,profit,drawdown_pct,equity_dd_pct,margin_level,open_orders,total_lots,buy_lots,sell_lots,ts,withdrawal,net_deposit`).catch(()=>({data:[]}));
      const data=(hist.data||[]).reverse();
      if(!data.length){wrap.innerHTML='<div class="empty"><p>ไม่มีข้อมูลในช่วงเวลานี้</p></div>';return;}
      wrap.innerHTML=`
    <div style="font-size:12px;color:var(--muted);margin-bottom:8px">${data.length} รายการ</div>
    <div class="data-table-wrap">
    <table>
      <thead><tr>
        <th>เวลา (UTC+7)</th><th>Balance</th><th>Equity</th><th>Deposit</th><th>Withdrawal</th><th>Profit</th>
        <th>DD%</th><th>Eq DD%</th><th>Margin Lv</th><th>Orders</th><th>Lots (Buy/Sell)</th>
      </tr></thead>
      <tbody>
        ${data.map(r=>`<tr>
          <td>${fmtDate(r.ts)}</td>
          <td>${fmt(r.balance)}</td>
          <td>${fmt(r.equity)}</td>
          <td style="color:var(--accent)">${fmt(Math.max(0,(r.net_deposit||0) - (latestAccountsCache[alias]?.baseline_deposit??0)))}</td>
          <td style="color:var(--yellow)">${fmt(Math.max(0,(r.withdrawal||0) - (latestAccountsCache[alias]?.baseline_withdrawal??0)))}</td>
          <td style="color:${r.profit>=0?'var(--green)':'var(--red)'}">${fmtN(r.profit)}</td>
          <td style="color:${ddColor(r.drawdown_pct)}">${fmt(r.drawdown_pct,2)}%</td>
          <td>${fmt(r.equity_dd_pct,2)}%</td>
          <td style="color:${r.margin_level>200?'var(--green)':r.margin_level>100?'var(--yellow)':'var(--red)'}">${fmt(r.margin_level,1)}%</td>
          <td>${r.open_orders}</td>
          <td>${fmt(r.total_lots,2)} <span style="font-size:10px;color:var(--muted)">(${fmt(r.buy_lots||0,2)}/${fmt(r.sell_lots||0,2)})</span></td>
        </tr>`).join('')}
      </tbody>
    </table>
    </div>
  `;
    }

    async function loadDetailTab() {
      const alias=$('detail-account-sel').value;
      if(!alias) return;
      let start=$('detail-start').value;
      let end=$('detail-end').value;
      if(start&&start.length===16) start+=':00';
      if(end&&end.length===16) end+=':59';
      const hist=await fetchJSON(`${API}/api/history/${alias}?start=${start}&end=${end}&limit=2000&field=balance,equity,drawdown_pct,equity_dd_pct,profit,open_orders,buy_orders,sell_orders,total_lots,buy_lots,sell_lots,margin_level,free_margin,ts,withdrawal,net_deposit`).catch(()=>({data:[]}));
      const data=hist.data||[];
      const wrap=$('detail-tab-content');
      if(!data.length){wrap.innerHTML='<div class="empty"><p>ไม่มีข้อมูลในช่วงเวลานี้</p></div>';return;}

      const startDt=parseToBangkok(data[0].ts);
      const endDt=parseToBangkok(data[data.length-1].ts);
      const spanHours=startDt&&endDt?(endDt-startDt)/3600000:0;
      const showDate=spanHours>=24;

      wrap.innerHTML=`
    <div style="color:var(--muted);font-size:12px;margin-bottom:16px">${alias} · ${data.length} snapshot · <span style="color:var(--accent)">${fmtDate(data[0].ts)}</span> → <span style="color:var(--accent)">${fmtDate(data[data.length-1].ts)}</span></div>
    <div class="chart-grid" id="detail-charts">
      <div class="chart-box"><h3>Balance / Equity</h3><canvas id="d-chart-be"></canvas></div>
      <div class="chart-box"><h3>Drawdown % / Equity DD%</h3><canvas id="d-chart-dd"></canvas></div>
      <div class="chart-box"><h3>Profit / Loss</h3><canvas id="d-chart-pl"></canvas></div>
      <div class="chart-box"><h3>Margin Level %</h3><canvas id="d-chart-ml"></canvas></div>
      <div class="chart-box"><h3>Open Orders — Buy / Sell</h3><canvas id="d-chart-ord"></canvas></div>
      <div class="chart-box"><h3>Total Lots</h3><canvas id="d-chart-lots"></canvas></div>
      <div class="chart-box"><h3>Free Margin</h3><canvas id="d-chart-fm"></canvas></div>
    </div>
  `;
      const labels=data.map(d=>toChartLabel(d.ts,showDate));
      const co={
        responsive:true,maintainAspectRatio:true,animation:false,
        plugins:{legend:{labels:{color:'#64748b',font:{size:11}}}},
        scales:{
          x:{ticks:{color:'#64748b',maxTicksLimit:8,font:{size:10}},grid:{color:'#1e2d52'}},
          y:{ticks:{color:'#64748b',font:{size:10}},grid:{color:'#1e2d52'}}
        }
      };
      const mk=(id,cfg)=>{if(charts['d'+id])charts['d'+id].destroy();charts['d'+id]=new Chart($(id).getContext('2d'),cfg);};

      mk('d-chart-be',{type:'line',data:{labels,datasets:[
        {label:'Balance',data:data.map(d=>d.balance),borderColor:'#00d4ff',borderWidth:1.5,pointRadius:0,tension:.3},
        {label:'Equity',data:data.map(d=>d.equity),borderColor:'#7c3aed',borderWidth:1.5,pointRadius:0,tension:.3}
      ]},options:co});
      mk('d-chart-dd',{type:'line',data:{labels,datasets:[
        {label:'DD%',data:data.map(d=>d.drawdown_pct),borderColor:'#ff4444',backgroundColor:'rgba(255,68,68,.08)',fill:true,borderWidth:1.5,pointRadius:0,tension:.3},
        {label:'Equity DD%',data:data.map(d=>d.equity_dd_pct),borderColor:'#ff8a65',borderWidth:1.5,pointRadius:0,tension:.3}
      ]},options:co});
      mk('d-chart-pl',{type:'bar',data:{labels,datasets:[
        {label:'Profit',data:data.map(d=>d.profit),backgroundColor:data.map(d=>d.profit>=0?'rgba(0,230,118,.6)':'rgba(255,68,68,.6)'),borderRadius:2}
      ]},options:co});
      mk('d-chart-ml',{type:'line',data:{labels,datasets:[
        {label:'Margin Level%',data:data.map(d=>d.margin_level),borderColor:'#ffd600',borderWidth:1.5,pointRadius:0,tension:.3}
      ]},options:co});
      mk('d-chart-ord',{type:'bar',data:{labels,datasets:[
        {label:'Buy Orders',data:data.map(d=>d.buy_orders||0),backgroundColor:'rgba(0,230,118,.6)',borderRadius:2},
        {label:'Sell Orders',data:data.map(d=>d.sell_orders||0),backgroundColor:'rgba(255,68,68,.6)',borderRadius:2}
      ]},options:co});
      mk('d-chart-lots',{type:'line',data:{labels,datasets:[
        {label:'Total Lots',data:data.map(d=>d.total_lots),borderColor:'#ff7043',backgroundColor:'rgba(255,112,67,.08)',fill:true,borderWidth:1.5,pointRadius:0,tension:.3},
        {label:'Buy Lots',data:data.map(d=>d.buy_lots||0),borderColor:'#00e676',borderWidth:1.5,pointRadius:0,tension:.3,borderDash:[5,5]},
        {label:'Sell Lots',data:data.map(d=>d.sell_lots||0),borderColor:'#ff4444',borderWidth:1.5,pointRadius:0,tension:.3,borderDash:[5,5]}
      ]},options:co});
      mk('d-chart-fm',{type:'line',data:{labels,datasets:[
        {label:'Free Margin',data:data.map(d=>d.free_margin),borderColor:'#26c6da',borderWidth:1.5,pointRadius:0,tension:.3}
      ]},options:co});
    }

    async function loadSettings() {
      const accounts=await fetchJSON(API+'/api/accounts'+apiQs());
      const wrap=$('settings-content');

      let authUser = '';
      try { const ai = await fetchJSON(API+'/api/settings/auth'); authUser = (ai && ai.username) || ''; } catch(e){}
      const safeUser = String(authUser).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
      const authCard = `
    <div class="settings-card">
      <h3>🔐 Username / Password (เข้า Dashboard)</h3>
      <div class="form-row"><label>รหัสผ่านปัจจุบัน</label>
        <input type="password" id="auth-cur" autocomplete="current-password" placeholder="กรอกรหัสผ่านที่ใช้อยู่">
      </div>
      <div class="form-row"><label>Username ใหม่</label>
        <input type="text" id="auth-user" value="${safeUser}" autocomplete="username" maxlength="32">
      </div>
      <div class="form-row"><label>Password ใหม่ (6–64 ตัวอักษร)</label>
        <input type="password" id="auth-new" autocomplete="new-password" maxlength="64">
      </div>
      <div class="form-row"><label>ยืนยัน Password ใหม่</label>
        <input type="password" id="auth-new2" autocomplete="new-password" maxlength="64">
      </div>
      <div style="font-size:11px;color:var(--muted);margin-bottom:10px">เก็บเป็น hash (salt + SHA-256) ในฐานข้อมูล — หลังเปลี่ยนระบบจะให้ล็อกอินใหม่ด้วยรหัสใหม่ทันที</div>
      <button class="btn" onclick="saveAuthCreds()" style="width:100%">💾 เปลี่ยน Username / Password</button>
    </div>`;

      const colorCard = `
    <div class="settings-card">
      <h3>🎨 สีพื้นหลังตามโหมด</h3>
      <div class="form-row"><label>🟢 บัญชีจริง (Real)</label>
        <div class="color-row">
          <input type="color" id="bgc-real" value="${modeBg.real}" oninput="previewModeBg('real', this.value)">
          <span class="bghex" id="bghex-real">${modeBg.real.toUpperCase()}</span>
        </div>
      </div>
      <div class="form-row"><label>🟡 บัญชีทดลอง (Demo)</label>
        <div class="color-row">
          <input type="color" id="bgc-demo" value="${modeBg.demo}" oninput="previewModeBg('demo', this.value)">
          <span class="bghex" id="bghex-demo">${modeBg.demo.toUpperCase()}</span>
        </div>
      </div>
      <div class="form-row"><label>⚪ ทั้งหมด (All)</label>
        <div class="color-row">
          <input type="color" id="bgc-all" value="${modeBg.all}" oninput="previewModeBg('all', this.value)">
          <span class="bghex" id="bghex-all">${modeBg.all.toUpperCase()}</span>
        </div>
      </div>
      <div style="font-size:11px;color:var(--muted);margin-bottom:10px">เลือกสีจะเห็นผลทันทีถ้าโหมดนั้นกำลังใช้งานอยู่ · แนะนำโทนเข้มเพื่อให้ตัวอักษรอ่านง่าย</div>
      <div style="display:flex;gap:8px;">
        <button class="btn" onclick="saveModeBg()" style="flex:1">💾 บันทึกสี</button>
        <button class="btn" onclick="resetModeBg()" style="flex:1;background:var(--bg3);border:1px solid var(--border);color:var(--text)">↺ ค่าเริ่มต้น</button>
      </div>
    </div>`;

      if(!accounts.length){wrap.innerHTML=authCard+colorCard+'<div class="empty"><p>ยังไม่มี Account ที่ส่งข้อมูลมา</p></div>';return;}
      wrap.innerHTML=authCard+colorCard+accounts.map(acc=>`
    <div class="settings-card">
      <h3>⚙️ <span>${acc.display_name||acc.alias}</span>
        <span style="font-size:10px;color:var(--muted);font-weight:400">${acc.display_name?'('+acc.alias+')':''}</span>
        <span style="margin-left:auto;font-size:11px;padding:2px 8px;border-radius:4px;background:${acc.active?'rgba(0,230,118,.15)':'rgba(100,116,139,.15)'};color:${acc.active?'var(--green)':'var(--muted)'}">${acc.active?'● Active':'● Hidden'}</span>
      </h3>
      <div class="form-row"><label>ชื่อที่แสดง</label>
        <div style="display:flex;gap:8px">
          <input type="text" id="dn-${acc.alias}" value="${acc.display_name||''}" placeholder="${acc.alias}" style="flex:1">
          <button class="btn" style="white-space:nowrap" onclick="saveDisplayName('${acc.alias}')">✏️ บันทึกชื่อ</button>
        </div>
      </div>
      <div class="form-row"><label>Account Number</label>
        <input type="text" value="${acc.account_number||''}" disabled style="opacity:.5">
      </div>
      <div class="form-row"><label>ประเภทบัญชี</label>
        <select id="at-${acc.alias}">
          <option value="real" ${acc.account_type==='real'?'selected':''}>🟢 บัญชีจริง (Real)</option>
          <option value="demo" ${acc.account_type==='demo'?'selected':''}>🟡 บัญชีทดลอง (Demo)</option>
          <option value="contest" ${acc.account_type==='contest'?'selected':''}>🔵 Contest</option>
          <option value="unknown" ${(!acc.account_type||acc.account_type==='unknown')?'selected':''}>⚪ ยังไม่ทราบ</option>
        </select>
      </div>
      <div class="form-row"><label>Broker / Server</label>
        <input type="text" value="${acc.broker||''} / ${acc.server||''}" disabled style="opacity:.5">
      </div>
      <div class="form-row"><label>ทุนเริ่มต้น</label>
        <input type="number" id="ib-${acc.alias}" value="${acc.initial_balance||10000}" min="0" step="100">
      </div>
      <div class="form-row"><label>หมายเหตุ</label>
        <input type="text" id="note-${acc.alias}" value="${acc.note||''}">
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn" onclick="saveSettings('${acc.alias}')" style="flex:1">💾 บันทึก</button>
        <button class="btn" onclick="toggleAccount('${acc.alias}')" style="background:var(--bg3);border:1px solid var(--border);color:var(--text);flex:1">${acc.active?'🙈 ซ่อน':'👁 แสดง'}</button>
        <button class="btn danger" onclick="deleteAccount('${acc.alias}')" style="flex:1">🗑 ลบ</button>
      </div>
    </div>
  `).join('');
    }

    async function saveDisplayName(alias) {
      const name=$('dn-'+alias).value.trim();
      await fetch(`${API}/api/accounts/${alias}/rename`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({display_name:name})});
      showToast('✓ บันทึกชื่อแล้ว');
      loadSettings();
    }

    async function saveSettings(alias) {
      const ib=parseFloat($('ib-'+alias).value)||10000;
      const note=$('note-'+alias).value;
      const atEl=$('at-'+alias);
      const payload={alias,initial_balance:ib,note};
      if(atEl) payload.account_type=atEl.value;
      await fetch(`${API}/api/accounts/${alias}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      showToast('✓ บันทึกการตั้งค่าแล้ว');
    }

    async function populateAccountSelects() {
      const accounts=await fetchJSON(API+'/api/accounts'+apiQs());
      const opts=accounts.map(a=>`<option value="${a.alias}">${a.display_name||a.alias}</option>`).join('');
      ['detail-account-sel','hist-account-sel','pnl-account-sel'].forEach(id=>{
        const sel=$(id);
        if(sel){
          const curr=sel.value || (id === 'pnl-account-sel' ? selectedAlias : '');
          sel.innerHTML='<option value="">-- เลือก Account --</option>'+opts;
          if(curr) sel.value=curr;
        }
      });
      const now=new Date();
      const yesterday=new Date(now-86400000);
      ['hist-start','detail-start'].forEach(id=>{if($(id)&&!$(id).value)$(id).value=toBangkokLocalInput(yesterday);});
      ['hist-end','detail-end'].forEach(id=>{if($(id)&&!$(id).value)$(id).value=toBangkokLocalInput(now);});
    }

    // === ALERTS TAB ===
    async function loadAlertsTab() {
      try {
        const s=await fetchJSON(API+'/api/alerts/settings');
        $('tg-global-enabled').checked=!!s.global_enabled;
        $('tg-chatid').value=s.chat_id||'';
        $('tg-status').innerHTML=s.has_token
          ?'<span style="color:var(--green)">✅ Bot Token ตั้งค่าแล้ว</span>'
          :'<span style="color:var(--yellow)">⚠️ ยังไม่ได้ตั้งค่า Bot Token</span>';

        const accs=await fetchJSON(API+'/api/latest'+apiQs());
        const accSettings=s.account_settings||{};
        const wrap=$('account-alert-settings');
        const active=accs.filter(a=>a.active!==0);
        if(!active.length){wrap.innerHTML='<div class="empty"><p>ยังไม่มี Account</p></div>';return;}
        wrap.innerHTML=active.map(a=>`
          <div class="toggle-row">
            <div>
              <div class="toggle-label">${a.display_name||a.alias}</div>
              <div class="toggle-sub">${a.alias}</div>
            </div>
            <label class="toggle-switch">
              <input type="checkbox" id="acc-alert-${a.alias}" ${accSettings[a.alias]===false?'':'checked'} onchange="toggleAccountAlert('${a.alias}',this.checked)">
              <span class="toggle-slider"></span>
            </label>
          </div>
        `).join('');
      } catch(e) { console.error('loadAlertsTab error',e); }
    }

    async function saveAlertSettings() {
      const token=$('tg-token').value.trim();
      const chatId=$('tg-chatid').value.trim();
      const enabled=$('tg-global-enabled').checked;
      try {
        const res=await fetch(API+'/api/alerts/settings',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({global_enabled:enabled,bot_token:token,chat_id:chatId})
        });
        if(res.ok){
          showToast('✓ บันทึกการตั้งค่าการแจ้งเตือนแล้ว');
          $('tg-token').value='';
          await loadAlertsTab();
        }
      } catch(e){showToast('❌ เกิดข้อผิดพลาด','var(--red)');}
    }

    async function toggleAccountAlert(alias,enabled) {
      try {
        await fetch(API+'/api/alerts/account',{
          method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({alias,enabled})
        });
        showToast(`✓ ${enabled?'เปิด':'ปิด'}การแจ้งเตือน ${alias}`);
      } catch(e){showToast('❌ เกิดข้อผิดพลาด','var(--red)');}
    }

    async function testTelegram() {
      const token=$('tg-token').value.trim();
      const chatId=$('tg-chatid').value.trim();
      if(token||chatId) await saveAlertSettings();
      try {
        const res=await fetch(API+'/api/alerts/test',{method:'POST'});
        if(res.ok){
          showToast('✅ ส่งข้อความทดสอบสำเร็จ! ตรวจสอบ Telegram');
        } else {
          const err=await res.json();
          showToast('❌ '+(err.detail||'ส่งไม่สำเร็จ'),'var(--red)');
        }
      } catch(e){showToast('❌ เกิดข้อผิดพลาด: '+e.message,'var(--red)');}
    }

    async function loadAlertStatus() {
      try {
        const res=await fetch(API+'/api/alerts/status');
        const data=await res.json();
        const wrap=$('alert-status-list');
        if(!data.length){wrap.innerHTML='<div class="empty"><p>ไม่มีข้อมูลสถานะ (server อาจเพิ่งรีสตาร์ท)</p></div>';return;}
        wrap.innerHTML=data.map(s=>{
          const color=s.is_offline?'var(--red)':'var(--green)';
          const txt=s.is_offline?`ไม่มีข้อมูลมา ${s.elapsed_minutes} นาที`:`ปกติ (${s.elapsed_minutes} นาทีที่แล้ว)`;
          const cntTxt=s.alert_count>0?`แจ้งเตือนแล้ว ${s.alert_count} ครั้ง`:'';
          return `
            <div class="alert-status-item">
              <div class="a-dot" style="background:${color};box-shadow:0 0 6px ${color}"></div>
              <div class="a-name">
                <div>${s.display_name}</div>
                <div style="font-size:10px;color:var(--muted)">${s.alias}</div>
              </div>
              <div style="text-align:right">
                <div style="font-size:11px;font-family:var(--mono);color:${color}">${txt}</div>
                <div style="font-size:11px;font-family:var(--mono);color:var(--yellow)">${cntTxt}</div>
              </div>
            </div>
          `;
        }).join('');
      } catch(e){$('alert-status-list').innerHTML='<div class="empty"><p>ไม่สามารถโหลดสถานะได้</p></div>';}
    }

    let _renameAlias=null;
    function showRenameModal(alias,currentName){
      _renameAlias=alias;
      $('modal-name-input').value=(currentName&&currentName!==alias)?currentName:'';
      $('modal-name-input').placeholder=alias;
      $('modal-overlay').style.display='flex';
      setTimeout(()=>$('modal-name-input').focus(),50);
    }
    function closeModal(){$('modal-overlay').style.display='none';_renameAlias=null;}

    async function doRename(){
      if(!_renameAlias) return;
      const name=$('modal-name-input').value.trim();
      await fetch(`${API}/api/accounts/${_renameAlias}/rename`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({display_name:name})});
      closeModal();showToast('✓ ตั้งชื่อแล้ว');loadOverview();
    }

    async function toggleAccount(alias){
      await fetch(`${API}/api/accounts/${alias}/toggle`,{method:'PUT'});
      loadOverview();showToast('✓ เปลี่ยนสถานะ Account แล้ว');
    }

    async function deleteAccount(alias){
      if(!confirm('ยืนยันลบ Account "'+alias+'" และข้อมูลทั้งหมด?\nไม่สามารถกู้คืนได้!')) return;
      await fetch(`${API}/api/accounts/${alias}`,{method:'DELETE'});
      if(selectedAlias===alias){selectedAlias=null;$('detail-panel').style.display='none';}
      showToast('✓ ลบ Account แล้ว','var(--red)');
      loadOverview();loadSettings();
    }

    // === PNL CALENDAR TAB ===
    let pnlYearlyCache = null; // Cache for the selected year's data
    let pnlSelectedYear = new Date().getFullYear();
    let pnlSelectedMonth = new Date().getMonth(); // 0-11
    let pnlSelectedAlias = "";

    async function loadPnlTab(forceRefresh = false) {
      const select = $('pnl-account-sel');
      if (!select) return;
      
      const alias = select.value;
      if (!alias) {
        $('pnl-calendar-grid').innerHTML = '<div class="empty" style="grid-column: 1/-1;"><p>กรุณาเลือก Account เพื่อดูข้อมูลกำไร/ขาดทุน</p></div>';
        $('pnl-yearly-table-body').innerHTML = '<tr><td colspan="5" class="empty" style="text-align:center">กรุณาเลือก Account</td></tr>';
        $('pnl-stats-month-name').textContent = '—';
        $('pnl-stat-net-profit').textContent = '—';
        $('pnl-stat-withdrawals').textContent = '—';
        $('pnl-stat-winrate').textContent = '—';
        $('pnl-stat-avg-profit').textContent = '—';
        $('pnl-stat-best-day').textContent = '—';
        $('pnl-stat-worst-day').textContent = '—';
        $('pnl-stats-year-val').textContent = '—';
        return;
      }
      
      // Populate Year Select if empty
      const yearSelect = $('pnl-year-sel');
      if (yearSelect && yearSelect.options.length === 0) {
        const currYear = new Date().getFullYear();
        let yearOpts = "";
        for (let y = currYear - 3; y <= currYear + 1; y++) {
          yearOpts += `<option value="${y}" ${y === currYear ? 'selected' : ''}>${y}</option>`;
        }
        yearSelect.innerHTML = yearOpts;
        pnlSelectedYear = currYear;
      }
      
      const year = parseInt(yearSelect.value) || new Date().getFullYear();
      
      // If year or alias changed, or force refresh
      if (forceRefresh || pnlSelectedAlias !== alias || pnlSelectedYear !== year || !pnlYearlyCache) {
        pnlSelectedAlias = alias;
        pnlSelectedYear = year;
        
        // Render spinner
        $('pnl-calendar-grid').innerHTML = '<div class="empty" style="grid-column: 1/-1;"><div class="spinner"></div><p>กำลังโหลดข้อมูล...</p></div>';
        
        try {
          pnlYearlyCache = await fetchJSON(`${API}/api/pnl/calendar/${alias}?year=${year}`);
        } catch (e) {
          console.error(e);
          $('pnl-calendar-grid').innerHTML = '<div class="empty" style="grid-column: 1/-1;"><p style="color:var(--red)">เกิดข้อผิดพลาดในการโหลดข้อมูล</p></div>';
          return;
        }
      }
      
      renderPnlCalendar();
      calculatePnlStats();
    }

    function changeMonth(dir) {
      pnlSelectedMonth += dir;
      if (pnlSelectedMonth < 0) {
        pnlSelectedMonth = 11;
        pnlSelectedYear--;
        const yearSelect = $('pnl-year-sel');
        if (yearSelect) {
          yearSelect.value = pnlSelectedYear;
        }
        loadPnlTab(true); // Need to fetch new year data
        return;
      } else if (pnlSelectedMonth > 11) {
        pnlSelectedMonth = 0;
        pnlSelectedYear++;
        const yearSelect = $('pnl-year-sel');
        if (yearSelect) {
          yearSelect.value = pnlSelectedYear;
        }
        loadPnlTab(true); // Need to fetch new year data
        return;
      }
      
      renderPnlCalendar();
      calculatePnlStats();
    }

    function renderPnlCalendar() {
      const grid = $('pnl-calendar-grid');
      if (!grid || !pnlYearlyCache || !pnlYearlyCache.days) return;
      
      const monthNames = [
        "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
        "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
      ];
      
      $('pnl-month-display').textContent = `${monthNames[pnlSelectedMonth]} ${pnlSelectedYear}`;
      $('pnl-stats-month-name').textContent = monthNames[pnlSelectedMonth];
      $('pnl-stats-year-val').textContent = pnlSelectedYear;
      
      grid.innerHTML = '';
      
      // Calculate first day of the month and total days
      const firstDayIdx = new Date(pnlSelectedYear, pnlSelectedMonth, 1).getDay(); // 0 (Sun) to 6 (Sat)
      const totalDays = new Date(pnlSelectedYear, pnlSelectedMonth + 1, 0).getDate();
      
      // Get previous month's trailing days
      const prevMonthTotalDays = new Date(pnlSelectedYear, pnlSelectedMonth, 0).getDate();
      
      // Create a lookup map for profit/loss by date string (YYYY-MM-DD)
      const dayDataMap = {};
      pnlYearlyCache.days.forEach(d => {
        dayDataMap[d.date] = d;
      });
      
      const todayStr = toBangkokLocalDateString(new Date());

      // 1. Render prev month padding days
      for (let i = firstDayIdx - 1; i >= 0; i--) {
        const dayNum = prevMonthTotalDays - i;
        const tempDate = new Date(pnlSelectedYear, pnlSelectedMonth - 1, dayNum);
        const dateStr = toBangkokLocalDateString(tempDate);
        const isWeekend = tempDate.getDay() === 0 || tempDate.getDay() === 6;
        
        const cell = document.createElement('div');
        cell.className = `pnl-day-cell other-month${isWeekend ? ' weekend' : ''}`;
        
        let valHtml = '';
        const dd0 = dayDataMap[dateStr];
        if (dd0 && dd0.has_data && ((dd0.profit || 0) !== 0 || (dd0.max_dd_float || 0) > 0)) {
          const profit = dd0.profit;
          const cls = profit > 0 ? 'pnl-pos' : (profit < 0 ? 'pnl-neg' : '');
          valHtml = `<div class="day-val ${cls}">${profit > 0 ? '+' : ''}${fmt(profit)}</div>` + dayExtraHtml(dd0, true);
        }
        
        cell.innerHTML = `
          <div class="day-num">${dayNum}</div>
          ${valHtml}
        `;
        grid.appendChild(cell);
      }
      
      // 2. Render current month days
      for (let day = 1; day <= totalDays; day++) {
        const tempDate = new Date(pnlSelectedYear, pnlSelectedMonth, day);
        const dateStr = toBangkokLocalDateString(tempDate);
        const isWeekend = tempDate.getDay() === 0 || tempDate.getDay() === 6;
        
        const cell = document.createElement('div');
        let cellClass = 'pnl-day-cell';
        if (isWeekend) cellClass += ' weekend';
        if (dateStr === todayStr) cellClass += ' today';
        
        let valHtml = '';
        const dayData = dayDataMap[dateStr];
        
        if (dayData && dayData.has_data) {
          const profit = dayData.profit;
          let profitHtml = '';
          if (profit > 0) {
            cellClass += ' profit-pos';
            profitHtml = `<div class="day-val">${profit > 0 ? '+' : ''}${fmt(profit)}</div>`;
          } else if (profit < 0) {
            cellClass += ' profit-neg';
            profitHtml = `<div class="day-val">${fmt(profit)}</div>`;
          } else {
            profitHtml = `<div class="day-val" style="color:var(--muted)">0.00</div>`;
          }
          const maxDd = dayData.max_dd || 0;
          const maxDdAmt = dayData.max_dd_amt || 0;
          const maxLots = dayData.max_lots || 0;
          valHtml = profitHtml + dayExtraHtml(dayData, false);
        } else {
          valHtml = `<div class="day-val" style="color:var(--muted); font-size:9px;">—</div>`;
        }
        
        cell.className = cellClass;
        cell.title = dayData
          ? `Balance: ${fmt(dayData.balance)}\nWithdrawal: ${fmt(dayData.withdrawal)}\nDeposit: ${fmt(dayData.net_deposit)}\n` +
            `Max DD (floating จาก EA): ${fmt(dayData.max_dd_float)}\nLots ตอน DD สูงสุด: ${fmt(dayData.max_dd_float_lots,2)}\n` +
            `Balance DD: ${fmt(dayData.max_dd_amt)} (${fmt(dayData.max_dd,1)}%)`
          : '';
        cell.innerHTML = `
          <div class="day-num">${day}</div>
          ${valHtml}
        `;
        grid.appendChild(cell);
      }
      
      // 3. Render next month padding days to fill the row (42 cells total for 6 rows)
      const totalCellsRendered = firstDayIdx + totalDays;
      const remainingCells = (7 - (totalCellsRendered % 7)) % 7;
      
      for (let day = 1; day <= remainingCells; day++) {
        const tempDate = new Date(pnlSelectedYear, pnlSelectedMonth + 1, day);
        const dateStr = toBangkokLocalDateString(tempDate);
        const isWeekend = tempDate.getDay() === 0 || tempDate.getDay() === 6;
        
        const cell = document.createElement('div');
        cell.className = `pnl-day-cell other-month${isWeekend ? ' weekend' : ''}`;
        
        let valHtml = '';
        const dd0 = dayDataMap[dateStr];
        if (dd0 && dd0.has_data && ((dd0.profit || 0) !== 0 || (dd0.max_dd_float || 0) > 0)) {
          const profit = dd0.profit;
          const cls = profit > 0 ? 'pnl-pos' : (profit < 0 ? 'pnl-neg' : '');
          valHtml = `<div class="day-val ${cls}">${profit > 0 ? '+' : ''}${fmt(profit)}</div>` + dayExtraHtml(dd0, true);
        }
        
        cell.innerHTML = `
          <div class="day-num">${day}</div>
          ${valHtml}
        `;
        grid.appendChild(cell);
      }
    }

    function toBangkokLocalDateString(dateObj) {
      // Return YYYY-MM-DD in Bangkok timezone
      const formatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Bangkok',
        year: 'numeric', month: '2-digit', day: '2-digit'
      });
      return formatter.format(dateObj);
    }

    function calculatePnlStats() {
      if (!pnlYearlyCache || !pnlYearlyCache.days) return;
      
      const monthNames = [
        "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
        "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
      ];
      
      const sortedDays = [...pnlYearlyCache.days].sort((a,b)=>a.date.localeCompare(b.date));
      
      // Calculate daily withdrawal/deposit changes for the year
      let lastW = pnlYearlyCache.baseline_withdrawal || 0;
      let lastD = pnlYearlyCache.baseline_deposit || 0;
      sortedDays.forEach(d => {
        const changeW = d.withdrawal - lastW;
        d.dailyWithdrawalChange = changeW > 0 ? changeW : 0;
        lastW = d.withdrawal;
        
        const changeD = (d.net_deposit || 0) - lastD;
        d.dailyDepositChange = changeD > 0 ? changeD : 0;
        lastD = (d.net_deposit || 0);
      });
      
      // Month calculation
      const targetMonthStr = String(pnlSelectedMonth + 1).padStart(2, '0');
      const monthPrefix = `${pnlSelectedYear}-${targetMonthStr}`;
      const monthlyDays = sortedDays.filter(d => d.date.startsWith(monthPrefix));
      
      let netProfit = 0.0;
      let totalW = 0.0;
      let totalD = 0.0;
      let winDays = 0;
      let lossDays = 0;
      let tradingDays = 0;
      let bestProfit = -Infinity;
      let bestDate = "—";
      let worstProfit = Infinity;
      let worstDate = "—";
      
      monthlyDays.forEach(d => {
        if (d.has_data) {
          tradingDays++;
          netProfit += d.profit;
          totalW += d.dailyWithdrawalChange;
          totalD += d.dailyDepositChange;
          
          if (d.profit > 0) {
            winDays++;
            if (d.profit > bestProfit) {
              bestProfit = d.profit;
              bestDate = d.date;
            }
          } else if (d.profit < 0) {
            lossDays++;
            if (d.profit < worstProfit) {
              worstProfit = d.profit;
              worstDate = d.date;
            }
          }
        }
      });
      
      // Render monthly stats
      const netProfitEl = $('pnl-stat-net-profit');
      netProfitEl.textContent = fmt(netProfit);
      netProfitEl.className = 'val ' + (netProfit > 0 ? 'pnl-pos' : netProfit < 0 ? 'pnl-neg' : '');
      
      $('pnl-stat-withdrawals').textContent = fmt(totalW);
      $('pnl-stat-deposits').textContent = fmt(totalD);
      
      const winRate = tradingDays > 0 ? ((winDays / tradingDays) * 100).toFixed(1) + '%' : '0.0%';
      $('pnl-stat-winrate').textContent = `${winRate} (${winDays} วันชนะ / ${lossDays} วันแพ้)`;
      
      const avgProfit = tradingDays > 0 ? netProfit / tradingDays : 0;
      const avgProfitEl = $('pnl-stat-avg-profit');
      avgProfitEl.textContent = fmt(avgProfit);
      avgProfitEl.className = 'val ' + (avgProfit > 0 ? 'pnl-pos' : avgProfit < 0 ? 'pnl-neg' : '');
      
      $('pnl-stat-best-day').textContent = bestProfit > -Infinity ? (bestProfit > 0 ? '+' : '') + fmt(bestProfit) + ` (${bestDate.substring(8, 10)})` : '—';
      $('pnl-stat-worst-day').textContent = worstProfit < Infinity ? fmt(worstProfit) + ` (${worstDate.substring(8, 10)})` : '—';

      // Max DD (floating) ของเดือน — จากข้อมูลที่ EA ส่งมา
      let mMaxDdFloat = 0, mMaxDdFloatLots = 0, mMaxDdDate = '';
      monthlyDays.forEach(d => {
        if (d.has_data && (d.max_dd_float || 0) > mMaxDdFloat) {
          mMaxDdFloat = d.max_dd_float;
          mMaxDdFloatLots = d.max_dd_float_lots || 0;
          mMaxDdDate = d.date;
        }
      });
      const mDdEl = $('pnl-stat-max-dd');
      if (mDdEl) {
        mDdEl.textContent = mMaxDdFloat > 0
          ? `${fmt(mMaxDdFloat)} (L ${fmt(mMaxDdFloatLots,2)}) · วันที่ ${mMaxDdDate.substring(8, 10)}`
          : '—';
      }
      
      // 2. Render Annual Summary Table
      let yearlyTableHtml = '';
      let yTotalTradingDays = 0;
      let yTotalWinDays = 0;
      let yTotalLossDays = 0;
      let yTotalW = 0.0;
      let yTotalD = 0.0;
      let yTotalProfit = 0.0;
      
      for (let m = 0; m < 12; m++) {
        const mPrefix = `${pnlSelectedYear}-${String(m + 1).padStart(2, '0')}`;
        const mDays = sortedDays.filter(d => d.date.startsWith(mPrefix));
        
        let mProfit = 0.0;
        let mW = 0.0;
        let mD = 0.0;
        let mWin = 0;
        let mLoss = 0;
        let mTrading = 0;
        
        mDays.forEach(d => {
          if (d.has_data) {
            mTrading++;
            mProfit += d.profit;
            mW += d.dailyWithdrawalChange;
            mD += d.dailyDepositChange;
            if (d.profit > 0) mWin++;
            else if (d.profit < 0) mLoss++;
          }
        });
        
        // Sum annuals
        yTotalTradingDays += mTrading;
        yTotalWinDays += mWin;
        yTotalLossDays += mLoss;
        yTotalW += mW;
        yTotalD += mD;
        yTotalProfit += mProfit;
        
        const isCurrentMonth = m === pnlSelectedMonth;
        const rowStyle = isCurrentMonth ? 'style="background: rgba(0, 212, 255, 0.08); font-weight: 600;"' : '';
        
        const profitCls = mProfit > 0 ? 'pnl-pos' : mProfit < 0 ? 'pnl-neg' : '';
        yearlyTableHtml += `
          <tr ${rowStyle} onclick="selectMonth(${m})" style="cursor:pointer">
            <td style="text-align:left; color:var(--text)">${monthNames[m]} ${isCurrentMonth ? '📌' : ''}</td>
            <td>${mTrading} วัน</td>
            <td><span class="pnl-pos">${mWin}</span> / <span class="pnl-neg">${mLoss}</span></td>
            <td style="color:${mD > 0 ? 'var(--accent)' : 'var(--muted)'}">${fmt(mD)}</td>
            <td style="color:${mW > 0 ? 'var(--yellow)' : 'var(--muted)'}">${fmt(mW)}</td>
            <td class="${profitCls}" style="font-weight:600">${mProfit > 0 ? '+' : ''}${fmt(mProfit)}</td>
          </tr>
        `;
      }
      
      $('pnl-yearly-table-body').innerHTML = yearlyTableHtml;
      
      // Footer annual summaries
      $('pnl-total-days').textContent = `${yTotalTradingDays} วัน`;
      $('pnl-total-winloss').innerHTML = `<span class="pnl-pos">${yTotalWinDays}</span> / <span class="pnl-neg">${yTotalLossDays}</span>`;
      $('pnl-total-deposit').textContent = fmt(yTotalD);
      $('pnl-total-withdrawal').textContent = fmt(yTotalW);
      
      const yProfitEl = $('pnl-total-profit');
      yProfitEl.textContent = (yTotalProfit > 0 ? '+' : '') + fmt(yTotalProfit);
      yProfitEl.className = yTotalProfit > 0 ? 'pnl-pos' : yTotalProfit < 0 ? 'pnl-neg' : '';
    }

    function selectMonth(mIndex) {
      pnlSelectedMonth = mIndex;
      renderPnlCalendar();
      calculatePnlStats();
      // Scroll smoothly to top of calendar
      $('pnl-month-display').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();});
    loadOverview();