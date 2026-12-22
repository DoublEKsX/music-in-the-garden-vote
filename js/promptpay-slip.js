/**
 * PromptPay EMVCo QR Generator & Thai Bank Slip Mini-QR Verification Engine
 * Supports:
 * - BOT / EMVCo Thai PromptPay QR payload generation (Mobile / National ID / e-Wallet, static or locked amount)
 * - BOT Mini-QR TLV parser for Thai bank transfer slips (KBANK, SCB, BBL, KTB, BAY, TTB, GSB, etc.)
 * - Multi-region jsQR scanning for accurate detection of small corner QR codes on mobile screenshots
 * - Image fingerprinting (SHA-256 with fallback) for duplicate slip prevention
 * - Realistic demo e-slip PNG generator with embedded genuine Mini-QR for instant testing
 */
(function (global) {
  'use strict';

  const THAI_BANKS = {
    '002': { code: '002', short: 'BBL', name: 'ธนาคารกรุงเทพ', color: '#1E3A8A' },
    '004': { code: '004', short: 'KBANK', name: 'ธนาคารกสิกรไทย', color: '#138F2D' },
    '006': { code: '006', short: 'KTB', name: 'ธนาคารกรุงไทย', color: '#1BA5E1' },
    '011': { code: '011', short: 'TTB', name: 'ธนาคารทหารไทยธนชาต', color: '#0050F0' },
    '014': { code: '014', short: 'SCB', name: 'ธนาคารไทยพาณิชย์', color: '#4E2A84' },
    '022': { code: '022', short: 'CIMB', name: 'ธนาคารซีไอเอ็มบี ไทย', color: '#7E1416' },
    '024': { code: '024', short: 'UOB', name: 'ธนาคารยูโอบี', color: '#0B3979' },
    '025': { code: '025', short: 'BAY', name: 'ธนาคารกรุงศรีอยุธยา', color: '#FEC43B' },
    '030': { code: '030', short: 'GSB', name: 'ธนาคารออมสิน', color: '#EB198D' },
    '033': { code: '033', short: 'GHB', name: 'ธนาคารอาคารสงเคราะห์', color: '#F58220' },
    '034': { code: '034', short: 'BAAC', name: 'ธนาคาร ธ.ก.ส.', color: '#1A7B3B' },
    '067': { code: '067', short: 'TISCO', name: 'ธนาคารทิสโก้', color: '#12549F' },
    '069': { code: '069', short: 'KKP', name: 'ธนาคารเกียรตินาคินภัทร', color: '#5D4E8C' },
    '070': { code: '070', short: 'ICBC', name: 'ธนาคารไอซีบีซี (ไทย)', color: '#C8102E' },
    '073': { code: '073', short: 'LH', name: 'ธนาคารแลนด์ แอนด์ เฮ้าส์', color: '#6D6E71' },
    '098': { code: '098', short: 'SME', name: 'ธพว. (SME D Bank)', color: '#006837' },
    '999': { code: '999', short: 'PROMPTPAY', name: 'พร้อมเพย์ / วอลเล็ท', color: '#0F4C81' },
  };

  /**
   * CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) used by EMVCo & BOT Thai QR
   */
  function crc16ccitt(str) {
    let crc = 0xffff;
    for (let i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        if ((crc & 0x8000) !== 0) {
          crc = ((crc << 1) ^ 0x1021) & 0xffff;
        } else {
          crc = (crc << 1) & 0xffff;
        }
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function tlv(tag, value) {
    const val = String(value);
    const len = String(val.length).padStart(2, '0');
    return `${tag}${len}${val}`;
  }

  /**
   * Format PromptPay target (10-digit Thai mobile, 13-digit Citizen/Tax ID, or 15-digit e-Wallet)
   */
  function sanitizeTarget(raw) {
    return String(raw || '').replace(/[^0-9]/g, '');
  }

  function generatePromptPayPayload(rawTarget, amount) {
    const digits = sanitizeTarget(rawTarget);
    if (!digits) return '';

    let targetTag = '01';
    let formattedTarget = '';

    if (digits.length >= 15) {
      targetTag = '03';
      formattedTarget = digits.slice(0, 15);
    } else if (digits.length === 13) {
      targetTag = '02';
      formattedTarget = digits;
    } else if (digits.length === 10 && digits.startsWith('0')) {
      targetTag = '01';
      formattedTarget = '0066' + digits.slice(1);
    } else if (digits.length === 11 && digits.startsWith('66')) {
      targetTag = '01';
      formattedTarget = '00' + digits;
    } else {
      // Fallback: pad to 13 digits as mobile with 0066
      targetTag = '01';
      formattedTarget = ('0066' + digits.replace(/^0+/, '')).slice(0, 13).padEnd(13, '0');
    }

    const numericAmount = Number(amount);
    const hasAmount = Number.isFinite(numericAmount) && numericAmount > 0;

    const merchantInfo = tlv('00', 'A000000677010111') + tlv(targetTag, formattedTarget);

    let payload = '';
    payload += tlv('00', '01'); // Payload Format Indicator
    payload += tlv('01', hasAmount ? '12' : '11'); // 12 = Dynamic (locked amount), 11 = Static
    payload += tlv('29', merchantInfo); // PromptPay AID + Target
    payload += tlv('53', '764'); // THB Currency
    if (hasAmount) {
      payload += tlv('54', numericAmount.toFixed(2));
    }
    payload += tlv('58', 'TH'); // Country Code
    payload += '6304';
    payload += crc16ccitt(payload);

    return payload;
  }

  /**
   * Render any QR payload onto a canvas element with high contrast & crisp quiet zone
   */
  function renderQRToCanvas(canvas, payload, options) {
    const opts = Object.assign(
      { size: 260, margin: 16, dark: '#0B1221', light: '#FFFFFF', errorCorrection: 'M' },
      options || {}
    );
    if (!global.qrcode) {
      throw new Error('qrcode library is not loaded');
    }
    const qr = global.qrcode(0, opts.errorCorrection);
    qr.addData(payload);
    qr.make();

    const count = qr.getModuleCount();
    const size = opts.size;
    const margin = opts.margin;
    const drawSize = size - margin * 2;
    const cellSize = drawSize / count;

    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.light;
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = opts.dark;
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          const x = Math.floor(margin + c * cellSize);
          const y = Math.floor(margin + r * cellSize);
          const w = Math.ceil(margin + (c + 1) * cellSize) - x;
          const h = Math.ceil(margin + (r + 1) * cellSize) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
    return canvas;
  }

  /**
   * Parse EMVCo TLV string into a tag->value map
   */
  function parseTLV(str) {
    const map = {};
    let idx = 0;
    while (idx + 4 <= str.length) {
      const tag = str.slice(idx, idx + 2);
      const lenStr = str.slice(idx + 2, idx + 4);
      const len = parseInt(lenStr, 10);
      if (isNaN(len) || len < 0 || idx + 4 + len > str.length) {
        break;
      }
      const val = str.slice(idx + 4, idx + 4 + len);
      map[tag] = val;
      idx += 4 + len;
    }
    return map;
  }

  /**
   * Build a genuine BOT Thai Bank Slip Mini-QR payload
   */
  function buildSlipMiniQRPayload(bankCode, transRef) {
    const cleanBank = String(bankCode || '004').padStart(3, '0').slice(0, 3);
    const cleanRef = String(transRef || 'DEMO' + Date.now()).replace(/[^A-Za-z0-9]/g, '').slice(0, 25);
    const inner = tlv('00', '000001') + tlv('01', cleanBank) + tlv('02', cleanRef);
    let payload = tlv('00', inner) + tlv('51', 'TH') + '9104';
    payload += crc16ccitt(payload);
    return payload;
  }

  /**
   * Parse and validate a Thai Bank Slip Mini-QR payload
   * Returns structured metadata: { isValidThaiSlip, bankCode, bankName, bankShort, transRef, countryCode, crcValid, raw }
   */
  function parseThaiSlipQR(rawData) {
    const raw = String(rawData || '').trim();
    if (!raw || raw.length < 24) {
      return { isValidThaiSlip: false, reason: 'QR payload too short', raw };
    }

    const outer = parseTLV(raw);
    const payload00 = outer['00'];

    // Standard BOT Mini-QR has Tag 00 containing sub-tags: 00=000001, 01=BankCode, 02=TransRef
    if (payload00) {
      const inner = parseTLV(payload00);
      if (inner['00'] === '000001' && inner['01'] && inner['02']) {
        const bankCode = inner['01'];
        const transRef = inner['02'];
        const countryCode = outer['51'] || 'TH';

        let crcValid = null;
        if (outer['91'] && raw.endsWith(outer['91'])) {
          const withoutCrc = raw.slice(0, raw.length - 4);
          crcValid = crc16ccitt(withoutCrc) === outer['91'].toUpperCase();
        }

        const bankInfo = THAI_BANKS[bankCode] || {
          code: bankCode,
          short: 'BANK-' + bankCode,
          name: `ธนาคารรหัส ${bankCode}`,
          color: '#64748B',
        };

        return {
          isValidThaiSlip: true,
          format: 'BOT_MINI_QR',
          bankCode,
          bankName: bankInfo.name,
          bankShort: bankInfo.short,
          bankColor: bankInfo.color,
          transRef,
          countryCode,
          crcValid,
          raw,
        };
      }
    }

    // Some wallets / newer slips still encode recognizable reference patterns
    if (/^00\d{2}0006000001/.test(raw)) {
      const refMatch = raw.match(/0103(\d{3})02(\d{2})([A-Za-z0-9]+)/);
      if (refMatch) {
        const bankCode = refMatch[1];
        const refLen = parseInt(refMatch[2], 10);
        const transRef = refMatch[3].slice(0, refLen);
        const bankInfo = THAI_BANKS[bankCode] || {
          code: bankCode,
          short: 'BANK-' + bankCode,
          name: `ธนาคารรหัส ${bankCode}`,
          color: '#64748B',
        };
        return {
          isValidThaiSlip: true,
          format: 'BOT_MINI_QR_REGEX',
          bankCode,
          bankName: bankInfo.name,
          bankShort: bankInfo.short,
          bankColor: bankInfo.color,
          transRef,
          countryCode: 'TH',
          crcValid: null,
          raw,
        };
      }
    }

    return {
      isValidThaiSlip: false,
      reason: 'พบ QR Code แต่ไม่ใช่รูปแบบ Mini-QR สลิปโอนเงินธนาคารไทย',
      raw,
    };
  }

  /**
   * Scan an HTMLImageElement for a QR code using multi-region, multi-scale jsQR passes
   * Optimized for Thai bank e-slips where Mini-QR is typically placed in bottom-right / bottom-left corners
   */
  function scanSlipImageForQR(img) {
    if (!global.jsQR) {
      return { found: false, error: 'jsQR library is not loaded' };
    }

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return { found: false, error: 'Invalid image dimensions' };

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    function tryCrop(sx, sy, sw, sh, maxDim, highContrast) {
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));
      canvas.width = dw;
      canvas.height = dh;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, dw, dh);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

      const imageData = ctx.getImageData(0, 0, dw, dh);
      if (highContrast) {
        const d = imageData.data;
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          const v = lum > 145 ? 255 : 0;
          d[i] = d[i + 1] = d[i + 2] = v;
        }
      }

      const decoded = global.jsQR(imageData.data, dw, dh, {
        inversionAttempts: 'attemptBoth',
      });
      return decoded ? decoded.data : null;
    }

    // Strategic scan passes ordered by speed & hit-rate on real Thai e-slips
    const passes = [
      // 1. Full image downscaled (fast)
      [0, 0, w, h, 1000, false],
      // 2. Bottom-right corner (KBANK, SCB, KTB, BBL, TTB, BAY)
      [Math.floor(w * 0.45), Math.floor(h * 0.55), Math.ceil(w * 0.55), Math.ceil(h * 0.45), 900, false],
      // 3. Bottom half (covers centered or bottom-left Mini-QRs)
      [0, Math.floor(h * 0.5), w, Math.ceil(h * 0.5), 1100, false],
      // 4. Bottom-left corner
      [0, Math.floor(h * 0.55), Math.ceil(w * 0.55), Math.ceil(h * 0.45), 900, false],
      // 5. High-contrast bottom-right (handles stylized/watermark bank slip backgrounds!)
      [Math.floor(w * 0.45), Math.floor(h * 0.55), Math.ceil(w * 0.55), Math.ceil(h * 0.45), 900, true],
      // 6. High-contrast bottom half
      [0, Math.floor(h * 0.5), w, Math.ceil(h * 0.5), 1100, true],
      // 7. Full native high-res pass
      [0, 0, w, h, 1800, false],
      // 8. High-contrast full pass
      [0, 0, w, h, 1400, true],
    ];

    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      const data = tryCrop(p[0], p[1], p[2], p[3], p[4], p[5]);
      if (data) {
        const parsed = parseThaiSlipQR(data);
        return {
          found: true,
          raw: data,
          parsed,
          passIndex: i + 1,
        };
      }
    }

    return { found: false, raw: null, parsed: null };
  }

  /**
   * Compute SHA-256 fingerprint of an ArrayBuffer or DataURL string
   * Falls back cleanly to a deterministic 64-bit FNV-1a hex hash if crypto.subtle is unavailable (e.g. file://)
   */
  async function computeImageHash(dataUrl) {
    const str = String(dataUrl || '');
    try {
      if (global.crypto && global.crypto.subtle) {
        const enc = new TextEncoder().encode(str);
        const buf = await global.crypto.subtle.digest('SHA-256', enc);
        return Array.from(new Uint8Array(buf))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      }
    } catch (_) {
      // Fallback below
    }
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (
      'fnv_' +
      (h2 >>> 0).toString(16).padStart(8, '0') +
      (h1 >>> 0).toString(16).padStart(8, '0') +
      '_' +
      str.length
    );
  }

  /**
   * Generate a realistic Thai Bank E-Slip PNG data URL containing a genuine BOT Mini-QR code!
   * Useful for immediate testing of both real Mini-QR scanning AND duplicate slip detection.
   */
  function generateDemoSlipImage(options) {
    const opts = Object.assign(
      {
        bankCode: '004',
        amount: 100,
        senderName: 'นายสมชาย แฟนคลับ',
        receiverName: 'SOUNDCLASH LIVE OFFICIAL',
        receiverAccount: 'XXX-X-XX890-X',
        transRef: null,
      },
      options || {}
    );

    const bank = THAI_BANKS[opts.bankCode] || THAI_BANKS['004'];
    const now = new Date();
    const datePart =
      now.getFullYear().toString() +
      String(now.getMonth() + 1).padStart(2, '0') +
      String(now.getDate()).padStart(2, '0');
    const randPart = Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    const transRef = opts.transRef || `${datePart}${bank.code}${randPart}`;

    const miniQrPayload = buildSlipMiniQRPayload(bank.code, transRef);

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 920;
    const ctx = canvas.getContext('2d');

    // Slip paper background with subtle bank pattern
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(0, 0, 640, 920);

    // Top bank accent header
    ctx.fillStyle = bank.color;
    ctx.fillRect(0, 0, 640, 132);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 30px Prompt, sans-serif';
    ctx.fillText(bank.short + ' • E-SLIP (DEMO)', 36, 56);
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillText('โอนเงินสำเร็จ • Transaction Successful', 36, 94);

    // Verified badge
    ctx.fillStyle = '#10B981';
    ctx.beginPath();
    ctx.arc(576, 66, 26, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(564, 66);
    ctx.lineTo(573, 75);
    ctx.lineTo(590, 56);
    ctx.stroke();

    // Inner receipt card
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(28, 156, 584, 732);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.strokeRect(28, 156, 584, 732);

    // Timestamp
    const timeStr = now.toLocaleString('th-TH', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    ctx.fillStyle = '#64748B';
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillText(timeStr, 54, 198);

    // Sender
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 22px Prompt, sans-serif';
    ctx.fillText('จาก: ' + opts.senderName, 54, 250);
    ctx.fillStyle = '#64748B';
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillText(bank.name + '  XXX-X-XX123-X', 54, 282);

    // Arrow divider
    ctx.strokeStyle = '#CBD5E1';
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(54, 316);
    ctx.lineTo(586, 316);
    ctx.stroke();
    ctx.setLineDash([]);

    // Receiver
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 22px Prompt, sans-serif';
    ctx.fillText('ไปยัง: ' + opts.receiverName, 54, 362);
    ctx.fillStyle = '#64748B';
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillText('พร้อมเพย์ / บัญชีรับโหวต  ' + opts.receiverAccount, 54, 394);

    // Amount highlight box
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(54, 428, 532, 92);
    ctx.fillStyle = '#475569';
    ctx.font = '18px Prompt, sans-serif';
    ctx.fillText('จำนวนเงิน (Amount)', 76, 464);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 34px "JetBrains Mono", monospace';
    ctx.fillText(Number(opts.amount).toLocaleString('th-TH', { minimumFractionDigits: 2 }) + ' บาท', 76, 504);

    // Reference info on bottom left
    ctx.fillStyle = '#64748B';
    ctx.font = '16px Prompt, sans-serif';
    ctx.fillText('รหัสอ้างอิง (Transaction Ref)', 54, 594);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 18px "JetBrains Mono", monospace';
    ctx.fillText(transRef, 54, 624);

    ctx.fillStyle = '#64748B';
    ctx.font = '16px Prompt, sans-serif';
    ctx.fillText('ค่าธรรมเนียม: 0.00 บาท', 54, 670);
    ctx.fillText('สแกน Mini-QR เพื่อตรวจสอบสลิป', 54, 706);

    ctx.fillStyle = '#D97706';
    ctx.font = 'bold 15px Prompt, sans-serif';
    ctx.fillText('* สลิปจำลองสำหรับทดสอบระบบสแกน QR', 54, 848);

    // Draw genuine BOT Mini-QR on bottom right
    const qrCanvas = document.createElement('canvas');
    renderQRToCanvas(qrCanvas, miniQrPayload, {
      size: 210,
      margin: 12,
      dark: '#000000',
      light: '#FFFFFF',
      errorCorrection: 'M',
    });
    ctx.drawImage(qrCanvas, 376, 560);

    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(376, 560, 210, 210);

    ctx.fillStyle = '#475569';
    ctx.font = '14px Prompt, sans-serif';
    ctx.fillText('BOT Mini-QR Verified', 410, 794);

    return {
      dataUrl: canvas.toDataURL('image/png'),
      transRef,
      bankCode: bank.code,
      bankName: bank.name,
      miniQrPayload,
    };
  }

  /**
   * Utility: Load a DataURL or Blob URL into an HTMLImageElement
   */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('ไม่สามารถโหลดไฟล์รูปภาพได้'));
      img.src = src;
    });
  }

  global.PromptPaySlip = {
    THAI_BANKS,
    crc16ccitt,
    generatePromptPayPayload,
    renderQRToCanvas,
    buildSlipMiniQRPayload,
    parseThaiSlipQR,
    scanSlipImageForQR,
    computeImageHash,
    generateDemoSlipImage,
    loadImage,
  };
})(window);
