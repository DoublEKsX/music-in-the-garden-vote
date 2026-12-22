/**
 * Vercel Serverless Function: /api/state
 * Shared Cloud Persistence via Vercel Blob (Private Store) so separate subdomains
 * (vote, admin, stage) read and write the exact same real-time voting state securely.
 *
 * Security model:
 * - Public GET strips adminPin, Slip API keys, and pending/rejected slip images.
 * - Public voters submit via POST { action: "submit_vote" }, where vote counts and
 *   duplicate slip checks are enforced authoritatively on the server.
 * - Admin reads/writes require header `x-admin-pin` matching the stored adminPin.
 */
import { get, put } from '@vercel/blob';
import { metric } from '@vercel/functions';

const BLOB_PATH = 'bandvote/state.json';

// Warm in-memory fallback when BLOB_READ_WRITE_TOKEN is not yet attached
let memoryFallbackState = null;

function hasBlobToken() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

async function loadState() {
  if (!hasBlobToken()) {
    return { state: memoryFallbackState, storage: 'memory-fallback' };
  }
  try {
    const result = await get(BLOB_PATH, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { state: null, storage: 'vercel-blob' };
    }
    const data = await new Response(result.stream).json();
    return { state: data, storage: 'vercel-blob' };
  } catch (err) {
    // BlobNotFoundError on first boot before state.json is initialized
    const msg = String(err?.message || '');
    if (err?.name === 'BlobNotFoundError' || msg.toLowerCase().includes('not found') || msg.includes('404')) {
      return { state: null, storage: 'vercel-blob' };
    }
    throw err;
  }
}

async function saveState(state) {
  // Auto-expire Happy Hour timer if passed
  if (
    state?.promotions?.happyHour?.enabled &&
    state.promotions.happyHour.endsAt &&
    Date.now() > state.promotions.happyHour.endsAt
  ) {
    state.promotions.happyHour.enabled = false;
    state.promotions.happyHour.endsAt = null;
  }

  // Keep slip previews bounded so JSON payload stays compact and fast
  if (Array.isArray(state?.transactions) && state.transactions.length > 60) {
    for (let i = 60; i < state.transactions.length; i++) {
      state.transactions[i].slipPreview = '';
    }
  }

  if (!hasBlobToken()) {
    memoryFallbackState = state;
    return 'memory-fallback';
  }

  await put(BLOB_PATH, JSON.stringify(state), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 0,
    contentType: 'application/json',
  });
  return 'vercel-blob';
}

function sanitizePublicState(rawState) {
  if (!rawState) return null;
  const clone = JSON.parse(JSON.stringify(rawState));
  // Never expose Admin PIN or Slip API Secret to public vote/stage subdomains
  delete clone.adminPin;
  if (clone.verification) {
    clone.verification.apiKey = '';
  }
  // Keep public transactions privacy-safe (no full slip images sent to public voters)
  if (Array.isArray(clone.transactions)) {
    clone.transactions = clone.transactions.map((tx) => ({
      ...tx,
      slipPreview: '',
    }));
  }
  return clone;
}

