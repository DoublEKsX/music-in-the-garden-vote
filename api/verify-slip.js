/**
 * Vercel Serverless Function: /api/verify-slip
 * Production-ready adapter for verifying genuine Thai bank transfer slips via SlipOK or EasySlip.
 *
 * Environment Variables (recommended for production):
 *   SLIP_PROVIDER      = "slipok" | "easyslip"
 *   SLIP_API_KEY       = your SlipOK x-authorization key or EasySlip Bearer token
 *   SLIPOK_BRANCH_ID   = your SlipOK Branch ID (when using SlipOK)
 *   EXPECTED_RECEIVER  = optional substring of receiver name or last 4 digits to enforce
 */
import { metric } from '@vercel/functions';

export default async function handler(req, res) {
  const startedAt = performance.now();
  if (req.method !== 'POST') {
    return res.status(405).json({ verified: false, error: 'Method Not Allowed' });
  }

  try {
    const { qrData, expectedAmount, provider, branchId, apiKey } = req.body || {};

    if (!qrData || typeof qrData !== 'string') {
      return res.status(400).json({ verified: false, error: 'ไม่พบข้อมูล Mini-QR ในคำขอ' });
    }

    const activeProvider = (process.env.SLIP_PROVIDER || provider || 'slipok').toLowerCase();
    const activeKey = process.env.SLIP_API_KEY || apiKey;
    const activeBranch = process.env.SLIPOK_BRANCH_ID || branchId;
    const expectedReceiver = (process.env.EXPECTED_RECEIVER || '').trim().toLowerCase();
    const minAmount = Number(expectedAmount) || 0;

    if (!activeKey) {
      return res.status(400).json({
        verified: false,
        error: 'ยังไม่ได้ตั้งค่า SLIP_API_KEY บนเซิร์ฟเวอร์หรือหน้าแอดมิน',
      });
    }

    if (activeProvider === 'easyslip') {
      const url = `https://developer.easyslip.com/api/v1/verify?payload=${encodeURIComponent(qrData)}`;
      const upstream = await fetch(url, {
        headers: { Authorization: `Bearer ${activeKey}` },
      });
      const json = await upstream.json();
      if (!upstream.ok || !json.data) {
        return res.status(400).json({
          verified: false,
          error: json.message || 'EasySlip ไม่พบข้อมูลสลิปนี้ในระบบธนาคาร',
        });
      }

      const amount = Number(json.data?.amount?.amount || 0);
      const receiverName = String(json.data?.receiver?.account?.name?.th || json.data?.receiver?.account?.name?.en || '');
      if (amount < minAmount) {
        return res.status(400).json({
          verified: false,
          error: `ยอดโอนบนสลิป (${amount} บาท) น้อยกว่ายอดแพ็กเกจ (${minAmount} บาท)`,
        });
      }
      if (expectedReceiver && !receiverName.toLowerCase().includes(expectedReceiver)) {
        return res.status(400).json({
          verified: false,
          error: 'บัญชีปลายทางบนสลิปไม่ตรงกับบัญชีรับโหวตของงาน',
        });
      }

      metric('bandvote.slip.verified', 1, { provider: 'easyslip', outcome: 'success' });
      return res.status(200).json({
        verified: true,
        provider: 'easyslip',
        amount,
        transRef: json.data.transRef,
        receiverName,
      });
    }

    // Default: SlipOK
    if (!activeBranch) {
      return res.status(400).json({ verified: false, error: 'ยังไม่ได้ระบุ SLIPOK_BRANCH_ID' });
    }

    const slipOkUrl = `https://api.slipok.com/api/line/apikey/${encodeURIComponent(activeBranch)}`;
    const upstream = await fetch(slipOkUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-authorization': activeKey,
      },
      body: JSON.stringify({ data: qrData, log: true }),
    });
    const json = await upstream.json();

    if (!upstream.ok || !json.success || !json.data) {
      return res.status(400).json({
        verified: false,
        error: json.message || 'SlipOK ปฏิเสธสลิป (อาจเป็นสลิปปลอมหรือสลิปซ้ำ)',
      });
    }

    const amount = Number(json.data.amount || 0);
    const receiverName = String(json.data.receiver?.displayName || json.data.receiver?.name || '');
    if (amount < minAmount) {
      return res.status(400).json({
        verified: false,
        error: `ยอดโอนบนสลิป (${amount} บาท) น้อยกว่ายอดแพ็กเกจ (${minAmount} บาท)`,
      });
    }
    if (expectedReceiver && !receiverName.toLowerCase().includes(expectedReceiver)) {
      return res.status(400).json({
        verified: false,
        error: 'บัญชีปลายทางบนสลิปไม่ตรงกับบัญชีรับโหวตของงาน',
      });
    }

    metric('bandvote.slip.verified', 1, { provider: 'slipok', outcome: 'success' });
    return res.status(200).json({
      verified: true,
      provider: 'slipok',
      amount,
      transRef: json.data.transRef,
      receiverName,
    });
  } catch (err) {
    metric('bandvote.slip.verified', 1, { outcome: 'error' });
    return res.status(500).json({
      verified: false,
      error: err?.message || 'Internal verification error',
    });
  } finally {
    metric('bandvote.slip.duration_ms', performance.now() - startedAt);
  }
}
