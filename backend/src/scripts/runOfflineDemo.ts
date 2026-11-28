// [DEVELOPED / MODIFIED FROM PRAKTIKUM]: Skrip demo offline 1-perintah tanpa API key eksternal maupun database.
import { SimulationScenario } from '@prisma/client';
import { env } from '../config/env.js';
import { convertIdrToCrypto } from '../services/cryptoRateService.js';
import { simulateScenarioMetrics } from '../services/simulationService.js';
import { validateWebhookAmount } from '../services/verificationService.js';
import { createDynamicQrisCharge, mapXenditStatusToEnum } from '../services/xenditService.js';
import { verifyXenditCallbackToken } from '../utils/tokenUtils.js';

async function runOfflineDemo(): Promise<void> {
  env.PAYMENT_GATEWAY_MODE = 'SIMULATOR';

  console.log('========================================================================');
  console.log(' PayBridge Offline Reproducible Demo (Zero API Keys / Zero DB Required)');
  console.log(' Persona: Raka Pratama (Mahasiswa & Freelancer UI/Web Dev)');
  console.log('========================================================================\n');

  const invoiceAmountIdr = 1_500_000;
  const orderId = 'PB-INV-DEMO-20261127';

  console.log('[1] Konversi Nominal Tagihan ke BTC & ETH (CoinGecko / Offline Fallback)');
  const crypto = await convertIdrToCrypto(invoiceAmountIdr);
  console.log(`    Nominal Tagihan : Rp ${invoiceAmountIdr.toLocaleString('id-ID')}`);
  console.log(`    Kurs BTC        : Rp ${crypto.btcRateIdr.toLocaleString('id-ID')} -> ${crypto.btcAmount} BTC`);
  console.log(`    Kurs ETH        : Rp ${crypto.ethRateIdr.toLocaleString('id-ID')} -> ${crypto.ethAmount} ETH`);
  console.log(`    Sumber Kurs     : ${crypto.source}\n`);

  console.log('[2] Generate QRIS Dinamis via Adapter Xendit (Mode Simulator Offline)');
  const qris = await createDynamicQrisCharge({
    orderId,
    amountIdr: invoiceAmountIdr,
    customerName: 'Komunitas Mahasiswa Informatika',
    customerEmail: 'panitia@kampus.ac.id',
    invoiceTitle: 'Pengembangan Sistem Registrasi Event',
  });
  console.log(`    Gateway Mode    : ${qris.gatewayName}`);
  console.log(`    QR ID           : ${qris.gatewayTransactionId}`);
  console.log(`    EMVCo QR String : ${qris.qrisString.slice(0, 56)}...`);
  console.log(`    Berlaku Hingga  : ${qris.expiresAt.toISOString()}\n`);

  console.log('[3] Uji Kontrol Keamanan Webhook Xendit (x-callback-token & Amount Guard)');
  const expectedToken = 'paybridge-xendit-webhook-token-dev';
  console.log(`    Token Valid     : ${verifyXenditCallbackToken(expectedToken, expectedToken)}`);
  console.log(`    Token Palsu     : ${verifyXenditCallbackToken('forged-token', expectedToken)}`);
  console.log(`    Nominal Sesuai  : ${validateWebhookAmount(invoiceAmountIdr, 1_500_000)}`);
  console.log(`    Nominal Diubah  : ${validateWebhookAmount(invoiceAmountIdr, 15_000)}`);
  console.log(`    Status Mapping  : SUCCEEDED -> ${mapXenditStatusToEnum('SUCCEEDED')}\n`);

  console.log('[4] Benchmark Reproducible: Webhook-Only vs Hybrid (Webhook + Polling + Rekonsiliasi)');
  const scenarios: Array<{ label: string; scenario: SimulationScenario; delayMs: number; dupFactor: number }> = [
    { label: 'DELAYED_WEBHOOK (6.5s)', scenario: SimulationScenario.DELAYED_WEBHOOK, delayMs: 6500, dupFactor: 3 },
    { label: 'FAILED_WEBHOOK (100% Drop)', scenario: SimulationScenario.FAILED_WEBHOOK, delayMs: 0, dupFactor: 3 },
    { label: 'DUPLICATE_WEBHOOK (4x Replay)', scenario: SimulationScenario.DUPLICATE_WEBHOOK, delayMs: 0, dupFactor: 4 },
    { label: 'MIXED_BATCH (Fault Mix)', scenario: SimulationScenario.MIXED_BATCH, delayMs: 4500, dupFactor: 3 },
  ];

  const rows = scenarios.map((item) => {
    const res = simulateScenarioMetrics(item.scenario, 20, item.delayMs, item.dupFactor);
    return {
      Skenario: item.label,
      Sampel: `${20} tx`,
      'Webhook-Only': `${res.webhookOnlyAccuracyPct}%`,
      'PayBridge Hybrid': `${res.hybridAccuracyPct}%`,
      'Polling / Reconcile': `${res.pollingRecoveredCount} / ${res.reconcileRecoveredCount}`,
      'Duplikat Diblokir': `${res.duplicateBlockedCount}x`,
      'Latensi Hybrid': `${res.avgHybridLatencyMs} ms`,
    };
  });
  console.table(rows);

  console.log('Demo selesai. Semua keluaran di atas deterministik dan dapat diproduksi ulang tanpa API key.');
}

runOfflineDemo().catch((error) => {
  console.error('[Offline Demo Error]', error);
  process.exit(1);
});