function calculateServerVotes(state, rawAmount) {
  const amount = Math.max(0, Math.floor(Number(rawAmount) || 0));
  const basePrice = Math.max(1, Number(state.pricing?.basePricePerVote) || 10);
  const activePackages = (state.pricing?.packages || [])
    .filter((p) => p.enabled)
    .sort((a, b) => a.amount - b.amount);

  const exactPkg = activePackages.find((p) => p.amount === amount) || null;
  let baseVotes = Math.floor(amount / basePrice);
  let packageBonus = 0;

  if (exactPkg) {
    baseVotes = exactPkg.baseVotes;
    packageBonus = exactPkg.bonusVotes;
  } else if (amount > 0) {
    let bestTier = null;
    for (const p of activePackages) {
      if (amount >= p.amount) bestTier = p;
    }
    if (bestTier && bestTier.baseVotes > 0 && bestTier.bonusVotes > 0) {
      packageBonus = Math.floor(baseVotes * (bestTier.bonusVotes / bestTier.baseVotes));
    }
  }

  const subtotalAfterPkg = baseVotes + packageBonus;
  const eb = state.promotions?.earlyBird;
  const earlyBirdBonus = eb?.enabled
    ? Math.ceil(subtotalAfterPkg * ((Number(eb.bonusPercent) || 20) / 100))
    : 0;

  const subtotalBeforeMultiplier = subtotalAfterPkg + earlyBirdBonus;
  const hh = state.promotions?.happyHour;
  const hhActive = Boolean(hh?.enabled && (!hh.endsAt || Date.now() <= hh.endsAt));
  const multiplier = hhActive ? Math.max(1, Number(hh.multiplier) || 2) : 1;
  const totalVotes = Math.round(subtotalBeforeMultiplier * multiplier);

  return {
    amount,
    totalVotes,
    exactPackage: exactPkg,
    unlocksShoutout: amount >= (Number(state.pricing?.shoutoutMinAmount) || 100),
  };
}

