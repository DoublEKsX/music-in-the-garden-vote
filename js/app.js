/**
 * Music in the Garden (Full Band Edition) — Interactive App Controller
 * Manages voting flow, PromptPay/Custom QR rendering, multi-region slip Mini-QR scanning,
 * duplicate slip guard, live stage mode, and organizer admin dashboard.
 */
(function () {
  'use strict';

  const Store = window.BandStore;
  const SlipEngine = window.PromptPaySlip;

  // Detect Subdomain Role: 'vote' | 'admin' | 'stage' | 'all'
  function detectSiteMode() {
    const host = (window.location.hostname || '').toLowerCase();
    const params = new URLSearchParams(window.location.search);
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '' || host.endsWith('.localhost');

    // Explicit subdomain rules (supports both custom domains AND .vercel.app subdomains!)
    if (host.startsWith('admin.') || host.includes('-admin.')) return 'admin';
    if (host.startsWith('stage.') || host.includes('-stage.')) return 'stage';
    if (host.startsWith('vote.') || host.includes('-vote.')) return 'vote';

    // Local preview helper: ?mode=vote|admin|stage
    if (isLocal) {
      const q = (params.get('mode') || '').toLowerCase();
      if (q === 'admin' || q === 'stage' || q === 'vote') return q;
      return 'all';
    }

    // Any other production hostname defaults strictly to public voting (Admin hidden!)
    return 'vote';
  }

  function getSiblingSubdomainUrl(targetMode) {
    const { protocol, hostname, port } = window.location;
    const host = (hostname || '').toLowerCase();
    const portPart = port ? ':' + port : '';

    if (host === 'localhost' || host === '127.0.0.1') {
      return `${protocol}//${host}${portPart}/?mode=${targetMode}`;
    }
    if (host.endsWith('.vercel.app')) {
      const base = host.replace(/-(admin|vote|stage)\.vercel\.app$/, '').replace(/\.vercel\.app$/, '');
      return `${protocol}//${base}-${targetMode}.vercel.app/`;
    }
    const stripped = host.replace(/^(admin|vote|stage)\./, '');
    return `${protocol}//${targetMode}.${stripped}${portPart}/`;
  }

  const SITE_MODE = detectSiteMode();

  // Ephemeral UI State
  const ui = {
    siteMode: SITE_MODE,
    currentView: SITE_MODE === 'admin' ? 'admin' : SITE_MODE === 'stage' ? 'stage' : 'vote',
    bandSearch: '',
    bandSort: 'votes',
    adminUnlocked: false,
    adminTab: 'slips',
    txFilter: 'all',
    modalOpen: false,
    modalStep: 1,
    selectedBandId: null,
    selectedAmount: 100,
    lastSubmittedSlip: null, // Saved so user can test duplicate-slip rejection in 1 click
    pendingCustomQrDataUrl: null,
    // Current scanned slip state in Step 3
    slipScan: {
      ready: false,
      canSubmit: false,
      willBePending: false,
      dataUrl: '',
      imageHash: '',
      bankName: '',
      bankShort: '',
      transRef: '',
      qrRaw: '',
      crcValid: null,
      verifyMethod: '',
      duplicateTx: null,
      apiVerifiedAmount: null,
    },
  };

  // ==================== HELPERS ====================
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString('th-TH');
  }

  function formatBaht(n, decimals) {
    return Number(n || 0).toLocaleString('th-TH', {
      minimumFractionDigits: decimals || 0,
      maximumFractionDigits: decimals || 0,
    });
  }

  function formatTime(ts) {
    const d = new Date(ts);
    return d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function maskRef(ref) {
    if (!ref) return 'รอแอดมินตรวจ';
    const s = String(ref);
    if (s.length <= 10) return s;
    return s.slice(0, 6) + '••••' + s.slice(-5);
  }

  function showToast(message, type) {
    const container = $('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type ? 'toast-' + type : '');
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('อ่านไฟล์รูปภาพไม่สำเร็จ'));
      reader.readAsDataURL(file);
    });
  }

  /**
   * Compress slip image to a neat preview DataURL for localStorage/server storage
   */
  async function createSlipThumbnail(dataUrl, maxDim) {
    try {
      const img = await SlipEngine.loadImage(dataUrl);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const scale = Math.min(1, (maxDim || 460) / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.76);
    } catch (_) {
      return '';
    }
  }

  /**
   * Render payment QR into any container (Custom Uploaded QR or Generated PromptPay EMVCo QR)
   */
  function renderPaymentQRInto(container, amount, size) {
    const state = Store.getState();
    container.innerHTML = '';

    if (state.payment.qrMode === 'custom' && state.payment.customQrDataUrl) {
      const img = document.createElement('img');
      img.src = state.payment.customQrDataUrl;
      img.alt = 'QR Code รับเงินโหวต';
      container.appendChild(img);
      return { mode: 'custom', element: img };
    }

    const useAmount = state.payment.lockAmountInQr && Number(amount) > 0 ? Number(amount) : null;
    const payload = SlipEngine.generatePromptPayPayload(state.payment.promptPayId, useAmount);
    const canvas = document.createElement('canvas');
    SlipEngine.renderQRToCanvas(canvas, payload, {
      size: size || 224,
      margin: 12,
      dark: '#112240',
      light: '#FFFFFF',
    });
    container.appendChild(canvas);
    return { mode: 'promptpay', element: canvas, payload, lockedAmount: useAmount };
  }

  // ==================== SUBDOMAIN SHELL & ROUTING ====================
  function applySiteModeChrome() {
    document.body.dataset.siteMode = SITE_MODE;
    const navTabs = document.querySelector('.nav-tabs');
    const adminNavBtn = document.querySelector('.nav-tab[data-nav="admin"]');
    const stageNavBtn = document.querySelector('.nav-tab[data-nav="stage"]');
    const voteNavBtn = document.querySelector('.nav-tab[data-nav="vote"]');
    const lbNavBtn = document.querySelector('.nav-tab[data-nav="leaderboard"]');
    const navVoteCta = document.querySelector('.nav-actions [data-action="open-vote-modal"]');
    const adminSection = $('view-admin');

    if (SITE_MODE === 'vote') {
      // Public Voting Subdomain: completely hide & remove Admin UI!
      if (adminNavBtn) adminNavBtn.remove();
      if (adminSection) adminSection.remove();
      document.title = 'MUSIC IN THE GARDEN — Full Band Live Voting';
    } else if (SITE_MODE === 'stage') {
      // Dedicated Big Screen Projector Subdomain
      if (adminNavBtn) adminNavBtn.remove();
      if (adminSection) adminSection.remove();
      if (voteNavBtn) voteNavBtn.classList.add('hidden');
      if (lbNavBtn) lbNavBtn.classList.add('hidden');
      if (navVoteCta) navVoteCta.classList.add('hidden');
      document.title = 'STAGE LIVE — MUSIC IN THE GARDEN';
    } else if (SITE_MODE === 'admin') {
      // Dedicated Organizer Admin Subdomain
      if (voteNavBtn) voteNavBtn.classList.add('hidden');
      if (lbNavBtn) lbNavBtn.classList.add('hidden');
      if (stageNavBtn) stageNavBtn.classList.add('hidden');
      if (navVoteCta) navVoteCta.classList.add('hidden');
      if (navTabs) {
        const voteUrl = getSiblingSubdomainUrl('vote');
        const stageUrl = getSiblingSubdomainUrl('stage');
        navTabs.insertAdjacentHTML(
          'beforeend',
          `<a class="nav-tab" href="${escapeHtml(voteUrl)}" target="_blank" rel="noopener">🌸 หน้าโหวต ↗</a>
           <a class="nav-tab" href="${escapeHtml(stageUrl)}" target="_blank" rel="noopener">📺 จอเวที ↗</a>`
        );
      }
      document.title = 'SMO ADMIN — MUSIC IN THE GARDEN';
    }

    renderMobileBottomNav();
  }

  function renderMobileBottomNav() {
    const dock = $('mobile-bottom-nav');
    if (!dock) return;

    if (SITE_MODE === 'admin') {
      dock.innerHTML = `
        <button type="button" class="mob-nav-item active" data-admin-tab="slips">
          <span class="mob-nav-icon">🧾</span><span>สลิป</span>
          <span id="mob-pending-badge" class="mob-badge hidden">0</span>
        </button>
        <button type="button" class="mob-nav-item" data-admin-tab="qr">
          <span class="mob-nav-icon">📱</span><span>QR</span>
        </button>
        <button type="button" class="mob-nav-item" data-admin-tab="pricing">
          <span class="mob-nav-icon">🏷️</span><span>โปรฯ</span>
        </button>
        <button type="button" class="mob-nav-item" data-admin-tab="bands">
          <span class="mob-nav-icon">🎸</span><span>วง</span>
        </button>
        <button type="button" class="mob-nav-item" data-admin-tab="system">
          <span class="mob-nav-icon">🛡️</span><span>ตั้งค่า</span>
        </button>
      `;
    } else if (SITE_MODE === 'stage') {
      const voteUrl = getSiblingSubdomainUrl('vote');
      dock.innerHTML = `
        <button type="button" class="mob-nav-item active" data-nav="stage">
          <span class="mob-nav-icon">📺</span><span>จอเวทีสด</span>
        </button>
        <button type="button" class="mob-nav-item" data-action="stage-fullscreen">
          <span class="mob-nav-icon">⛶</span><span>เต็มจอ</span>
        </button>
        <a class="mob-nav-item mob-fab" href="${escapeHtml(voteUrl)}" target="_blank" rel="noopener">
          <span class="mob-nav-icon">🌸</span><span>ไปหน้าโหวต</span>
        </a>
      `;
    } else if (SITE_MODE === 'vote') {
      dock.innerHTML = `
        <button type="button" class="mob-nav-item active" data-nav="vote">
          <span class="mob-nav-icon">🌸</span><span>หน้าแรก</span>
        </button>
        <button type="button" class="mob-nav-item" data-nav="leaderboard">
          <span class="mob-nav-icon">🏆</span><span>อันดับ</span>
        </button>
        <button type="button" class="mob-nav-item mob-fab" data-action="open-vote-modal">
          <span class="mob-nav-icon">🔥</span><span>โหวตเลย</span>
        </button>
        <button type="button" class="mob-nav-item" data-action="scroll-pricing">
          <span class="mob-nav-icon">🏷️</span><span>แพ็กเกจ</span>
        </button>
        <button type="button" class="mob-nav-item" data-nav="stage">
          <span class="mob-nav-icon">📺</span><span>จอเวที</span>
        </button>
      `;
    } else {
      // Local dev ('all' mode)
      dock.innerHTML = `
        <button type="button" class="mob-nav-item active" data-nav="vote">
          <span class="mob-nav-icon">🌸</span><span>โหวต</span>
        </button>
        <button type="button" class="mob-nav-item" data-nav="leaderboard">
          <span class="mob-nav-icon">🏆</span><span>อันดับ</span>
        </button>
        <button type="button" class="mob-nav-item mob-fab" data-action="open-vote-modal">
          <span class="mob-nav-icon">🔥</span><span>โหวตเลย</span>
        </button>
        <button type="button" class="mob-nav-item" data-nav="stage">
          <span class="mob-nav-icon">📺</span><span>จอเวที</span>
        </button>
        <button type="button" class="mob-nav-item" data-nav="admin">
          <span class="mob-nav-icon">⚙️</span><span>แอดมิน</span>
          <span id="mob-pending-badge" class="mob-badge hidden">0</span>
        </button>
      `;
    }
  }

  function switchView(viewName) {
    // Enforce strict subdomain boundaries
    if ((SITE_MODE === 'vote' || SITE_MODE === 'stage') && viewName === 'admin') {
      return;
    }
    if (SITE_MODE === 'admin' && viewName !== 'admin') {
      window.open(getSiblingSubdomainUrl(viewName === 'stage' ? 'stage' : 'vote'), '_blank', 'noopener');
      return;
    }
    if (SITE_MODE === 'stage' && viewName !== 'stage') {
      window.open(getSiblingSubdomainUrl('vote'), '_blank', 'noopener');
      return;
    }

    ui.currentView = viewName;
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === 'view-' + viewName);
    });
    document.querySelectorAll('.nav-tab, .mob-nav-item[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === viewName);
    });
    if (viewName === 'stage') renderStageView();
    if (viewName === 'leaderboard') renderLeaderboardView();
    if (viewName === 'admin') renderAdminView(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function switchAdminTab(tabName) {
    ui.adminTab = tabName;
    document.querySelectorAll('.admin-subtab, .mob-nav-item[data-admin-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.adminTab === tabName);
    });
    document.querySelectorAll('.admin-tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === 'admin-tab-' + tabName);
    });
    if (tabName === 'qr') renderAdminQrPreview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ==================== MASTER RENDER ====================
  function renderAll(_state, meta) {
    const state = Store.getState();
    if (!state) return;
    const isBg = Boolean(meta && meta.background);

    const totalVotes = Store.getTotalVotes();
    const pendingCount = state.transactions.filter((t) => t.status === 'pending').length;

    // Navbar & Hero Meta
    $('nav-event-name').textContent = state.event.name;
    $('nav-total-votes').textContent = formatNumber(totalVotes);

    [$('nav-pending-badge'), $('mob-pending-badge')].forEach((badgeEl) => {
      if (!badgeEl) return;
      if (pendingCount > 0) {
        badgeEl.textContent = pendingCount;
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.classList.add('hidden');
      }
    });

    $('hero-organizer').textContent = state.event.organizer || 'ENG • SMO คณะวิศวกรรมศาสตร์';
    $('hero-tagline').textContent = `“ ${state.event.tagline || 'ALL MUSIC IS BEAUTIFUL'} ”`;
    $('hero-date').textContent = state.event.dateLabel || '5 February 2027';
    $('hero-subtitle').textContent = state.event.subtitle;

    const syncChip = $('hero-sync-chip');
    if (Store.isServerSynced()) {
      const storage = Store.getStorageType();
      syncChip.textContent = storage === 'vercel-blob' ? '● Cloud Live Synced' : '● Server Synced';
      syncChip.classList.add('synced');
    } else {
      syncChip.textContent = 'Offline / Browser Mode';
      syncChip.classList.remove('synced');
    }

    $('hero-total-votes').textContent = formatNumber(totalVotes);
    $('hero-band-count').textContent = formatNumber(state.bands.length);
    $('hero-base-rate').innerHTML = `${formatNumber(state.pricing.basePricePerVote)}฿<small>/โหวต</small>`;

    // Milestone bar
    const goal = Math.max(1, Number(state.event.milestoneGoal) || 1000);
    const pct = Math.min(100, Math.round((totalVotes / goal) * 1000) / 10);
    $('milestone-current').textContent = formatNumber(totalVotes);
    $('milestone-goal').textContent = formatNumber(goal);
    $('milestone-fill').style.width = pct + '%';
    $('milestone-reward').textContent =
      totalVotes >= goal
        ? '🎉 ปลดล็อกเป้าหมายสำเร็จแล้ว! ' + state.event.milestoneReward
        : state.event.milestoneReward;

    // Promo Banner & Feature Cards
    renderPromoStatus();

    // Main Vote View Sections
    renderPodium();
    renderBandsGrid();
    renderPricingShowcase();
    renderLiveFeed();

    // Secondary Views if open
    if (ui.currentView === 'leaderboard') renderLeaderboardView();
    if (ui.currentView === 'stage') renderStageView();
    if (ui.currentView === 'admin') renderAdminView(isBg);

    // Refresh modal if open on Step 1 (only when not mid-typing)
    if (ui.modalOpen && ui.modalStep === 1 && !isBg) {
      renderModalStep1();
    }
  }

  function renderPromoStatus() {
    const state = Store.getState();
    const hh = state.promotions.happyHour;
    const eb = state.promotions.earlyBird;
    const hhActive = Boolean(hh.enabled && (!hh.endsAt || Date.now() <= hh.endsAt));
    const ebActive = Boolean(eb.enabled);

    const banner = $('promo-banner');
    const titleEl = $('promo-banner-title');
    const descEl = $('promo-banner-desc');
    const cdEl = $('promo-countdown');

    if (hhActive) {
      banner.classList.remove('hidden');
      titleEl.textContent = `✨ GOLDEN HOUR ENCORE คะแนนคูณ ${hh.multiplier}!`;
      descEl.textContent = ebActive
        ? `รวมโบนัส Early Bloom +${eb.bonusPercent}% ทุกแพ็กเกจ!`
        : hh.description;
      if (hh.endsAt) {
        cdEl.classList.remove('hidden');
        updateCountdownText();
      } else {
        cdEl.classList.add('hidden');
      }
    } else if (ebActive) {
      banner.classList.remove('hidden');
      titleEl.textContent = `🌷 EARLY BLOOM โหวตไวรับโบนัสเพิ่ม +${eb.bonusPercent}%!`;
      descEl.textContent = eb.description;
      cdEl.classList.add('hidden');
    } else {
      banner.classList.add('hidden');
    }

    // Promo cards status pills
    const hhPill = $('promo-status-hh');
    const hhCard = $('promo-card-hh');
    if (hhActive) {
      hhPill.textContent = `กำลังเปิดใช้งาน (×${hh.multiplier})`;
      hhPill.className = 'status-pill status-hot';
      hhCard.classList.add('promo-active');
    } else {
      hhPill.textContent = 'รอเปิดช่วงนาทีทอง';
      hhPill.className = 'status-pill status-standby';
      hhCard.classList.remove('promo-active');
    }

    const ebPill = $('promo-status-eb');
    const ebCard = $('promo-card-eb');
    if (ebActive) {
      ebPill.textContent = `กำลังเปิดใช้งาน (+${eb.bonusPercent}%)`;
      ebPill.className = 'status-pill status-live';
      ebCard.classList.add('promo-active');
    } else {
      ebPill.textContent = 'ตามรอบเวลา';
      ebPill.className = 'status-pill status-standby';
      ebCard.classList.remove('promo-active');
    }

    $('promo-shoutout-min').textContent = formatNumber(state.pricing.shoutoutMinAmount);
    $('pricing-base-text').textContent = `${formatNumber(state.pricing.basePricePerVote)} บาท = 1 โหวต`;
    $('pricing-min-text').textContent = formatNumber(state.payment.minAmount);
  }

  function updateCountdownText() {
    const state = Store.getState();
    if (!state) return;
    const hh = state.promotions.happyHour;
    const cdEl = $('promo-countdown');
    if (!hh.enabled || !hh.endsAt || !cdEl) return;

    const diff = hh.endsAt - Date.now();
    if (diff <= 0) {
      hh.enabled = false;
      hh.endsAt = null;
      Store.commit();
      return;
    }
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    cdEl.textContent = `เหลือเวลา ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function renderPodium() {
    const sorted = Store.getSortedBands();
    const total = Math.max(1, Store.getTotalVotes());
    const top3 = sorted.slice(0, 3);
    const medals = ['👑 อันดับ 1 ผู้นำ', '🥈 อันดับ 2', '🥉 อันดับ 3'];

    $('podium-grid').innerHTML = top3
      .map((band, i) => {
        const share = ((band.votes / total) * 100).toFixed(1);
        return `
          <article class="podium-card rank-${i + 1}">
            <span class="podium-rank-badge">${medals[i]}</span>
            <div class="podium-top">
              <img class="podium-poster" src="${band.poster}" alt="${escapeHtml(band.name)}" />
              <div style="min-width:0;">
                <span class="band-num-chip">${escapeHtml(band.number)}</span>
                <h3 class="podium-band-name">${escapeHtml(band.name)}</h3>
                <div class="podium-genre">${escapeHtml(band.genre)}</div>
              </div>
            </div>
            <div class="podium-score-row">
              <div class="podium-votes">${formatNumber(band.votes)} <small>โหวต</small></div>
              <span class="podium-pct">${share}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${share}%; background:${band.color || '#658b28'};"></div>
            </div>
            <button class="btn ${i === 0 ? 'btn-primary' : 'btn-glass'} btn-sm" data-vote-band="${band.id}">
              🌸 โหวตให้ ${escapeHtml(band.number)}
            </button>
          </article>
        `;
      })
      .join('');
  }

  function renderBandsGrid() {
    const state = Store.getState();
    const sortedByVotes = Store.getSortedBands();
    const rankMap = {};
    sortedByVotes.forEach((b, i) => (rankMap[b.id] = i + 1));

    const total = Math.max(1, Store.getTotalVotes());
    const q = ui.bandSearch.trim().toLowerCase();

    let list = [...state.bands];
    if (q) {
      list = list.filter(
        (b) =>
          b.name.toLowerCase().includes(q) ||
          b.genre.toLowerCase().includes(q) ||
          b.song.toLowerCase().includes(q) ||
          b.number.toLowerCase().includes(q)
      );
    }

    if (ui.bandSort === 'votes') {
      list.sort((a, b) => b.votes - a.votes);
    } else {
      list.sort((a, b) => a.number.localeCompare(b.number));
    }

    if (!list.length) {
      $('bands-grid').innerHTML = `<div class="panel-card" style="grid-column:1/-1; text-align:center;">ไม่พบวง Full Band ที่ตรงกับคำค้นหา "${escapeHtml(q)}"</div>`;
      return;
    }

    $('bands-grid').innerHTML = list
      .map((band) => {
        const share = ((band.votes / total) * 100).toFixed(1);
        const rank = rankMap[band.id] || '-';
        return `
          <article class="band-card">
            <div class="band-card-head">
              <img class="band-poster" src="${band.poster}" alt="${escapeHtml(band.name)}" />
              <div class="band-meta">
                <div class="band-badges">
                  <span class="band-num-chip">${escapeHtml(band.number)}</span>
                  <span class="band-rank-chip">อันดับ #${rank}</span>
                </div>
                <h3 class="band-name" title="${escapeHtml(band.name)}">${escapeHtml(band.name)}</h3>
                <div class="band-genre">${escapeHtml(band.genre)}</div>
                <div class="band-song">♪ ${escapeHtml(band.song)}</div>
              </div>
            </div>
            <div class="band-card-body">
              <div class="band-score-bar-row">
                <span class="band-vote-count">${formatNumber(band.votes)} <small class="muted-text">โหวต</small></span>
                <span class="mono muted-text">${share}%</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${share}%; background:${band.color || '#658b28'};"></div>
              </div>
              <button class="btn btn-primary btn-sm" style="width:100%;" data-vote-band="${band.id}">
                🌸 โหวตให้วงนี้
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderPricingShowcase() {
    const state = Store.getState();
    const activePkgs = state.pricing.packages.filter((p) => p.enabled).sort((a, b) => a.amount - b.amount);

    $('promo-packages-grid').innerHTML = activePkgs
      .map((pkg) => {
        const calc = Store.calculateVoteBreakdown(pkg.amount);
        const hasPromoBoost = calc.earlyBirdBonus > 0 || calc.happyHourBonus > 0;
        const shoutoutLabel = calc.unlocksShoutout ? ' • 💌 ขึ้นข้อความเชียร์' : '';
        return `
          <button type="button" class="pkg-card ${pkg.highlight ? 'highlight' : ''}" data-pick-package="${pkg.amount}">
            <div class="pkg-top">
              <span class="pkg-name">${escapeHtml(pkg.name)}</span>
              ${pkg.badge ? `<span class="pkg-badge">${escapeHtml(pkg.badge)}</span>` : ''}
            </div>
            <div class="pkg-price-row">
              <span class="pkg-price">฿${formatNumber(pkg.amount)}</span>
              <span class="pkg-votes-big">${formatNumber(calc.totalVotes)} โหวต</span>
            </div>
            <div class="pkg-breakdown">
              <span>
                ฐาน ${pkg.baseVotes}${pkg.bonusVotes > 0 ? ` + โบนัส ${pkg.bonusVotes}` : ''}${hasPromoBoost ? ` + โปรฯ` : ''}${shoutoutLabel}
              </span>
              <span class="pkg-eff">${calc.effectiveBahtPerVote.toFixed(2)}฿/โหวต</span>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function renderLiveFeed() {
    const state = Store.getState();
    const approved = state.transactions.filter((t) => t.status === 'approved').slice(0, 6);

    if (!approved.length) {
      $('live-feed-grid').innerHTML = `<div class="panel-card" style="grid-column:1/-1; text-align:center;">ยังไม่มีรายการโหวต — เป็นคนแรกที่โหวตเชียร์วงโปรดเลย!</div>`;
      return;
    }

    $('live-feed-grid').innerHTML = approved
      .map((tx) => {
        return `
          <article class="feed-card ${tx.shoutout ? 'has-shoutout' : ''}">
            <div class="feed-top">
              <span class="feed-voter">${escapeHtml(tx.voterName)}</span>
              <span class="feed-votes-pill">+${formatNumber(tx.votes)} โหวต</span>
            </div>
            <div class="feed-band">เชียร์วง <strong>${escapeHtml(tx.bandName)}</strong> • ${escapeHtml(tx.packageName)}</div>
            ${tx.shoutout ? `<div class="feed-shoutout">“${escapeHtml(tx.shoutout)}”</div>` : ''}
            <div class="feed-meta">
              <span>✓ ${escapeHtml(tx.bankShort)} • ${escapeHtml(maskRef(tx.transRef))}</span>
              <span>${formatTime(tx.createdAt)}</span>
            </div>
          </article>
        `;
      })
      .join('');
  }

  // ==================== VIEW 2: LEADERBOARD & PUBLIC LEDGER ====================
  function renderLeaderboardView() {
    const state = Store.getState();
    const sorted = Store.getSortedBands();
    const leaderVotes = sorted.length ? Math.max(1, sorted[0].votes) : 1;
    const total = Math.max(1, Store.getTotalVotes());

    $('full-leaderboard-list').innerHTML = sorted
      .map((b, idx) => {
        const share = ((b.votes / total) * 100).toFixed(1);
        const relWidth = Math.max(4, Math.round((b.votes / leaderVotes) * 100));
        const gap = idx === 0 ? 'ผู้นำอันดับ 1' : `ตามผู้นำ -${formatNumber(sorted[0].votes - b.votes)} โหวต`;
        return `
          <div class="rank-row ${idx < 3 ? 'top-' + (idx + 1) : ''}">
            <div class="rank-num">#${idx + 1}</div>
            <img class="rank-avatar" src="${b.poster}" alt="${escapeHtml(b.name)}" />
            <div style="min-width:0;">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:baseline;">
                <strong>${escapeHtml(b.number)} • ${escapeHtml(b.name)}</strong>
                <span class="mono" style="font-weight:800;">${formatNumber(b.votes)} โหวต</span>
              </div>
              <div class="progress-track" style="margin:6px 0 4px;">
                <div class="progress-fill" style="width:${relWidth}%; background:${b.color || '#658b28'};"></div>
              </div>
              <div style="display:flex; justify-content:space-between; font-size:0.75rem;" class="muted-text">
                <span>${escapeHtml(gap)}</span>
                <span>${share}% ของทั้งหมด</span>
              </div>
            </div>
            <button class="btn btn-primary btn-sm" data-vote-band="${b.id}">โหวต</button>
          </div>
        `;
      })
      .join('');

    const supporters = Store.getTopSupporters(6);
    $('top-supporters-list').innerHTML = supporters.length
      ? supporters
          .map(
            (s, i) => `
          <div class="supporter-row">
            <div>
              <strong>${i === 0 ? '👑 ' : `#${i + 1} `}${escapeHtml(s.name)}</strong>
              <div class="muted-text" style="font-size:0.76rem;">เชียร์ ${escapeHtml(s.favBand)}</div>
            </div>
            <div style="text-align:right;">
              <strong class="mono accent-meadow">+${formatNumber(s.votes)} โหวต</strong>
              <div class="muted-text mono" style="font-size:0.74rem;">฿${formatNumber(s.amount)}</div>
            </div>
          </div>`
          )
          .join('')
      : '<p class="muted-text">ยังไม่มีรายการโหวต</p>';

    const approved = state.transactions.filter((t) => t.status === 'approved').slice(0, 30);
    $('public-ledger-body').innerHTML = approved
      .map(
        (tx) => `
        <tr>
          <td class="mono">${formatTime(tx.createdAt)}</td>
          <td><strong>${escapeHtml(tx.voterName)}</strong></td>
          <td>${escapeHtml(tx.bandName)}</td>
          <td class="mono">${escapeHtml(tx.bankShort)} • ${escapeHtml(maskRef(tx.transRef))}</td>
          <td>${escapeHtml(tx.packageName)}</td>
          <td class="num-col mono accent-meadow"><strong>+${formatNumber(tx.votes)}</strong></td>
          <td><span class="tx-status tx-approved">✓ ยืนยันแล้ว</span></td>
        </tr>`
      )
      .join('');
  }

  // ==================== VIEW 3: STAGE BIG SCREEN ====================
  function renderStageView() {
    const state = Store.getState();
    const sorted = Store.getSortedBands();
    const maxVotes = sorted.length ? Math.max(1, sorted[0].votes) : 1;
    const total = Store.getTotalVotes();

    $('stage-event-title').textContent = state.event.name;
    $('stage-total-votes').textContent = formatNumber(total);

    const hh = state.promotions.happyHour;
    const hhActive = Boolean(hh.enabled && (!hh.endsAt || Date.now() <= hh.endsAt));
    $('stage-hh-alert').classList.toggle('hidden', !hhActive);
    $('stage-hh-mult').textContent = hh.multiplier;

    $('stage-race-bars').innerHTML = sorted
      .map((b, i) => {
        const width = Math.max(6, Math.round((b.votes / maxVotes) * 100));
        return `
          <div class="stage-bar-item">
            <div class="stage-bar-meta">
              <div class="stage-bar-left">
                <span class="stage-bar-rank">#${i + 1}</span>
                <span class="band-num-chip">${escapeHtml(b.number)}</span>
                <span class="stage-bar-name">${escapeHtml(b.name)}</span>
              </div>
              <span class="stage-bar-score">${formatNumber(b.votes)} โหวต</span>
            </div>
            <div class="stage-bar-track">
              <div class="stage-bar-fill" style="width:${width}%; background: linear-gradient(90deg, ${b.color || '#658b28'}, ${b.accent || '#db4c8a'});"></div>
            </div>
          </div>
        `;
      })
      .join('');

    const stageQrBox = $('stage-qr-container');
    if (SITE_MODE === 'stage' && window.location.protocol.startsWith('http')) {
      const voteUrl = getSiblingSubdomainUrl('vote');
      stageQrBox.innerHTML = '';
      const qrCanvas = document.createElement('canvas');
      SlipEngine.renderQRToCanvas(qrCanvas, voteUrl, { size: 196, margin: 10, dark: '#1e293b', light: '#FFFFFF' });
      stageQrBox.appendChild(qrCanvas);
      $('stage-qr-account').textContent = voteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
    } else {
      renderPaymentQRInto(stageQrBox, null, 196);
      $('stage-qr-account').textContent = state.payment.accountName;
    }

    const cheers = state.transactions
      .filter((t) => t.status === 'approved' && t.shoutout)
      .slice(0, 4);
    $('stage-shoutout-box').innerHTML = cheers.length
      ? cheers
          .map(
            (c) => `
          <div class="stage-shoutout-item">
            <div><strong>${escapeHtml(c.voterName)}</strong> → <span class="accent-meadow">${escapeHtml(c.bandName)}</span> (+${formatNumber(c.votes)})</div>
            <div style="margin-top:4px;">“${escapeHtml(c.shoutout)}”</div>
          </div>`
          )
          .join('')
      : '<p class="muted-text">โหวตตั้งแต่ 100฿ ขึ้นไป เพื่อส่งข้อความเชียร์ขึ้นจอเวที!</p>';
  }

  // ==================== 3-STEP VOTING MODAL ====================
  function openVoteModal(bandId, presetAmount) {
    const state = Store.getState();
    if (!state.bands.length) {
      showToast('ยังไม่มีวงดนตรีในระบบ', 'error');
      return;
    }

    ui.selectedBandId = bandId || Store.getSortedBands()[0].id;
    ui.selectedAmount = presetAmount || 100;
    ui.modalOpen = true;
    resetSlipScanState();

    $('modal-voter-name').value = '';
    $('modal-shoutout').value = '';
    $('modal-custom-amount').value = '';

    $('vote-modal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setModalStep(1);
    renderModalStep1();
  }

  function closeVoteModal() {
    ui.modalOpen = false;
    $('vote-modal').classList.add('hidden');
    document.body.style.overflow = '';
  }

  function setModalStep(step) {
    ui.modalStep = step;
    const isSuccess = step === 'success';

    $('vote-stepper').classList.toggle('hidden', isSuccess);
    document.querySelectorAll('.step-item').forEach((el) => {
      const s = Number(el.dataset.step);
      el.classList.toggle('active', !isSuccess && s === step);
      el.classList.toggle('done', !isSuccess && s < step);
    });

    ['1', '2', '3', 'success'].forEach((k) => {
      const panel = $('vote-step-' + k);
      if (panel) panel.classList.toggle('active', String(step) === k);
    });
  }

  function renderModalStep1() {
    const state = Store.getState();
    const band = state.bands.find((b) => b.id === ui.selectedBandId) || state.bands[0];
    ui.selectedBandId = band.id;

    $('modal-band-poster').src = band.poster;
    $('modal-band-votes').textContent = formatNumber(band.votes) + ' โหวต';

    const selectEl = $('modal-band-select');
    selectEl.innerHTML = state.bands
      .map(
        (b) =>
          `<option value="${b.id}" ${b.id === band.id ? 'selected' : ''}>${escapeHtml(b.number)} — ${escapeHtml(b.name)}</option>`
      )
      .join('');

    const activePkgs = state.pricing.packages.filter((p) => p.enabled).sort((a, b) => a.amount - b.amount);
    $('modal-packages-grid').innerHTML = activePkgs
      .map((pkg) => {
        const calc = Store.calculateVoteBreakdown(pkg.amount);
        const selected = Number(ui.selectedAmount) === pkg.amount;
        return `
          <button type="button" class="modal-pkg-btn ${selected ? 'selected' : ''}" data-modal-pkg="${pkg.amount}">
            <div class="modal-pkg-top">
              <span class="modal-pkg-price">฿${formatNumber(pkg.amount)}</span>
              ${pkg.badge ? `<span class="modal-pkg-tag">${escapeHtml(pkg.badge)}</span>` : ''}
            </div>
            <div class="modal-pkg-votes">${formatNumber(calc.totalVotes)} โหวต</div>
            <div class="modal-pkg-sub">${escapeHtml(pkg.name)}</div>
          </button>
        `;
      })
      .join('');

    updateModalCalcSummary();
  }

  function updateModalCalcSummary() {
    const state = Store.getState();
    const minAmt = Number(state.payment.minAmount) || 20;
    const calc = Store.calculateVoteBreakdown(ui.selectedAmount);

    const lines = [`คะแนนฐาน: ${formatNumber(calc.baseVotes)} โหวต`];
    if (calc.packageBonus > 0) lines.push(`โบนัสแพ็กเกจ: +${formatNumber(calc.packageBonus)}`);
    if (calc.earlyBirdBonus > 0) lines.push(`Early Bloom: +${formatNumber(calc.earlyBirdBonus)}`);
    if (calc.happyHourBonus > 0) lines.push(`Golden Hour ×${calc.multiplier}: +${formatNumber(calc.happyHourBonus)}`);

    const tooLow = calc.amount < minAmt || calc.totalVotes <= 0;

    $('modal-calc-summary').innerHTML = `
      <div class="calc-breakdown-lines">
        <strong>สรุปยอดโอน ฿${formatNumber(calc.amount)}</strong>
        <div>${lines.join(' • ')}</div>
        ${tooLow ? `<div class="error-text" style="margin-top:4px;">ยอดโอนขั้นต่ำต่อสลิปคือ ${formatNumber(minAmt)} บาท</div>` : ''}
      </div>
      <div class="calc-total-votes">
        <span class="mini-label">รวมคะแนนที่จะได้รับ</span>
        <strong>+${formatNumber(calc.totalVotes)} โหวต</strong>
        ${calc.totalVotes > 0 ? `<span class="mini-label">เฉลี่ย ${calc.effectiveBahtPerVote.toFixed(2)} บ./โหวต</span>` : ''}
      </div>
    `;

    // Shoutout unlock UI
    const shoutoutInput = $('modal-shoutout');
    const badge = $('shoutout-unlock-badge');
    const minShout = Number(state.pricing.shoutoutMinAmount) || 100;
    if (calc.unlocksShoutout) {
      shoutoutInput.disabled = false;
      shoutoutInput.placeholder = 'พิมพ์ข้อความเชียร์ขึ้นจอในสวนได้เลย!';
      badge.textContent = 'ปลดล็อกแล้ว ✓';
      badge.classList.add('unlocked');
    } else {
      shoutoutInput.disabled = true;
      shoutoutInput.value = '';
      shoutoutInput.placeholder = `โหวตตั้งแต่ ${minShout}฿ ขึ้นไปเพื่อส่งข้อความเชียร์`;
      badge.textContent = `≥${minShout}฿`;
      badge.classList.remove('unlocked');
    }

    $('btn-to-step-2').disabled = tooLow;
  }

  function renderModalStep2() {
    const state = Store.getState();
    const band = state.bands.find((b) => b.id === ui.selectedBandId) || state.bands[0];
    const calc = Store.calculateVoteBreakdown(ui.selectedAmount);

    const qrRes = renderPaymentQRInto($('modal-qr-holder'), calc.amount, 224);
    $('modal-qr-mode-tag').textContent =
      qrRes.mode === 'custom'
        ? 'Official Event QR'
        : qrRes.lockedAmount
        ? 'PromptPay ล็อกยอด'
        : 'PromptPay';

    $('modal-pay-amount').textContent = '฿' + formatBaht(calc.amount, 2);
    $('modal-pay-votes-pill').textContent = `ได้รับ +${formatNumber(calc.totalVotes)} โหวต${
      calc.multiplier > 1 ? ` (รวม ×${calc.multiplier} แล้ว!)` : ''
    }`;
    $('modal-pay-acc-name').textContent = state.payment.accountName;
    $('modal-pay-bank').textContent = state.payment.bankLabel;
    $('modal-pay-band-name').textContent = `${band.number} • ${band.name}`;

    const ppRow = $('modal-pay-id-row');
    if (state.payment.promptPayId) {
      ppRow.classList.remove('hidden');
      $('modal-pay-pp-id').textContent = state.payment.promptPayId;
    } else {
      ppRow.classList.add('hidden');
    }
  }

  function downloadCurrentQrCard() {
    const state = Store.getState();
    const calc = Store.calculateVoteBreakdown(ui.selectedAmount);
    const holder = $('modal-qr-holder');
    const sourceEl = holder.querySelector('canvas, img');
    if (!sourceEl) return;

    const c = document.createElement('canvas');
    c.width = 520;
    c.height = 660;
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);

    ctx.fillStyle = '#5E8127';
    ctx.fillRect(0, 0, c.width, 96);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 24px Prompt, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(state.event.name, 260, 44);
    ctx.font = '16px Prompt, sans-serif';
    ctx.fillText('Full Band Live Voting • Thai QR Payment', 260, 74);

    ctx.drawImage(sourceEl, 110, 126, 300, 300);

    ctx.fillStyle = '#1E293B';
    ctx.font = 'bold 34px "JetBrains Mono", monospace';
    ctx.fillText('฿' + formatBaht(calc.amount, 2), 260, 478);

    ctx.fillStyle = '#475569';
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillText(state.payment.accountName, 260, 522);
    ctx.fillStyle = '#5E8127';
    ctx.font = 'bold 18px Prompt, sans-serif';
    ctx.fillText(`รับทันที +${formatNumber(calc.totalVotes)} โหวต`, 260, 560);
    ctx.fillStyle = '#64748B';
    ctx.font = '14px Prompt, sans-serif';
    ctx.fillText('โอนเสร็จแล้วอัปโหลดสลิปกลับเข้าเว็บเพื่อยืนยันคะแนน', 260, 616);

    const a = document.createElement('a');
    a.download = `MusicInTheGarden-QR-${calc.amount}THB.png`;
    a.href = c.toDataURL('image/png');
    a.click();
    showToast('ดาวน์โหลดรูป QR Code เรียบร้อยแล้ว', 'success');
  }

  // ==================== STEP 3: SLIP SCAN & VERIFICATION ====================
  function resetSlipScanState() {
    ui.slipScan = {
      ready: false,
      canSubmit: false,
      willBePending: false,
      dataUrl: '',
      imageHash: '',
      bankName: '',
      bankShort: '',
      transRef: '',
      qrRaw: '',
      crcValid: null,
      verifyMethod: '',
      duplicateTx: null,
      apiVerifiedAmount: null,
    };

    $('slip-file-input').value = '';
    $('slip-preview-img').classList.add('hidden');
    $('slip-preview-img').src = '';
    $('slip-drop-placeholder').classList.remove('hidden');
    $('slip-meta-card').classList.add('hidden');
    $('btn-submit-vote').disabled = true;
    $('btn-submit-vote').textContent = '✅ ยืนยันสลิปและส่งคะแนนโหวต';

    const statusBox = $('slip-scan-status');
    statusBox.className = 'scan-status-box scan-idle';
    statusBox.innerHTML =
      '<p>ยังไม่ได้เลือกไฟล์สลิป • กรุณาอัปโหลดรูปสลิปโอนเงิน (หรือกดปุ่มสร้างสลิปจำลองเพื่อทดสอบระบบสแกน Mini-QR ทันที)</p>';

    $('btn-reuse-last-slip').classList.toggle('hidden', !ui.lastSubmittedSlip);
  }

  async function processSlipImageDataUrl(dataUrl) {
    const state = Store.getState();
    const calc = Store.calculateVoteBreakdown(ui.selectedAmount);

    $('slip-preview-img').src = dataUrl;
    $('slip-preview-img').classList.remove('hidden');
    $('slip-drop-placeholder').classList.add('hidden');

    const statusBox = $('slip-scan-status');
    statusBox.className = 'scan-status-box scan-loading';
    statusBox.innerHTML = '<p>🔍 กำลังสแกน Mini-QR สลิปธนาคารไทยและตรวจสอบสลิปซ้ำ...</p>';
    $('btn-submit-vote').disabled = true;

    try {
      const img = await SlipEngine.loadImage(dataUrl);
      const imageHash = await SlipEngine.computeImageHash(dataUrl);
      const scan = SlipEngine.scanSlipImageForQR(img);

      const parsed = scan.found ? scan.parsed : null;
      const isValidThaiSlip = Boolean(parsed && parsed.isValidThaiSlip);
      const transRef = isValidThaiSlip ? parsed.transRef : '';
      const duplicateTx = Store.findDuplicateSlip(transRef, imageHash);

      ui.slipScan = {
        ready: true,
        canSubmit: false,
        willBePending: false,
        dataUrl,
        imageHash,
        bankName: isValidThaiSlip ? parsed.bankName : 'ไม่พบ Mini-QR ธนาคารไทย',
        bankShort: isValidThaiSlip ? parsed.bankShort : 'MANUAL',
        transRef,
        qrRaw: scan.raw || '',
        crcValid: isValidThaiSlip ? parsed.crcValid : null,
        verifyMethod: '',
        duplicateTx,
        apiVerifiedAmount: null,
      };

      // Show telemetry metadata card
      $('slip-meta-card').classList.remove('hidden');
      $('meta-bank').textContent = isValidThaiSlip ? `${parsed.bankName} (${parsed.bankShort})` : 'ไม่พบข้อมูล Mini-QR';
      $('meta-ref').textContent = transRef || '—';
      $('meta-crc').textContent =
        parsed && parsed.crcValid === true
          ? '✓ ถูกต้อง (EMVCo CRC16)'
          : parsed && parsed.crcValid === false
          ? '✗ CRC ไม่ตรง'
          : '—';
      $('meta-votes').textContent = `฿${formatNumber(calc.amount)} → +${formatNumber(calc.totalVotes)} โหวต`;

      // 1. Always block duplicate slips immediately!
      if (duplicateTx) {
        $('meta-dup').innerHTML = '<span style="color:#be123c;">✗ ตรวจพบสลิปซ้ำ!</span>';
        statusBox.className = 'scan-status-box scan-error';
        statusBox.innerHTML = `
          <p><strong>❌ สลิปนี้ถูกใช้งานไปแล้ว!</strong><br/>
          พบประวัติรหัสอ้างอิง/รูปสลิปเดียวกันถูกใช้โหวตให้วง <strong>${escapeHtml(duplicateTx.bandName)}</strong>
          เมื่อเวลา ${formatTime(duplicateTx.createdAt)} — ระบบไม่อนุญาตให้ใช้สลิปซ้ำ</p>
        `;
        $('btn-submit-vote').disabled = true;
        return;
      }

      $('meta-dup').innerHTML = '<span style="color:#047857;">✓ ไม่ซ้ำในระบบ</span>';

      const mode = state.verification.mode;

      // 2. Mode: External Real Slip API Proxy (SlipOK / EasySlip)
      if (mode === 'api_proxy') {
        if (!scan.raw) {
          handleUnreadableQrFallback(state, statusBox);
          return;
        }
        statusBox.className = 'scan-status-box scan-loading';
        statusBox.innerHTML = '<p>🌐 กำลังเชื่อมต่อ API ธนาคาร (' + escapeHtml(state.verification.apiProvider.toUpperCase()) + ') เพื่อตรวจสอบยอดเงินจริง...</p>';

        try {
          const resp = await fetch(state.verification.apiEndpoint || '/api/verify-slip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              qrData: scan.raw,
              expectedAmount: calc.amount,
              provider: state.verification.apiProvider,
              branchId: state.verification.branchId,
              apiKey: state.verification.apiKey,
            }),
          });
          const apiData = await resp.json();
          if (resp.ok && apiData.verified) {
            ui.slipScan.canSubmit = true;
            ui.slipScan.willBePending = false;
            ui.slipScan.verifyMethod = `API (${state.verification.apiProvider.toUpperCase()}) ตรวจยอดจริง`;
            ui.slipScan.apiVerifiedAmount = apiData.amount || calc.amount;
            statusBox.className = 'scan-status-box scan-ok';
            statusBox.innerHTML = `<p><strong>✅ ยืนยันสลิปจาก API ธนาคารสำเร็จ!</strong><br/>ยอดโอนตรงตามแพ็กเกจ ฿${formatNumber(ui.slipScan.apiVerifiedAmount)} พร้อมบวกคะแนนทันที</p>`;
            $('btn-submit-vote').disabled = false;
          } else {
            throw new Error(apiData.error || 'API ปฏิเสธสลิป หรือยังไม่ได้ตั้งค่าคีย์ API');
          }
        } catch (apiErr) {
          if (state.verification.allowFallbackToQueue) {
            ui.slipScan.canSubmit = true;
            ui.slipScan.willBePending = true;
            ui.slipScan.verifyMethod = 'รอแอดมินตรวจ (API Fallback)';
            statusBox.className = 'scan-status-box scan-warn';
            statusBox.innerHTML = `<p><strong>⚠️ เชื่อมต่อ API ไม่สำเร็จ (${escapeHtml(apiErr.message)})</strong><br/>ตรวจพบ Mini-QR ถูกต้องและไม่ซ้ำ สามารถส่งเข้าคิวให้แอดมินตรวจสอบอนุมัติได้</p>`;
            $('btn-submit-vote').disabled = false;
            $('btn-submit-vote').textContent = '📤 ส่งสลิปเข้าคิวรอแอดมินอนุมัติ';
          } else {
            statusBox.className = 'scan-status-box scan-error';
            statusBox.innerHTML = `<p><strong>❌ ตรวจสอบผ่าน API ไม่สำเร็จ:</strong> ${escapeHtml(apiErr.message)}</p>`;
            $('btn-submit-vote').disabled = true;
          }
        }
        return;
      }

      // 3. Mode: Manual Queue (Admin reviews every slip)
      if (mode === 'manual_queue') {
        ui.slipScan.canSubmit = true;
        ui.slipScan.willBePending = true;
        ui.slipScan.verifyMethod = isValidThaiSlip ? 'BOT Mini-QR + รอแอดมินอนุมัติ' : 'รูปสลิป + รอแอดมินอนุมัติ';
        statusBox.className = 'scan-status-box scan-warn';
        statusBox.innerHTML = isValidThaiSlip
          ? `<p><strong>⏳ อ่าน Mini-QR สลิปสำเร็จและไม่ซ้ำ!</strong><br/>งานนี้ตั้งโหมดรอแอดมินตรวจสอบ เมื่อกดส่ง ทีมงาน SMO จะตรวจสอบยอดเงินและอนุมัติคะแนนให้ทันที</p>`
          : `<p><strong>⏳ รับรูปสลิปเรียบร้อย (รอแอดมินตรวจสอบ)</strong><br/>ไม่พบ Mini-QR ชัดเจน แต่สามารถส่งให้แอดมินตรวจเช็คและกดอนุมัติคะแนนได้</p>`;
        $('btn-submit-vote').disabled = false;
        $('btn-submit-vote').textContent = '📤 ส่งสลิปให้แอดมินอนุมัติ';
        return;
      }

      // 4. Mode: Auto Mini-QR Verification (Default)
      if (isValidThaiSlip) {
        ui.slipScan.canSubmit = true;
        ui.slipScan.willBePending = false;
        ui.slipScan.verifyMethod = 'BOT Mini-QR Auto';
        statusBox.className = 'scan-status-box scan-ok';
        statusBox.innerHTML = `<p><strong>✅ ตรวจสอบ BOT Mini-QR สลิปธนาคารไทยผ่านแล้ว!</strong><br/>ตรวจพบสลิปจาก <strong>${escapeHtml(parsed.bankName)}</strong> เลขอ้างอิงไม่ซ้ำในระบบ พร้อมส่งคะแนนทันที</p>`;
        $('btn-submit-vote').disabled = false;
        $('btn-submit-vote').textContent = `✅ ยืนยันสลิปและบวก +${formatNumber(calc.totalVotes)} โหวตทันที`;
      } else {
        handleUnreadableQrFallback(state, statusBox);
      }
    } catch (err) {
      statusBox.className = 'scan-status-box scan-error';
      statusBox.innerHTML = `<p><strong>❌ เกิดข้อผิดพลาด:</strong> ${escapeHtml(err.message)}</p>`;
      $('btn-submit-vote').disabled = true;
    }
  }

  function handleUnreadableQrFallback(state, statusBox) {
    if (state.verification.allowFallbackToQueue) {
      ui.slipScan.canSubmit = true;
      ui.slipScan.willBePending = true;
      ui.slipScan.verifyMethod = 'ไม่พบ Mini-QR (ส่งเข้าคิวแอดมิน)';
      statusBox.className = 'scan-status-box scan-warn';
      statusBox.innerHTML = `<p><strong>⚠️ ไม่พบ Mini-QR ธนาคารไทยในภาพนี้</strong><br/>อาจเกิดจากภาพครอปไม่ครบหรือเบลอ — คุณยังสามารถส่งเข้าคิวเพื่อให้แอดมิน SMO ตรวจสอบและอนุมัติคะแนนด้วยมือได้</p>`;
      $('btn-submit-vote').disabled = false;
      $('btn-submit-vote').textContent = '📤 ส่งเข้าคิวรอแอดมินตรวจสอบ';
    } else {
      statusBox.className = 'scan-status-box scan-error';
      statusBox.innerHTML = `<p><strong>❌ ไม่พบ Mini-QR สลิปธนาคารไทยบนภาพ</strong><br/>กรุณาอัปโหลดรูปสลิปฉบับเต็มที่บันทึกจากแอปธนาคารโดยตรง (ไม่ครอปมุมล่างออก)</p>`;
      $('btn-submit-vote').disabled = true;
    }
  }

  async function submitVoteTransaction() {
    if (!ui.slipScan.canSubmit) return;
    const state = Store.getState();
    const calc = Store.calculateVoteBreakdown(ui.selectedAmount);
    const band = state.bands.find((b) => b.id === ui.selectedBandId);
    if (!band) return;

    // Final duplicate re-check
    const dup = Store.findDuplicateSlip(ui.slipScan.transRef, ui.slipScan.imageHash);
    if (dup) {
      showToast('สลิปนี้ถูกใช้ไปแล้ว ไม่สามารถส่งซ้ำได้', 'error');
      return;
    }

    const submitBtn = $('btn-submit-vote');
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ กำลังบันทึกคะแนน...';

    const previewThumb = await createSlipThumbnail(ui.slipScan.dataUrl, 480);
    const voterName = $('modal-voter-name').value.trim() || 'แฟนคลับในสวน';
    const shoutout = calc.unlocksShoutout ? $('modal-shoutout').value.trim() : '';

    let tx;
    try {
      tx = await Store.submitVote({
        bandId: band.id,
        voterName,
        shoutout,
        amount: ui.slipScan.apiVerifiedAmount || calc.amount,
        votes: calc.totalVotes,
        packageName: calc.exactPackage ? calc.exactPackage.name : 'กำหนดยอดเอง',
        bankName: ui.slipScan.bankName,
        bankShort: ui.slipScan.bankShort,
        transRef: ui.slipScan.transRef,
        imageHash: ui.slipScan.imageHash,
        slipPreview: previewThumb,
        status: ui.slipScan.willBePending ? 'pending' : 'approved',
        verifyMethod: ui.slipScan.verifyMethod,
      });
    } catch (err) {
      showToast(err.message || 'ส่งคะแนนไม่สำเร็จ', 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = '✅ ยืนยันสลิปและส่งคะแนนโหวต';
      return;
    }

    // Save last slip DataURL so tester can try submitting duplicate right away
    ui.lastSubmittedSlip = ui.slipScan.dataUrl;

    // Render Success Screen
    const isPending = tx.status === 'pending';
    $('success-icon-ring').textContent = isPending ? '⏳' : '🌸';
    $('success-headline').textContent = isPending
      ? 'ส่งสลิปเข้าคิวตรวจสอบแล้ว!'
      : `โหวตสำเร็จ +${formatNumber(tx.votes)} คะแนน!`;
    $('success-subtext').textContent = isPending
      ? `ทีมงาน SMO ได้รับสลิปของคุณแล้ว เมื่อตรวจสอบอนุมัติ คะแนนจะบวกให้วง ${band.name} ทันที`
      : `คะแนนถูกบวกให้วง ${band.name} เรียบร้อยแล้ว ขอบคุณที่ร่วมเชียร์ในงาน Music in the Garden!`;

    $('success-receipt-box').innerHTML = `
      <div class="meta-row"><span>วง Full Band ที่โหวต</span><strong>${escapeHtml(band.number)} • ${escapeHtml(band.name)}</strong></div>
      <div class="meta-row"><span>ผู้โหวต</span><strong>${escapeHtml(tx.voterName)}</strong></div>
      <div class="meta-row"><span>ยอดเงิน / แพ็กเกจ</span><strong class="mono">฿${formatNumber(tx.amount)} (${escapeHtml(tx.packageName)})</strong></div>
      <div class="meta-row"><span>คะแนนที่ได้รับ</span><strong class="mono accent-meadow">+${formatNumber(tx.votes)} โหวต</strong></div>
      <div class="meta-row"><span>เลขอ้างอิงสลิป</span><strong class="mono">${escapeHtml(tx.transRef || 'รอแอดมินตรวจ')}</strong></div>
      <div class="meta-row" style="border:none; padding:0;"><span>สถานะ</span><span class="tx-status ${isPending ? 'tx-pending' : 'tx-approved'}">${isPending ? '⏳ รอแอดมินอนุมัติ' : '✓ อนุมัติและบันทึกคะแนนแล้ว'}</span></div>
    `;

    setModalStep('success');
    showToast(
      isPending ? 'ส่งสลิปเข้าคิวรอแอดมินตรวจสอบแล้ว' : `โหวต +${formatNumber(tx.votes)} คะแนนให้ ${band.name} สำเร็จ!`,
      'success'
    );
  }

  // ==================== VIEW 4: ADMIN PANEL ====================
  function renderAdminView(fromBackgroundPoll) {
    if (!$('admin-lock-screen') || !$('admin-workspace')) return;
    $('admin-lock-screen').classList.toggle('hidden', ui.adminUnlocked);
    $('admin-workspace').classList.toggle('hidden', !ui.adminUnlocked);
    if (!ui.adminUnlocked) return;

    const state = Store.getState();
    const pendingCount = state.transactions.filter((t) => t.status === 'pending').length;

    $('kpi-revenue').textContent = '฿' + formatNumber(Store.getTotalRevenue());
    $('kpi-votes').textContent = formatNumber(Store.getTotalVotes());
    $('kpi-pending').textContent = formatNumber(pendingCount);
    $('kpi-tx-count').textContent = formatNumber(state.transactions.length);

    renderAdminTransactions();

    // During background polling, avoid overwriting inputs the organizer may be actively editing
    if (!fromBackgroundPoll) {
      populateAdminForms();
      renderAdminPackagesList();
      renderAdminBandsList();
      if (ui.adminTab === 'qr') renderAdminQrPreview();
    }
  }

  function renderAdminTransactions() {
    const state = Store.getState();
    let list = state.transactions;
    if (ui.txFilter !== 'all') {
      list = list.filter((t) => t.status === ui.txFilter);
    }

    if (!list.length) {
      $('admin-tx-body').innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px;" class="muted-text">ไม่มีรายการในหมวดนี้</td></tr>`;
      return;
    }

    $('admin-tx-body').innerHTML = list
      .map((tx) => {
        const statusLabel =
          tx.status === 'approved'
            ? '<span class="tx-status tx-approved">✓ อนุมัติแล้ว</span>'
            : tx.status === 'pending'
            ? '<span class="tx-status tx-pending">⏳ รอตรวจสอบ</span>'
            : '<span class="tx-status tx-rejected">✕ ปฏิเสธ</span>';

        const slipBtn = tx.slipPreview
          ? `<button type="button" class="slip-thumb-btn" data-inspect-tx="${tx.id}"><img src="${tx.slipPreview}" alt="สลิป"/> ดูสลิป</button>`
          : '<span class="muted-text" style="font-size:0.76rem;">ข้อมูลตัวอย่าง</span>';

        const actions =
          tx.status === 'pending'
            ? `<div class="action-btn-group">
                 <button type="button" class="btn btn-success btn-sm" style="padding:5px 11px; font-size:0.76rem;" data-approve-tx="${tx.id}">อนุมัติ</button>
                 <button type="button" class="btn btn-danger btn-sm" style="padding:5px 11px; font-size:0.76rem;" data-reject-tx="${tx.id}">ปฏิเสธ</button>
               </div>`
            : tx.status === 'approved'
            ? `<button type="button" class="btn-tiny" data-reject-tx="${tx.id}">ยกเลิกคะแนน</button>`
            : '<span class="muted-text" style="font-size:0.75rem;">ปฏิเสธแล้ว</span>';

        return `
          <tr>
            <td class="mono">${formatTime(tx.createdAt)}</td>
            <td>${slipBtn}</td>
            <td>
              <strong>${escapeHtml(tx.voterName)}</strong>
              <div class="muted-text" style="font-size:0.75rem;">→ ${escapeHtml(tx.bandName)}</div>
            </td>
            <td>
              <strong>${escapeHtml(tx.bankShort)}</strong>
              <div class="mono muted-text" style="font-size:0.74rem;">${escapeHtml(tx.transRef || 'ไม่มี Mini-QR')}</div>
            </td>
            <td class="num-col mono">฿${formatNumber(tx.amount)}</td>
            <td class="num-col mono accent-meadow"><strong>+${formatNumber(tx.votes)}</strong></td>
            <td>${statusLabel}</td>
            <td>${actions}</td>
          </tr>
        `;
      })
      .join('');
  }

  function populateAdminForms() {
    const state = Store.getState();

    // QR Config
    document.querySelectorAll('input[name="qrMode"]').forEach((r) => {
      r.checked = r.value === state.payment.qrMode;
    });
    toggleQrModeFields(state.payment.qrMode);
    $('cfg-promptpay-id').value = state.payment.promptPayId || '';
    $('cfg-lock-amount').checked = Boolean(state.payment.lockAmountInQr);
    $('cfg-account-name').value = state.payment.accountName || '';
    $('cfg-bank-label').value = state.payment.bankLabel || '';
    $('cfg-min-amount').value = state.payment.minAmount || 20;

    // Promotions & Rules
    $('promo-hh-toggle').checked = Boolean(state.promotions.happyHour.enabled);
    $('promo-hh-mult').value = String(state.promotions.happyHour.multiplier || 2);
    $('promo-eb-toggle').checked = Boolean(state.promotions.earlyBird.enabled);
    $('promo-eb-percent').value = state.promotions.earlyBird.bonusPercent || 20;
    $('cfg-base-price').value = state.pricing.basePricePerVote || 10;
    $('cfg-shoutout-min').value = state.pricing.shoutoutMinAmount || 100;
    $('cfg-milestone-goal').value = state.event.milestoneGoal || 1000;

    // Verification & Event
    document.querySelectorAll('input[name="verifyMode"]').forEach((r) => {
      r.checked = r.value === state.verification.mode;
    });
    $('cfg-api-provider').value = state.verification.apiProvider || 'slipok';
    $('cfg-api-endpoint').value = state.verification.apiEndpoint || '/api/verify-slip';
    $('cfg-api-branch').value = state.verification.branchId || '';
    $('cfg-api-key').value = state.verification.apiKey || '';
    $('cfg-fallback-queue').checked = Boolean(state.verification.allowFallbackToQueue);

    $('cfg-event-name').value = state.event.name || '';
    $('cfg-event-subtitle').value = state.event.subtitle || '';
    $('cfg-event-venue').value = state.event.dateLabel || '';
    $('cfg-admin-pin').value = state.adminPin || '1234';
  }

  function toggleQrModeFields(mode) {
    $('qr-promptpay-fields').classList.toggle('hidden', mode !== 'promptpay');
    $('qr-custom-fields').classList.toggle('hidden', mode !== 'custom');
  }

  function renderAdminQrPreview() {
    const state = Store.getState();
    const box = $('admin-qr-preview-box');
    const modeRadio = document.querySelector('input[name="qrMode"]:checked');
    const mode = modeRadio ? modeRadio.value : state.payment.qrMode;

    box.innerHTML = '';
    const customImg = ui.pendingCustomQrDataUrl !== null ? ui.pendingCustomQrDataUrl : state.payment.customQrDataUrl;

    if (mode === 'custom') {
      if (customImg) {
        const img = document.createElement('img');
        img.src = customImg;
        box.appendChild(img);
        $('admin-qr-preview-meta').textContent = 'แสดงรูป QR Code ที่คุณอัปโหลดไว้';
      } else {
        box.innerHTML = '<p class="muted-text">ยังไม่ได้อัปโหลดรูป QR Code</p>';
        $('admin-qr-preview-meta').textContent = 'เลือกไฟล์รูป QR Code ด้านซ้ายเพื่อดูตัวอย่าง';
      }
    } else {
      const ppId = $('cfg-promptpay-id').value.trim() || state.payment.promptPayId;
      const lock = $('cfg-lock-amount').checked;
      const payload = SlipEngine.generatePromptPayPayload(ppId, lock ? 100 : null);
      const canvas = document.createElement('canvas');
      SlipEngine.renderQRToCanvas(canvas, payload, { size: 220, margin: 12 });
      box.appendChild(canvas);
      $('admin-qr-preview-meta').textContent = `PromptPay: ${ppId} • ${
        lock ? 'ล็อกยอดทดสอบ ฿100.00 อัตโนมัติ' : 'QR แบบไม่ล็อกยอด'
      }`;
    }
  }

  function renderAdminPackagesList() {
    const state = Store.getState();
    $('admin-packages-list').innerHTML = state.pricing.packages
      .map(
        (p, idx) => `
        <div class="admin-pkg-row" data-pkg-idx="${idx}">
          <input type="text" class="input-field" data-pkg-field="name" value="${escapeHtml(p.name)}" placeholder="ชื่อแพ็กเกจ" />
          <input type="number" class="input-field mono" data-pkg-field="amount" value="${p.amount}" min="1" title="ราคา (บาท)" />
          <input type="number" class="input-field mono" data-pkg-field="baseVotes" value="${p.baseVotes}" min="1" title="โหวตฐาน" />
          <input type="number" class="input-field mono" data-pkg-field="bonusVotes" value="${p.bonusVotes}" min="0" title="โบนัสโหวต" />
          <input type="text" class="input-field" data-pkg-field="badge" value="${escapeHtml(p.badge || '')}" placeholder="ป้าย เช่น ยอดนิยม" />
          <div class="action-btn-group">
            <button type="button" class="btn-tiny" data-save-pkg="${idx}">บันทึก</button>
            <button type="button" class="btn-tiny" style="color:#be123c;" data-del-pkg="${idx}">ลบ</button>
          </div>
        </div>`
      )
      .join('');
  }

  const AUTO_BAND_PALETTES = [
    { sky1: '#BDD7F8', sky2: '#F2D0E8', color: '#658B28', accent: '#EC4899', motif: 'petals' },
    { sky1: '#D6CEFA', sky2: '#F9CDE3', color: '#DB2777', accent: '#8B5CF6', motif: 'vinyl' },
    { sky1: '#B8D4F6', sky2: '#D5DCFA', color: '#4F77B8', accent: '#6366F1', motif: 'waves' },
    { sky1: '#CBE5F6', sky2: '#E4F0D5', color: '#5C8224', accent: '#10B981', motif: 'strings' },
    { sky1: '#E5D4F9', sky2: '#FCE0EC', color: '#C0569B', accent: '#F472B6', motif: 'stars' },
    { sky1: '#C5DDF8', sky2: '#E5D5F9', color: '#6D68B8', accent: '#38BDF8', motif: 'notes' },
  ];

  function createAutoBandSlot(existingBands) {
    // Pick next unused FBxx number
    let numIdx = existingBands.length + 1;
    const usedNums = new Set(existingBands.map((b) => String(b.number || '').toUpperCase()));
    while (usedNums.has('FB' + String(numIdx).padStart(2, '0'))) {
      numIdx++;
    }
    const pad = String(numIdx).padStart(2, '0');
    const pal = AUTO_BAND_PALETTES[(numIdx - 1) % AUTO_BAND_PALETTES.length];
    return {
      id: 'band_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      number: 'FB' + pad,
      name: 'FULL BAND ' + pad,
      genre: 'Full Band / Live',
      song: 'เพลงประกวดรอบสด',
      members: 5,
      votes: 0,
      color: pal.color,
      accent: pal.accent,
      poster: Store.makeBandPosterSvg(pad, pal.sky1, pal.sky2, pal.color, pal.motif),
    };
  }

  function setTargetBandCount(targetCount) {
    const state = Store.getState();
    const clamped = Math.max(1, Math.min(30, Math.floor(Number(targetCount) || 1)));
    const current = state.bands.length;
    if (clamped === current) return;

    if (clamped > current) {
      const added = clamped - current;
      for (let i = 0; i < added; i++) {
        state.bands.push(createAutoBandSlot(state.bands));
      }
      Store.commit();
      showToast(`เพิ่มวง Full Band เป็น ${clamped} วง (+${added} วง) แล้ว`, 'success');
    } else {
      const removed = current - clamped;
      state.bands.splice(clamped);
      Store.commit();
      showToast(`ลดจำนวนวงเหลือ ${clamped} วง (−${removed} วง) แล้ว`);
    }
  }

  function renderAdminBandsList() {
    const state = Store.getState();
    const count = state.bands.length;

    const countDisp = $('admin-band-count-display');
    const listCount = $('admin-band-list-count');
    const countInput = $('cfg-band-count');
    const decBtn = $('btn-band-count-dec');
    const incBtn = $('btn-band-count-inc');
    if (countDisp) countDisp.textContent = formatNumber(count);
    if (listCount) listCount.textContent = formatNumber(count);
    if (countInput) countInput.value = count;
    if (decBtn) decBtn.disabled = count <= 1;
    if (incBtn) incBtn.disabled = count >= 30;

    document.querySelectorAll('[data-band-preset]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.bandPreset) === count);
    });

    $('admin-bands-list').innerHTML = state.bands
      .map(
        (b) => `
        <div class="admin-band-item" data-band-row="${b.id}">
          <div class="admin-band-top">
            <img src="${b.poster}" alt="${escapeHtml(b.name)}" />
            <div class="admin-band-edit-rows">
              <div class="admin-band-row-main">
                <input type="text" class="input-field mono" data-band-field="number" value="${escapeHtml(b.number)}" title="หมายเลขวง" placeholder="FB01" />
                <input type="text" class="input-field" data-band-field="name" value="${escapeHtml(b.name)}" title="ชื่อวง Full Band" placeholder="ชื่อวง Full Band" />
                <input type="number" class="input-field mono" data-band-field="votes" value="${b.votes}" min="0" title="คะแนนโหวต" />
              </div>
              <div class="admin-band-row-sub">
                <input type="text" class="input-field" data-band-field="genre" value="${escapeHtml(b.genre)}" title="แนวเพลง" placeholder="แนวเพลง" />
                <input type="text" class="input-field" data-band-field="song" value="${escapeHtml(b.song)}" title="เพลงประกวด" placeholder="เพลงที่ใช้ประกวด" />
              </div>
            </div>
          </div>
          <div class="admin-band-actions">
            <div class="action-btn-group">
              <button type="button" class="btn-tiny" data-adj-band="${b.id}" data-delta="-10">−10 โหวต</button>
              <button type="button" class="btn-tiny" data-adj-band="${b.id}" data-delta="10">+10 โหวต</button>
            </div>
            <div class="action-btn-group">
              <button type="button" class="btn-tiny" data-save-band="${b.id}">💾 บันทึกวงนี้</button>
              <button type="button" class="btn-tiny" style="color:#be123c;" data-del-band="${b.id}">ลบออก</button>
            </div>
          </div>
        </div>`
      )
      .join('');
  }

  function exportCsvReport() {
    const state = Store.getState();
    const headers = ['เวลา', 'สถานะ', 'ผู้โหวต', 'วง Full Band', 'แพ็กเกจ', 'ยอดเงิน(บาท)', 'คะแนนโหวต', 'ธนาคาร', 'เลขRef', 'วิธีตรวจ', 'ข้อความเชียร์'];
    const rows = state.transactions.map((t) => [
      new Date(t.createdAt).toLocaleString('th-TH'),
      t.status,
      t.voterName,
      t.bandName,
      t.packageName,
      t.amount,
      t.votes,
      t.bankName,
      t.transRef,
      t.verifyMethod,
      t.shoutout,
    ]);
    const csvLines = [headers, ...rows].map((row) =>
      row.map((cell) => `"${String(cell == null ? '' : cell).replace(/"/g, '""')}"`).join(',')
    );
    // Add UTF-8 BOM for perfect Thai support in Microsoft Excel
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MusicInTheGarden-Votes-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('ส่งออกไฟล์รายงาน CSV เรียบร้อยแล้ว', 'success');
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Global click delegation
    document.addEventListener('click', (e) => {
      const navBtn = e.target.closest('[data-nav]');
      if (navBtn) {
        e.preventDefault();
        switchView(navBtn.dataset.nav);
        return;
      }

      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        const act = actionEl.dataset.action;
        if (act === 'open-vote-modal') openVoteModal(null, 100);
        if (act === 'close-vote-modal') closeVoteModal();
        if (act === 'vote-again') openVoteModal(ui.selectedBandId, ui.selectedAmount);
        if (act === 'scroll-pricing') {
          if (ui.currentView !== 'vote') switchView('vote');
          setTimeout(() => {
            const target = $('pricing-section');
            if (target) target.scrollIntoView({ behavior: 'smooth' });
          }, 60);
        }
        if (act === 'stage-fullscreen') {
          const target = document.documentElement;
          if (!document.fullscreenElement) {
            target.requestFullscreen && target.requestFullscreen();
          } else {
            document.exitFullscreen && document.exitFullscreen();
          }
        }
        return;
      }

      const voteBandBtn = e.target.closest('[data-vote-band]');
      if (voteBandBtn) {
        openVoteModal(voteBandBtn.dataset.voteBand, 100);
        return;
      }

      const pickPkgBtn = e.target.closest('[data-pick-package]');
      if (pickPkgBtn) {
        openVoteModal(null, Number(pickPkgBtn.dataset.pickPackage));
        return;
      }

      const modalPkgBtn = e.target.closest('[data-modal-pkg]');
      if (modalPkgBtn) {
        ui.selectedAmount = Number(modalPkgBtn.dataset.modalPkg);
        $('modal-custom-amount').value = '';
        renderModalStep1();
        return;
      }

      const adminTabBtn = e.target.closest('[data-admin-tab]');
      if (adminTabBtn) {
        switchAdminTab(adminTabBtn.dataset.adminTab);
        return;
      }

      const txFilterBtn = e.target.closest('[data-tx-filter]');
      if (txFilterBtn) {
        ui.txFilter = txFilterBtn.dataset.txFilter;
        document.querySelectorAll('[data-tx-filter]').forEach((b) => b.classList.toggle('active', b === txFilterBtn));
        renderAdminTransactions();
        return;
      }

      const approveBtn = e.target.closest('[data-approve-tx]');
      if (approveBtn) {
        if (Store.approveTransaction(approveBtn.dataset.approveTx)) {
          showToast('อนุมัติสลิปและบวกคะแนนให้วงเรียบร้อยแล้ว!', 'success');
        }
        return;
      }

      const rejectBtn = e.target.closest('[data-reject-tx]');
      if (rejectBtn) {
        if (Store.rejectTransaction(rejectBtn.dataset.rejectTx, 'ปฏิเสธโดยแอดมิน')) {
          showToast('อัปเดตสถานะเป็นปฏิเสธเรียบร้อยแล้ว', 'error');
        }
        return;
      }

      const inspectBtn = e.target.closest('[data-inspect-tx]');
      if (inspectBtn) {
        const tx = Store.getState().transactions.find((t) => t.id === inspectBtn.dataset.inspectTx);
        if (tx && tx.slipPreview) {
          $('lightbox-img').src = tx.slipPreview;
          $('lightbox-title').textContent = `สลิปของ ${tx.voterName} → ${tx.bandName}`;
          $('lightbox-meta').innerHTML = `
            <div><strong>ยอดเงิน:</strong> ฿${formatNumber(tx.amount)} (+${formatNumber(tx.votes)} โหวต)</div>
            <div><strong>ธนาคาร:</strong> ${escapeHtml(tx.bankName)}</div>
            <div><strong>เลข Ref (Mini-QR):</strong> <span class="mono">${escapeHtml(tx.transRef || 'ไม่พบ')}</span></div>
            <div><strong>วิธีตรวจสอบ:</strong> ${escapeHtml(tx.verifyMethod)}</div>
          `;
          $('slip-lightbox').classList.remove('hidden');
        }
        return;
      }

      const savePkgBtn = e.target.closest('[data-save-pkg]');
      if (savePkgBtn) {
        const idx = Number(savePkgBtn.dataset.savePkg);
        const row = savePkgBtn.closest('.admin-pkg-row');
        const state = Store.getState();
        const pkg = state.pricing.packages[idx];
        if (pkg && row) {
          pkg.name = row.querySelector('[data-pkg-field="name"]').value.trim() || 'แพ็กเกจ';
          pkg.amount = Math.max(1, Number(row.querySelector('[data-pkg-field="amount"]').value) || 20);
          pkg.baseVotes = Math.max(1, Number(row.querySelector('[data-pkg-field="baseVotes"]').value) || 2);
          pkg.bonusVotes = Math.max(0, Number(row.querySelector('[data-pkg-field="bonusVotes"]').value) || 0);
          pkg.badge = row.querySelector('[data-pkg-field="badge"]').value.trim();
          Store.commit();
          showToast('บันทึกแพ็กเกจ "' + pkg.name + '" แล้ว', 'success');
        }
        return;
      }

      const delPkgBtn = e.target.closest('[data-del-pkg]');
      if (delPkgBtn) {
        const idx = Number(delPkgBtn.dataset.delPkg);
        const state = Store.getState();
        if (state.pricing.packages.length <= 1) {
          showToast('ต้องเหลืออย่างน้อย 1 แพ็กเกจ', 'error');
          return;
        }
        state.pricing.packages.splice(idx, 1);
        Store.commit();
        showToast('ลบแพ็กเกจแล้ว');
        return;
      }

      const presetBtn = e.target.closest('[data-band-preset]');
      if (presetBtn) {
        setTargetBandCount(Number(presetBtn.dataset.bandPreset));
        return;
      }

      const saveBandBtn = e.target.closest('[data-save-band]');
      if (saveBandBtn) {
        const bandId = saveBandBtn.dataset.saveBand;
        const row = saveBandBtn.closest('.admin-band-item');
        const band = Store.getState().bands.find((b) => b.id === bandId);
        if (band && row) {
          band.number = row.querySelector('[data-band-field="number"]').value.trim().toUpperCase() || band.number;
          band.name = row.querySelector('[data-band-field="name"]').value.trim() || band.name;
          band.genre = row.querySelector('[data-band-field="genre"]').value.trim() || band.genre;
          band.song = row.querySelector('[data-band-field="song"]').value.trim() || band.song;
          band.votes = Math.max(0, Math.floor(Number(row.querySelector('[data-band-field="votes"]').value) || 0));
          Store.commit();
          showToast(`บันทึกข้อมูลวง "${band.name}" แล้ว`, 'success');
        }
        return;
      }

      const adjBandBtn = e.target.closest('[data-adj-band]');
      if (adjBandBtn) {
        const band = Store.getState().bands.find((b) => b.id === adjBandBtn.dataset.adjBand);
        if (band) {
          band.votes = Math.max(0, band.votes + Number(adjBandBtn.dataset.delta || 0));
          Store.commit();
          showToast(`ปรับคะแนนวง ${band.name} แล้ว`, 'success');
        }
        return;
      }

      const delBandBtn = e.target.closest('[data-del-band]');
      if (delBandBtn) {
        const state = Store.getState();
        if (state.bands.length <= 1) {
          showToast('ต้องเหลือวงดนตรีอย่างน้อย 1 วง', 'error');
          return;
        }
        state.bands = state.bands.filter((b) => b.id !== delBandBtn.dataset.delBand);
        Store.commit();
        showToast('ลบวงดนตรีออกแล้ว');
        return;
      }
    });

    // Band search & sort
    $('band-search').addEventListener('input', (e) => {
      ui.bandSearch = e.target.value;
      renderBandsGrid();
    });
    $('band-sort').addEventListener('change', (e) => {
      ui.bandSort = e.target.value;
      renderBandsGrid();
    });

    // Modal controls
    $('modal-band-select').addEventListener('change', (e) => {
      ui.selectedBandId = e.target.value;
      renderModalStep1();
    });

    $('modal-custom-amount').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (val > 0) {
        ui.selectedAmount = val;
        document.querySelectorAll('.modal-pkg-btn').forEach((b) => b.classList.remove('selected'));
        updateModalCalcSummary();
      }
    });

    $('btn-to-step-2').addEventListener('click', () => {
      renderModalStep2();
      setModalStep(2);
    });
    $('btn-back-step-1').addEventListener('click', () => setModalStep(1));
    $('btn-to-step-3').addEventListener('click', () => {
      resetSlipScanState();
      setModalStep(3);
    });
    $('btn-back-step-2').addEventListener('click', () => setModalStep(2));

    $('btn-copy-pp').addEventListener('click', async () => {
      const id = Store.getState().payment.promptPayId;
      try {
        await navigator.clipboard.writeText(id);
        showToast('คัดลอกเลขพร้อมเพย์ ' + id + ' แล้ว', 'success');
      } catch (_) {
        showToast('เลขพร้อมเพย์: ' + id);
      }
    });

    $('btn-download-qr').addEventListener('click', downloadCurrentQrCard);

    // Slip file input & drag-drop
    const slipInput = $('slip-file-input');
    const dropzone = $('slip-dropzone');

    slipInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const dataUrl = await readFileAsDataUrl(file);
      await processSlipImageDataUrl(dataUrl);
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      const file = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      const dataUrl = await readFileAsDataUrl(file);
      await processSlipImageDataUrl(dataUrl);
    });

    // Built-in Demo Slip Generator (with genuine BOT Mini-QR!)
    $('btn-generate-demo-slip').addEventListener('click', async () => {
      const state = Store.getState();
      const bankCodes = ['004', '014', '006', '002', '025', '011'];
      const pickBank = bankCodes[Math.floor(Math.random() * bankCodes.length)];
      const demo = SlipEngine.generateDemoSlipImage({
        bankCode: pickBank,
        amount: ui.selectedAmount,
        senderName: $('modal-voter-name').value.trim() || 'นักศึกษาวิศวะ (ทดสอบ)',
        receiverName: state.payment.accountName,
        receiverAccount: state.payment.promptPayId || 'SMO-ENG',
      });
      await processSlipImageDataUrl(demo.dataUrl);
    });

    // Test duplicate slip rejection in 1 click
    $('btn-reuse-last-slip').addEventListener('click', async () => {
      if (ui.lastSubmittedSlip) {
        await processSlipImageDataUrl(ui.lastSubmittedSlip);
      }
    });

    $('btn-submit-vote').addEventListener('click', submitVoteTransaction);

    // Lightbox & Backdrop Escape close
    $('btn-close-lightbox').addEventListener('click', () => $('slip-lightbox').classList.add('hidden'));
    $('slip-lightbox').addEventListener('click', (e) => {
      if (e.target.id === 'slip-lightbox') $('slip-lightbox').classList.add('hidden');
    });
    $('vote-modal').addEventListener('click', (e) => {
      if (e.target.id === 'vote-modal') closeVoteModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (ui.modalOpen) closeVoteModal();
        $('slip-lightbox').classList.add('hidden');
      }
    });

    // Stage Fullscreen
    $('btn-stage-fullscreen').addEventListener('click', () => {
      const target = document.documentElement;
      if (!document.fullscreenElement) {
        target.requestFullscreen && target.requestFullscreen();
      } else {
        document.exitFullscreen && document.exitFullscreen();
      }
    });

    // ==================== ADMIN FORMS ====================
    if ($('admin-pin-form')) {
      $('admin-pin-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pin = $('admin-pin-input').value.trim();
        const res = await Store.verifyAdminPin(pin);
        if (res.ok) {
          ui.adminUnlocked = true;
          $('admin-pin-error').classList.add('hidden');
          $('admin-pin-input').value = '';
          renderAdminView(false);
          showToast('เข้าสู่ระบบแอดมินเรียบร้อยแล้ว', 'success');
        } else {
          $('admin-pin-error').textContent = res.error || 'รหัส PIN ไม่ถูกต้อง (ค่าเริ่มต้นคือ 1234)';
          $('admin-pin-error').classList.remove('hidden');
        }
      });

      $('btn-admin-logout').addEventListener('click', () => {
        ui.adminUnlocked = false;
        Store.clearAdminAuth();
        renderAdminView(false);
      });

    $('btn-export-csv').addEventListener('click', exportCsvReport);

    // QR Settings Live Preview & Save
    document.querySelectorAll('input[name="qrMode"]').forEach((r) => {
      r.addEventListener('change', () => {
        toggleQrModeFields(r.value);
        renderAdminQrPreview();
      });
    });
    $('cfg-promptpay-id').addEventListener('input', renderAdminQrPreview);
    $('cfg-lock-amount').addEventListener('change', renderAdminQrPreview);

    $('cfg-custom-qr-file').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      ui.pendingCustomQrDataUrl = await readFileAsDataUrl(file);
      renderAdminQrPreview();
    });

    $('btn-clear-custom-qr').addEventListener('click', () => {
      ui.pendingCustomQrDataUrl = '';
      $('cfg-custom-qr-file').value = '';
      renderAdminQrPreview();
    });

    $('admin-qr-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const state = Store.getState();
      const modeRadio = document.querySelector('input[name="qrMode"]:checked');
      state.payment.qrMode = modeRadio ? modeRadio.value : 'promptpay';
      state.payment.promptPayId = $('cfg-promptpay-id').value.trim();
      state.payment.lockAmountInQr = $('cfg-lock-amount').checked;
      state.payment.accountName = $('cfg-account-name').value.trim() || state.payment.accountName;
      state.payment.bankLabel = $('cfg-bank-label').value.trim() || state.payment.bankLabel;
      state.payment.minAmount = Math.max(1, Number($('cfg-min-amount').value) || 20);
      if (ui.pendingCustomQrDataUrl !== null) {
        state.payment.customQrDataUrl = ui.pendingCustomQrDataUrl;
        ui.pendingCustomQrDataUrl = null;
      }
      Store.commit();
      showToast('บันทึกการตั้งค่า QR Code เรียบร้อยแล้ว!', 'success');
    });

    // Promotions controls
    $('btn-save-hh').addEventListener('click', () => {
      const state = Store.getState();
      const enabled = $('promo-hh-toggle').checked;
      const mult = Number($('promo-hh-mult').value) || 2;
      const durMins = Number($('promo-hh-duration').value) || 0;
      state.promotions.happyHour.enabled = enabled;
      state.promotions.happyHour.multiplier = mult;
      state.promotions.happyHour.endsAt = enabled && durMins > 0 ? Date.now() + durMins * 60000 : null;
      Store.commit();
      showToast(
        enabled ? `เปิดโปรโมชั่น Golden Hour ×${mult} แล้ว!` : 'ปิดโปรโมชั่น Golden Hour แล้ว',
        'success'
      );
    });

    $('btn-save-pricing-rules').addEventListener('click', () => {
      const state = Store.getState();
      state.promotions.earlyBird.enabled = $('promo-eb-toggle').checked;
      state.promotions.earlyBird.bonusPercent = Math.max(1, Number($('promo-eb-percent').value) || 20);
      state.pricing.basePricePerVote = Math.max(1, Number($('cfg-base-price').value) || 10);
      state.pricing.shoutoutMinAmount = Math.max(0, Number($('cfg-shoutout-min').value) || 100);
      state.event.milestoneGoal = Math.max(50, Number($('cfg-milestone-goal').value) || 1000);
      Store.commit();
      showToast('บันทึกเรทราคาโหวตและโปรโมชั่นแล้ว!', 'success');
    });

    $('btn-add-package').addEventListener('click', () => {
      const state = Store.getState();
      state.pricing.packages.push({
        id: 'pkg_' + Date.now(),
        name: 'แพ็กเกจใหม่',
        amount: 200,
        baseVotes: 20,
        bonusVotes: 7,
        badge: '+35%',
        highlight: false,
        enabled: true,
      });
      Store.commit();
      showToast('เพิ่มแพ็กเกจโหวตใหม่แล้ว', 'success');
    });

    // Quick Band Count Stepper (+/- and Apply)
    $('btn-band-count-dec').addEventListener('click', () => {
      setTargetBandCount(Store.getState().bands.length - 1);
    });
    $('btn-band-count-inc').addEventListener('click', () => {
      setTargetBandCount(Store.getState().bands.length + 1);
    });
    $('btn-band-count-apply').addEventListener('click', () => {
      setTargetBandCount(Number($('cfg-band-count').value));
    });
    $('cfg-band-count').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        setTargetBandCount(Number($('cfg-band-count').value));
      }
    });

    // Add Full Band
    $('admin-add-band-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const state = Store.getState();
      const num = $('new-band-num').value.trim().toUpperCase();
      const name = $('new-band-name').value.trim();
      const genre = $('new-band-genre').value.trim();
      const song = $('new-band-song').value.trim();
      const color = $('new-band-color').value || '#658B28';
      const fileInput = $('new-band-poster');

      let poster = '';
      if (fileInput.files && fileInput.files[0]) {
        const raw = await readFileAsDataUrl(fileInput.files[0]);
        poster = await createSlipThumbnail(raw, 300);
      } else {
        const initials = name.replace(/[^A-Za-z0-9ก-ฮ]/g, '').slice(0, 2).toUpperCase() || 'FB';
        poster = Store.makeBandPosterSvg(initials, '#BDD7F8', '#F2D0E8', color, 'petals');
      }

      state.bands.push({
        id: 'band_' + Date.now(),
        number: num,
        name,
        genre,
        song,
        members: 5,
        votes: 0,
        color,
        accent: '#EC4899',
        poster,
      });
      Store.commit();
      e.target.reset();
      showToast(`เพิ่มวง Full Band "${name}" เรียบร้อยแล้ว!`, 'success');
    });

    // Slip Verification Mode form
    $('admin-verify-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const state = Store.getState();
      const modeRadio = document.querySelector('input[name="verifyMode"]:checked');
      state.verification.mode = modeRadio ? modeRadio.value : 'auto_qr';
      state.verification.apiProvider = $('cfg-api-provider').value;
      state.verification.apiEndpoint = $('cfg-api-endpoint').value.trim() || '/api/verify-slip';
      state.verification.branchId = $('cfg-api-branch').value.trim();
      state.verification.apiKey = $('cfg-api-key').value.trim();
      state.verification.allowFallbackToQueue = $('cfg-fallback-queue').checked;
      Store.commit();
      showToast('บันทึกการตั้งค่าระบบตรวจสลิปแล้ว!', 'success');
    });

    // Event Info & PIN form
    $('admin-event-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const state = Store.getState();
      const prevPin = state.adminPin;
      state.event.name = $('cfg-event-name').value.trim() || state.event.name;
      state.event.subtitle = $('cfg-event-subtitle').value.trim() || state.event.subtitle;
      state.event.dateLabel = $('cfg-event-venue').value.trim() || state.event.dateLabel;
      const newPin = $('cfg-admin-pin').value.trim();
      if (newPin.length >= 4) state.adminPin = newPin;
      Store.commit({ previousPin: prevPin });
      showToast('บันทึกข้อมูลงานและรหัส PIN แล้ว', 'success');
    });

    $('btn-reset-demo').addEventListener('click', async () => {
      if (window.confirm('ต้องการล้างข้อมูลธุรกรรมและรีเซ็ตเป็นค่าเริ่มต้นใช่หรือไม่?')) {
        await Store.resetDemoData();
        ui.lastSubmittedSlip = null;
        showToast('รีเซ็ตข้อมูลกลับเป็นค่าเริ่มต้นแล้ว', 'success');
      }
    });
    } // end if admin-pin-form exists
  }

  // ==================== BOOTSTRAP ====================
  async function boot() {
    applySiteModeChrome();
    bindEvents();
    Store.subscribe(renderAll);
    Store.onSyncError((err) => {
      if (err && err.status === 401) {
        ui.adminUnlocked = false;
        Store.clearAdminAuth();
        renderAdminView(false);
        showToast('สิทธิ์แอดมินหมดอายุ กรุณากรอก PIN เข้าสู่ระบบใหม่', 'error');
      } else {
        showToast('ซิงค์ขึ้น Cloud ไม่สำเร็จ: ' + (err && err.error ? err.error : 'ลองใหม่อีกครั้ง'), 'error');
      }
    });
    await Store.init();
    switchView(ui.currentView);
    setInterval(updateCountdownText, 1000);

    // Track passive scroll activity so background sync never stutters active scrolling
    let lastScrollAt = 0;
    window.addEventListener(
      'scroll',
      () => {
        lastScrollAt = Date.now();
      },
      { passive: true }
    );

    // Instant refresh the moment user switches back to Vote / Stage / Admin tab!
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !ui.modalOpen) {
        Store.refreshFromServer();
      }
    });
    window.addEventListener('focus', () => {
      if (!ui.modalOpen) {
        Store.refreshFromServer();
      }
    });

    // Fast diff-guarded polling (zero DOM work when state unchanged!)
    const pollMs = SITE_MODE === 'stage' ? 3000 : SITE_MODE === 'admin' ? 8000 : 5000;
    setInterval(() => {
      if (document.hidden) return;
      if (ui.modalOpen) return;
      if (Date.now() - lastScrollAt < 1200) return;
      Store.refreshFromServer();
    }, pollMs);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
