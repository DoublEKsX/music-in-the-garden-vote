/**
 * Music in the Garden (Full Band Edition) — BandVote State Store
 * Tiered vote packages, live promotions (Golden Hour x2 / Early Bloom +20%),
 * duplicate slip guard, and local/server persistence.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'music_in_the_garden_fullband_v3';

  /**
   * Generate ethereal pastel-garden & chrome emblem SVG artwork for Full Bands
   */
  function makeBandPosterSvg(initials, sky1, sky2, accent, motif) {
    const motifs = {
      petals: `<circle cx="38" cy="44" r="14" fill="${accent}" opacity="0.24"/>
               <circle cx="162" cy="52" r="18" fill="${sky2}" opacity="0.38"/>
               <circle cx="152" cy="158" r="12" fill="${accent}" opacity="0.28"/>
               <path d="M0 162 Q 55 136, 110 158 T 200 152 L 200 200 L 0 200 Z" fill="#6D8E36" opacity="0.38"/>`,
      vinyl: `<circle cx="100" cy="100" r="74" fill="none" stroke="#ffffff" stroke-width="2" opacity="0.7"/>
              <circle cx="100" cy="100" r="56" fill="none" stroke="${accent}" stroke-width="1.6" opacity="0.5"/>
              <path d="M0 166 Q 50 144, 100 164 T 200 158 L 200 200 L 0 200 Z" fill="#5D7D2B" opacity="0.34"/>`,
      waves: `<path d="M0 146 Q 50 120, 100 146 T 200 146 L 200 200 L 0 200 Z" fill="${accent}" opacity="0.24"/>
              <path d="M0 168 Q 50 148, 100 168 T 200 168 L 200 200 L 0 200 Z" fill="#6D8E36" opacity="0.4"/>`,
      strings: `<line x1="28" y1="0" x2="28" y2="200" stroke="#ffffff" stroke-width="1" opacity="0.5"/>
                <line x1="56" y1="0" x2="56" y2="200" stroke="#ffffff" stroke-width="1" opacity="0.4"/>
                <line x1="144" y1="0" x2="144" y2="200" stroke="#ffffff" stroke-width="1" opacity="0.4"/>
                <line x1="172" y1="0" x2="172" y2="200" stroke="#ffffff" stroke-width="1" opacity="0.5"/>
                <path d="M0 165 Q 60 142, 120 162 T 200 154 L 200 200 L 0 200 Z" fill="#6D8E36" opacity="0.36"/>`,
      stars: `<polygon points="100,22 106,42 126,48 106,54 100,74 94,54 74,48 94,42" fill="#ffffff" opacity="0.7"/>
              <circle cx="42" cy="56" r="5" fill="#ffffff" opacity="0.7"/>
              <circle cx="158" cy="64" r="4" fill="${accent}" opacity="0.5"/>
              <path d="M0 164 Q 55 142, 110 162 T 200 154 L 200 200 L 0 200 Z" fill="#5D7D2B" opacity="0.36"/>`,
      notes: `<circle cx="46" cy="146" r="10" fill="${accent}" opacity="0.3"/>
              <circle cx="154" cy="48" r="12" fill="#ffffff" opacity="0.55"/>
              <path d="M0 162 Q 50 138, 100 160 T 200 150 L 200 200 L 0 200 Z" fill="#6D8E36" opacity="0.38"/>`,
    };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <defs>
        <linearGradient id="sky" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="${sky1}"/>
          <stop offset="55%" stop-color="${sky2}"/>
          <stop offset="100%" stop-color="#FFF2F6"/>
        </linearGradient>
        <linearGradient id="chrome" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#FFFFFF"/>
          <stop offset="44%" stop-color="#475569"/>
          <stop offset="62%" stop-color="#94A3B8"/>
          <stop offset="100%" stop-color="#1E293B"/>
        </linearGradient>
      </defs>
      <rect width="200" height="200" fill="url(#sky)"/>
      ${motifs[motif] || motifs.petals}
      <text x="100" y="114" text-anchor="middle" font-family="Cinzel, Georgia, serif" font-weight="700" font-size="52" fill="url(#chrome)" stroke="#ffffff" stroke-width="1.2">${initials}</text>
      <rect x="64" y="130" width="72" height="4" rx="2" fill="${accent}" opacity="0.88"/>
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  function createDefaultState() {
    const now = Date.now();
    return {
      version: 3,
      event: {
        name: 'MUSIC IN THE GARDEN',
        tagline: 'ALL MUSIC IS BEAUTIFUL',
        categoryLabel: 'Full Band',
        dateLabel: '5 February 2027',
        organizer: 'ENG • SMO คณะวิศวกรรมศาสตร์',
        subtitle: 'ร่วมโหวตเชียร์วงดนตรี Full Band ที่คุณชื่นชอบ ผ่านคิวอาร์โค้ดพร้อมเพย์ ตรวจสลิปอัตโนมัติ คะแนนขึ้นจอทันที',
        venue: 'คณะวิศวกรรมศาสตร์ • Garden Main Stage',
        status: 'LIVE',
        milestoneGoal: 1000,
        milestoneReward: 'ปลดล็อกโชว์พิเศษ Sunset Encore + สุ่มแจกของที่ระลึก SMO 5 รางวัลจากเลข Ref สลิป!',
      },
      adminPin: '1234',
      payment: {
        qrMode: 'promptpay', // 'promptpay' | 'custom'
        promptPayId: '0891234567',
        accountName: 'สโมสรนักศึกษาคณะวิศวกรรมศาสตร์ (DEMO)',
        bankLabel: 'พร้อมเพย์ (PromptPay) / บัญชีกลางกิจกรรม SMO',
        lockAmountInQr: true,
        customQrDataUrl: '',
        minAmount: 20,
      },
      verification: {
        mode: 'auto_qr', // 'auto_qr' | 'manual_queue' | 'api_proxy'
        apiProvider: 'slipok',
        apiEndpoint: '/api/verify-slip',
        apiKey: '',
        branchId: '',
        requireThaiMiniQr: true,
        allowFallbackToQueue: true,
      },
      pricing: {
        basePricePerVote: 10,
        shoutoutMinAmount: 100,
        packages: [
          {
            id: 'pkg_20',
            name: 'Seedling ต้นกล้า',
            amount: 20,
            baseVotes: 2,
            bonusVotes: 0,
            badge: 'ขั้นต่ำ',
            highlight: false,
            enabled: true,
          },
          {
            id: 'pkg_50',
            name: 'Daisy Fan สายเชียร์',
            amount: 50,
            baseVotes: 5,
            bonusVotes: 1,
            badge: '+20%',
            highlight: false,
            enabled: true,
          },
          {
            id: 'pkg_100',
            name: 'Blossom Lover',
            amount: 100,
            baseVotes: 10,
            bonusVotes: 3,
            badge: 'ยอดนิยม +30%',
            highlight: true,
            enabled: true,
          },
          {
            id: 'pkg_300',
            name: 'Garden VIP',
            amount: 300,
            baseVotes: 30,
            bonusVotes: 12,
            badge: '+40%',
            highlight: false,
            enabled: true,
          },
          {
            id: 'pkg_500',
            name: 'Secret Garden',
            amount: 500,
            baseVotes: 50,
            bonusVotes: 25,
            badge: 'คุ้มสุด +50%',
            highlight: false,
            enabled: true,
          },
          {
            id: 'pkg_1000',
            name: 'Crown of Garden',
            amount: 1000,
            baseVotes: 100,
            bonusVotes: 60,
            badge: 'แบกวง +60%',
            highlight: false,
            enabled: true,
          },
        ],
      },
      promotions: {
        happyHour: {
          enabled: false,
          multiplier: 2,
          title: '✨ GOLDEN HOUR ENCORE คะแนนคูณ 2!',
          description: 'ช่วงนาทีทองระหว่างโชว์สดในสวน ทุกแพ็กเกจโหวตรับคะแนนคูณ 2 ทันที',
          endsAt: null,
        },
        earlyBird: {
          enabled: false,
          bonusPercent: 20,
          title: '🌷 EARLY BLOOM โหวตไวรับเพิ่ม +20%',
          description: 'โหวตก่อนเริ่มโชว์หลัก รับคะแนนโบนัสพิเศษเพิ่มอีก 20% ทุกแพ็กเกจ',
        },
      },
      bands: [
        {
          id: 'band_1',
          number: 'FB01',
          name: 'GEAR & PETALS',
          genre: 'Indie Pop / City Rock',
          song: 'ดอกไม้ข้างช็อปวิศวะ',
          members: 5,
          votes: 146,
          color: '#658B28',
          accent: '#EC4899',
          poster: makeBandPosterSvg('GP', '#BDD7F8', '#F2D0E8', '#658B28', 'petals'),
        },
        {
          id: 'band_2',
          number: 'FB02',
          name: 'CIRCUIT BLOOM',
          genre: 'Alternative / Synth-Pop',
          song: 'สัญญาณหัวใจ (404 Love)',
          members: 5,
          votes: 128,
          color: '#DB2777',
          accent: '#8B5CF6',
          poster: makeBandPosterSvg('CB', '#D6CEFA', '#F9CDE3', '#DB2777', 'vinyl'),
        },
        {
          id: 'band_3',
          number: 'FB03',
          name: 'OVERCLOCK 99',
          genre: 'Modern Rock / Pop Punk',
          song: 'วิ่งตามแสงเย็น',
          members: 4,
          votes: 112,
          color: '#4F77B8',
          accent: '#6366F1',
          poster: makeBandPosterSvg('99', '#B8D4F6', '#D5DCFA', '#4F77B8', 'waves'),
        },
        {
          id: 'band_4',
          number: 'FB04',
          name: 'GARDEN FREQUENCY',
          genre: 'Funk Rock / Groove',
          song: 'คลื่นเสียงในทุ่งดอกไม้',
          members: 6,
          votes: 95,
          color: '#5C8224',
          accent: '#10B981',
          poster: makeBandPosterSvg('GF', '#CBE5F6', '#E4F0D5', '#5C8224', 'strings'),
        },
        {
          id: 'band_5',
          number: 'FB05',
          name: 'PASTEL AMPLIFIER',
          genre: 'T-Pop / Dream Rock',
          song: 'ฝากสายลมบอกเธอ',
          members: 5,
          votes: 82,
          color: '#C0569B',
          accent: '#F472B6',
          poster: makeBandPosterSvg('PA', '#E5D4F9', '#FCE0EC', '#C0569B', 'stars'),
        },
        {
          id: 'band_6',
          number: 'FB06',
          name: 'SILVER CHORD',
          genre: 'Britpop / Alternative',
          song: 'คืนวันกุมภาที่สวนวิศวะ',
          members: 5,
          votes: 68,
          color: '#6D68B8',
          accent: '#38BDF8',
          poster: makeBandPosterSvg('SC', '#C5DDF8', '#E5D5F9', '#6D68B8', 'notes'),
        },
      ],
      transactions: [
        {
          id: 'tx_seed_1',
          createdAt: now - 1000 * 60 * 14,
          bandId: 'band_1',
          bandName: 'GEAR & PETALS',
          voterName: 'นิว วิศวะคอม',
          shoutout: 'โซโล่กีตาร์ละมุนมากเพื่อน! เอาแชมป์ Full Band ไปเลย 🌸',
          amount: 300,
          votes: 42,
          packageName: 'Garden VIP',
          bankName: 'ธนาคารกสิกรไทย',
          bankShort: 'KBANK',
          transRef: '20270205004SEED88101',
          imageHash: 'seed_hash_1',
          slipPreview: '',
          status: 'approved',
          verifyMethod: 'BOT Mini-QR Auto',
        },
        {
          id: 'tx_seed_2',
          createdAt: now - 1000 * 60 * 9,
          bandId: 'band_2',
          bandName: 'CIRCUIT BLOOM',
          voterName: 'เมย์ เครื่องกล',
          shoutout: 'ซาวด์ซินธ์กับกลองแน่นมาก บรรยากาศในสวนดีสุดๆ 🎶',
          amount: 100,
          votes: 13,
          packageName: 'Blossom Lover',
          bankName: 'ธนาคารไทยพาณิชย์',
          bankShort: 'SCB',
          transRef: '20270205014SEED88102',
          imageHash: 'seed_hash_2',
          slipPreview: '',
          status: 'approved',
          verifyMethod: 'BOT Mini-QR Auto',
        },
        {
          id: 'tx_seed_3',
          createdAt: now - 1000 * 60 * 4,
          bandId: 'band_3',
          bandName: 'OVERCLOCK 99',
          voterName: 'ต้น ไฟฟ้า ปี 3',
          shoutout: 'มันส์จัดดด พังสวนไปเลยเพื่อน ดันขึ้นที่ 1!',
          amount: 500,
          votes: 75,
          packageName: 'Secret Garden',
          bankName: 'ธนาคารกรุงไทย',
          bankShort: 'KTB',
          transRef: '20270205006SEED88103',
          imageHash: 'seed_hash_3',
          slipPreview: '',
          status: 'approved',
          verifyMethod: 'BOT Mini-QR Auto',
        },
      ],
    };
  }

  let state = null;
  let serverAvailable = false;
  let storageType = 'browser';
  let activeAdminPin = '';
  let lastStateSignature = '';
  let syncEpoch = 0;
  let syncInFlight = false;
  let syncQueued = false;
  let queuedAction = 'admin_save';
  let queuedPrevPin = '';
  let lastSyncErrorCallback = null;
  const listeners = new Set();

  function onSyncError(fn) {
    lastSyncErrorCallback = fn;
  }

  function notify(meta) {
    listeners.forEach((fn) => {
      try {
        fn(state, meta || {});
      } catch (err) {
        console.error('Store listener error:', err);
      }
    });
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.version === 3 && parsed.bands && parsed.pricing && parsed.payment) {
          return parsed;
        }
      }
    } catch (err) {
      console.warn('Could not read localStorage:', err);
    }
    return createDefaultState();
  }

  function saveLocalState() {
    try {
      let serialized;
      if (state.transactions && state.transactions.length > 40) {
        const clone = JSON.parse(JSON.stringify(state));
        for (let i = 40; i < clone.transactions.length; i++) {
          clone.transactions[i].slipPreview = '';
        }
        serialized = JSON.stringify(clone);
      } else {
        serialized = JSON.stringify(state);
      }
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch (err) {
      try {
        const stripped = JSON.parse(JSON.stringify(state));
        stripped.transactions.forEach((t, idx) => {
          if (idx > 8) t.slipPreview = '';
        });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stripped));
      } catch (_) {
        console.warn('localStorage quota exceeded');
      }
    }
  }

  function buildAuthHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    if (activeAdminPin) headers['x-admin-pin'] = activeAdminPin;
    return headers;
  }

  /**
   * Serialized latest-state sync queue:
   * Prevents concurrent POST race conditions when clicking +/- bands rapidly!
   * Always guarantees the newest local state is what lands in Vercel Blob.
   */
  async function flushAdminSyncQueue() {
    if (!serverAvailable) return { ok: true };
    if (syncInFlight) {
      syncQueued = true;
      return { ok: true, queued: true };
    }

    syncInFlight = true;
    let lastResult = { ok: true };

    try {
      while (true) {
        syncQueued = false;
        const actionToSend = queuedAction || 'admin_save';
        const pinToSend = queuedPrevPin || activeAdminPin;
        queuedAction = 'admin_save';
        queuedPrevPin = '';

        // Snapshot latest state right before sending
        const payloadState = JSON.parse(JSON.stringify(state));
        const headers = { 'Content-Type': 'application/json' };
        if (pinToSend) headers['x-admin-pin'] = pinToSend;

        try {
          const res = await fetch('/api/state?_t=' + Date.now(), {
            method: 'POST',
            cache: 'no-store',
            headers,
            body: JSON.stringify({ action: actionToSend, state: payloadState }),
          });
          const json = await res.json();
          if (res.ok && json.ok) {
            if (json.storage) storageType = json.storage;
            if (payloadState.adminPin) activeAdminPin = String(payloadState.adminPin);
            lastStateSignature = JSON.stringify(state);
            lastResult = { ok: true };
          } else {
            lastResult = { ok: false, status: res.status, error: json.error || 'บันทึกขึ้น Cloud ไม่สำเร็จ' };
            if (lastSyncErrorCallback) lastSyncErrorCallback(lastResult);
          }
        } catch (err) {
          lastResult = { ok: false, error: err.message };
          if (lastSyncErrorCallback) lastSyncErrorCallback(lastResult);
        }

        if (!syncQueued) break;
      }
    } finally {
      syncInFlight = false;
    }

    return lastResult;
  }

  function migrateEventDate(s) {
    if (s && s.event && s.event.dateLabel === '4 – 5 February 2027') {
      s.event.dateLabel = '5 February 2027';
      return true;
    }
    return false;
  }

  async function init() {
    state = loadLocalState();
    let migrated = migrateEventDate(state);
    if (window.location.protocol.startsWith('http')) {
      try {
        const res = await fetch('/api/state?_t=' + Date.now(), {
          cache: 'no-store',
          headers: activeAdminPin ? { 'x-admin-pin': activeAdminPin } : {},
        });
        if (res.ok) {
          const data = await res.json();
          serverAvailable = true;
          storageType = data.storage || 'server';

          const serverState = data.state || (data.version === 3 ? data : null);
          if (serverState && serverState.bands && serverState.pricing && serverState.payment) {
            state = serverState;
            migrated = migrateEventDate(state) || migrated;
            lastStateSignature = JSON.stringify(state);
            saveLocalState();
          } else {
            // Initialize cloud/server state cleanly on first boot
            const seedRes = await fetch('/api/state?_t=' + Date.now(), {
              method: 'POST',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'init_seed', state }),
            });
            if (seedRes.ok) {
              const seedJson = await seedRes.json();
              if (seedJson.storage) storageType = seedJson.storage;
              if (seedJson.state && seedJson.state.bands) {
                state = seedJson.state;
                lastStateSignature = JSON.stringify(state);
                saveLocalState();
              }
            }
          }
        }
      } catch (_) {
        serverAvailable = false;
        storageType = 'browser';
      }
    }
    if (migrated) saveLocalState();
    notify({ background: false });
    return state;
  }

  async function refreshFromServer() {
    if (!serverAvailable || !window.location.protocol.startsWith('http')) return false;
    // Never overwrite local admin state while a write is in-flight or queued!
    if (syncInFlight || syncQueued) return false;

    const epochBefore = syncEpoch;
    try {
      const res = await fetch('/api/state?_t=' + Date.now(), {
        cache: 'no-store',
        headers: activeAdminPin ? { 'x-admin-pin': activeAdminPin } : {},
      });
      if (!res.ok) return false;
      // Discard stale GET if a local edit happened while GET was in-flight
      if (syncEpoch !== epochBefore || syncInFlight || syncQueued) return false;

      const data = await res.json();
      const serverState = data.state || (data.version === 3 ? data : null);
      if (serverState && serverState.bands && serverState.pricing && serverState.payment) {
        const sig = JSON.stringify(serverState);
        if (sig === lastStateSignature) {
          return false;
        }
        lastStateSignature = sig;
        if (data.storage) storageType = data.storage;
        state = serverState;
        saveLocalState();
        notify({ background: true });
        return true;
      }
    } catch (_) {
      // Transient network hiccup — skip silently
    }
    return false;
  }

  async function verifyAdminPin(pin) {
    const cleanPin = String(pin || '').trim();
    if (!cleanPin) return { ok: false, error: 'กรุณากรอกรหัส PIN' };

    if (serverAvailable) {
      try {
        const res = await fetch('/api/state?_t=' + Date.now(), {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'admin_login', pin: cleanPin }),
        });
        const data = await res.json();
        if (res.ok && data.ok && data.state) {
          activeAdminPin = cleanPin;
          state = data.state;
          lastStateSignature = JSON.stringify(state);
          if (data.storage) storageType = data.storage;
          saveLocalState();
          notify({ background: false });
          return { ok: true };
        }
        return { ok: false, error: data.error || 'รหัส PIN ไม่ถูกต้อง' };
      } catch (err) {
        return { ok: false, error: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้: ' + err.message };
      }
    }

    // Offline / local fallback
    if (cleanPin === String(state.adminPin || '1234')) {
      activeAdminPin = cleanPin;
      return { ok: true };
    }
    return { ok: false, error: 'รหัส PIN ไม่ถูกต้อง' };
  }

  function clearAdminAuth() {
    activeAdminPin = '';
  }

  function commit(options) {
    if (
      state.promotions.happyHour.enabled &&
      state.promotions.happyHour.endsAt &&
      Date.now() > state.promotions.happyHour.endsAt
    ) {
      state.promotions.happyHour.enabled = false;
      state.promotions.happyHour.endsAt = null;
    }
    syncEpoch++;
    lastStateSignature = JSON.stringify(state);
    saveLocalState();
    queuedAction = (options && options.action) || 'admin_save';
    if (options && options.previousPin) queuedPrevPin = options.previousPin;
    const syncPromise = flushAdminSyncQueue();
    notify({ background: false });
    return syncPromise;
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function calculateVoteBreakdown(rawAmount) {
    const amount = Math.max(0, Math.floor(Number(rawAmount) || 0));
    const basePrice = Math.max(1, Number(state.pricing.basePricePerVote) || 10);
    const activePackages = state.pricing.packages
      .filter((p) => p.enabled)
      .sort((a, b) => a.amount - b.amount);

    const exactPkg = activePackages.find((p) => p.amount === amount) || null;
    let baseVotes = Math.floor(amount / basePrice);
    let packageBonus = 0;
    let matchedPackage = exactPkg;

    if (exactPkg) {
      baseVotes = exactPkg.baseVotes;
      packageBonus = exactPkg.bonusVotes;
    } else if (amount > 0) {
      let bestTier = null;
      for (const p of activePackages) {
        if (amount >= p.amount) bestTier = p;
      }
      if (bestTier && bestTier.baseVotes > 0 && bestTier.bonusVotes > 0) {
        const bonusRate = bestTier.bonusVotes / bestTier.baseVotes;
        packageBonus = Math.floor(baseVotes * bonusRate);
        matchedPackage = bestTier;
      }
    }

    const subtotalAfterPkg = baseVotes + packageBonus;
    const earlyBirdOn = Boolean(state.promotions.earlyBird.enabled);
    const earlyBirdBonus = earlyBirdOn
      ? Math.ceil(subtotalAfterPkg * ((Number(state.promotions.earlyBird.bonusPercent) || 20) / 100))
      : 0;

    const subtotalBeforeMultiplier = subtotalAfterPkg + earlyBirdBonus;

    const hh = state.promotions.happyHour;
    const hhActive = Boolean(hh.enabled && (!hh.endsAt || Date.now() <= hh.endsAt));
    const multiplier = hhActive ? Math.max(1, Number(hh.multiplier) || 2) : 1;
    const totalVotes = Math.round(subtotalBeforeMultiplier * multiplier);
    const happyHourBonus = totalVotes - subtotalBeforeMultiplier;

    return {
      amount,
      baseVotes,
      packageBonus,
      earlyBirdBonus,
      subtotalBeforeMultiplier,
      multiplier,
      happyHourBonus,
      totalVotes,
      matchedPackage,
      exactPackage: exactPkg,
      unlocksShoutout: amount >= (Number(state.pricing.shoutoutMinAmount) || 100),
      effectiveBahtPerVote: totalVotes > 0 ? amount / totalVotes : 0,
    };
  }

  function findDuplicateSlip(transRef, imageHash) {
    const cleanRef = transRef ? String(transRef).trim().toUpperCase() : '';
    return state.transactions.find((tx) => {
      if (tx.status === 'rejected') return false;
      if (cleanRef && tx.transRef && tx.transRef.toUpperCase() === cleanRef) return true;
      if (imageHash && tx.imageHash && tx.imageHash === imageHash) return true;
      return false;
    });
  }

  async function submitVote(txInput) {
    if (serverAvailable) {
      syncEpoch++;
      const res = await fetch('/api/state?_t=' + Date.now(), {
        method: 'POST',
        cache: 'no-store',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ action: 'submit_vote', tx: txInput }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'บันทึกคะแนนโหวตไม่สำเร็จ');
      }
      if (data.state && data.state.bands) {
        state = data.state;
        lastStateSignature = JSON.stringify(state);
        saveLocalState();
      }
      notify({ background: false });
      return data.tx;
    }

    // Offline / browser fallback
    return addTransactionLocal(txInput);
  }

  function addTransactionLocal(txInput) {
    const band = state.bands.find((b) => b.id === txInput.bandId);
    if (!band) throw new Error('ไม่พบวงดนตรีที่เลือก');

    const tx = {
      id: 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      createdAt: Date.now(),
      bandId: band.id,
      bandName: band.name,
      voterName: (txInput.voterName || '').trim() || 'แฟนคลับในสวน',
      shoutout: (txInput.shoutout || '').trim().slice(0, 120),
      amount: Number(txInput.amount) || 0,
      votes: Number(txInput.votes) || 0,
      packageName: txInput.packageName || 'กำหนดยอดเอง',
      bankName: txInput.bankName || 'ไม่ระบุธนาคาร',
      bankShort: txInput.bankShort || 'SLIP',
      transRef: txInput.transRef || '',
      imageHash: txInput.imageHash || '',
      slipPreview: txInput.slipPreview || '',
      status: txInput.status || 'approved',
      verifyMethod: txInput.verifyMethod || 'BOT Mini-QR Auto',
      note: txInput.note || '',
    };

    state.transactions.unshift(tx);
    if (tx.status === 'approved') {
      band.votes += tx.votes;
    }
    commit();
    return tx;
  }

  function approveTransaction(txId) {
    const tx = state.transactions.find((t) => t.id === txId);
    if (!tx || tx.status !== 'pending') return false;
    const band = state.bands.find((b) => b.id === tx.bandId);
    tx.status = 'approved';
    tx.verifyMethod = 'แอดมินอนุมัติแล้ว';
    if (band) band.votes += tx.votes;
    commit();
    return true;
  }

  function rejectTransaction(txId, reason) {
    const tx = state.transactions.find((t) => t.id === txId);
    if (!tx) return false;
    if (tx.status === 'approved') {
      const band = state.bands.find((b) => b.id === tx.bandId);
      if (band) band.votes = Math.max(0, band.votes - tx.votes);
    }
    tx.status = 'rejected';
    tx.note = reason || 'ไม่ผ่านการตรวจสอบโดยแอดมิน';
    commit();
    return true;
  }

  function getSortedBands() {
    return [...state.bands].sort((a, b) => b.votes - a.votes);
  }

  function getTotalVotes() {
    return state.bands.reduce((sum, b) => sum + (Number(b.votes) || 0), 0);
  }

  function getTotalRevenue() {
    return state.transactions
      .filter((t) => t.status === 'approved')
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  }

  function getTopSupporters(limit) {
    const map = {};
    state.transactions
      .filter((t) => t.status === 'approved')
      .forEach((t) => {
        const key = t.voterName || 'แฟนคลับในสวน';
        if (!map[key]) {
          map[key] = { name: key, votes: 0, amount: 0, favBand: t.bandName };
        }
        map[key].votes += t.votes;
        map[key].amount += t.amount;
        map[key].favBand = t.bandName;
      });
    return Object.values(map)
      .sort((a, b) => b.votes - a.votes)
      .slice(0, limit || 5);
  }

  async function resetDemoData() {
    const prevPin = activeAdminPin;
    state = createDefaultState();
    return commit({ action: 'admin_reset', previousPin: prevPin });
  }

  global.BandStore = {
    init,
    refreshFromServer,
    verifyAdminPin,
    clearAdminAuth,
    onSyncError,
    getState: () => state,
    isServerSynced: () => serverAvailable,
    getStorageType: () => storageType,
    subscribe,
    commit,
    calculateVoteBreakdown,
    findDuplicateSlip,
    submitVote,
    addTransaction: addTransactionLocal,
    approveTransaction,
    rejectTransaction,
    getSortedBands,
    getTotalVotes,
    getTotalRevenue,
    getTopSupporters,
    makeBandPosterSvg,
    resetDemoData,
  };
})(window);