export default async function handler(req, res) {
  const startedAt = performance.now();
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');

  try {
    const adminPinHeader = String(req.headers['x-admin-pin'] || '').trim();

    if (req.method === 'GET') {
      const { state, storage } = await loadState();
      if (!state) {
        return res.status(200).json({ initialized: false, storage });
      }
      const isAdmin = Boolean(adminPinHeader && adminPinHeader === String(state.adminPin || '1234'));
      return res.status(200).json({
        initialized: true,
        isAdmin,
        storage,
        state: isAdmin ? state : sanitizePublicState(state),
      });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const action = body.action || 'legacy_save';
      const { state: current, storage: readStorage } = await loadState();

      // 1. First-boot seed initialization (only if empty)
      if (action === 'init_seed') {
        if (current) {
          return res.status(200).json({
            ok: true,
            initialized: true,
            storage: readStorage,
            state: sanitizePublicState(current),
          });
        }
        if (!body.state || !Array.isArray(body.state.bands)) {
          return res.status(400).json({ ok: false, error: 'Invalid initial state' });
        }
        const storage = await saveState(body.state);
        return res.status(200).json({
          ok: true,
          initialized: true,
          storage,
          state: sanitizePublicState(body.state),
        });
      }

      if (!current) {
        return res.status(409).json({ ok: false, error: 'ระบบยังไม่ได้เริ่มต้นข้อมูล กรุณารีเฟรชหน้าเว็บ' });
      }

      // 2. Server-side Admin PIN verification
      if (action === 'admin_login') {
        const pin = String(body.pin || '').trim();
        const expected = String(current.adminPin || '1234');
        if (pin !== expected) {
          metric('bandvote.admin.login', 1, { outcome: 'rejected' });
          return res.status(401).json({ ok: false, error: 'รหัส PIN ไม่ถูกต้อง' });
        }
        metric('bandvote.admin.login', 1, { outcome: 'success' });
        return res.status(200).json({ ok: true, storage: readStorage, state: current });
      }

      // 3. Public Vote Submission (server-authoritative score calculation + duplicate guard)
      if (action === 'submit_vote') {
        const txIn = body.tx || {};
        const band = (current.bands || []).find((b) => b.id === txIn.bandId);
        if (!band) {
          return res.status(400).json({ ok: false, error: 'ไม่พบวง Full Band ที่เลือก' });
        }

        const minAmt = Number(current.payment?.minAmount) || 20;
        const calc = calculateServerVotes(current, txIn.amount);
        if (calc.amount < minAmt || calc.totalVotes <= 0) {
          return res.status(400).json({ ok: false, error: `ยอดโอนขั้นต่ำคือ ${minAmt} บาท` });
        }

        const cleanRef = txIn.transRef ? String(txIn.transRef).trim().toUpperCase() : '';
        const cleanHash = txIn.imageHash ? String(txIn.imageHash).trim() : '';
        const dup = (current.transactions || []).find((t) => {
          if (t.status === 'rejected') return false;
          if (cleanRef && t.transRef && String(t.transRef).toUpperCase() === cleanRef) return true;
          if (cleanHash && t.imageHash && t.imageHash === cleanHash) return true;
          return false;
        });

        if (dup) {
          metric('bandvote.votes.submitted', 1, { outcome: 'duplicate' });
          return res.status(409).json({
            ok: false,
            error: `สลิปนี้ถูกใช้งานไปแล้ว (โหวตให้วง ${dup.bandName})`,
            duplicate: true,
          });
        }

        const mode = current.verification?.mode || 'auto_qr';
        const hasValidRef = Boolean(cleanRef);
        let status = 'approved';
        if (mode === 'manual_queue' || (!hasValidRef && txIn.status === 'pending')) {
          status = 'pending';
        } else if (txIn.status === 'pending') {
          status = 'pending';
        }

        const tx = {
          id: 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          createdAt: Date.now(),
          bandId: band.id,
          bandName: band.name,
          voterName: String(txIn.voterName || '').trim().slice(0, 40) || 'แฟนคลับในสวน',
          shoutout: calc.unlocksShoutout ? String(txIn.shoutout || '').trim().slice(0, 120) : '',
          amount: calc.amount,
          votes: calc.totalVotes,
          packageName: calc.exactPackage ? calc.exactPackage.name : 'กำหนดยอดเอง',
          bankName: String(txIn.bankName || 'ไม่ระบุธนาคาร').slice(0, 60),
          bankShort: String(txIn.bankShort || 'SLIP').slice(0, 16),
          transRef: cleanRef,
          imageHash: cleanHash,
          slipPreview: typeof txIn.slipPreview === 'string' ? txIn.slipPreview.slice(0, 180000) : '',
          status,
          verifyMethod: String(txIn.verifyMethod || 'BOT Mini-QR Auto').slice(0, 60),
          note: '',
        };

        current.transactions = [tx, ...(current.transactions || [])];
        if (status === 'approved') {
          band.votes = (Number(band.votes) || 0) + tx.votes;
        }

        const storage = await saveState(current);
        metric('bandvote.votes.submitted', 1, { outcome: 'success', status });
        return res.status(200).json({
          ok: true,
          storage,
          tx: { ...tx, slipPreview: '' },
          state: sanitizePublicState(current),
        });
      }

      // 4. Admin Mutations (Protected by x-admin-pin header)
      if (action === 'admin_save' || action === 'admin_reset') {
        const expected = String(current.adminPin || '1234');
        if (!adminPinHeader || adminPinHeader !== expected) {
          metric('bandvote.admin.save', 1, { outcome: 'unauthorized' });
          return res.status(401).json({ ok: false, error: 'ไม่ได้รับอนุญาต กรุณาเข้าสู่ระบบแอดมินใหม่' });
        }
        if (!body.state || !Array.isArray(body.state.bands)) {
          return res.status(400).json({ ok: false, error: 'ข้อมูลไม่ถูกต้อง' });
        }
        // Preserve existing adminPin if omitted
        if (!body.state.adminPin) {
          body.state.adminPin = expected;
        }
        const storage = await saveState(body.state);
        metric('bandvote.admin.save', 1, { outcome: 'success', action });
        return res.status(200).json({ ok: true, storage, state: body.state });
      }

      return res.status(400).json({ ok: false, error: 'Unknown action' });
    }

    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    metric('bandvote.state.errors', 1, { method: req.method || 'unknown' });
    return res.status(500).json({ ok: false, error: err?.message || 'Internal Server Error' });
  } finally {
    metric('bandvote.state.duration_ms', performance.now() - startedAt, {
      method: req.method || 'unknown',
    });
  }
}
