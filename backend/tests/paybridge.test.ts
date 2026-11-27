import assert from 'node:assert/strict';
import test from 'node:test';
import { GatewayTransactionStatus, SimulationScenario } from '@prisma/client';
import { env } from '../src/config/env.js';
import { createRateLimiter } from '../src/middleware/rateLimitMiddleware.js';
import { convertIdrToCrypto } from '../src/services/cryptoRateService.js';
import { simulateScenarioMetrics } from '../src/services/simulationService.js';
import { validateWebhookAmount } from '../src/services/verificationService.js';
import { createDynamicQrisCharge, mapXenditStatusToEnum } from '../src/services/xenditService.js';
import { AppError } from '../src/utils/appError.js';
import {
  createWebhookVerificationDigest,
  generateSixDigitOtp,
  signAuthToken,
  verifyAuthToken,
  verifyXenditCallbackToken,
} from '../src/utils/tokenUtils.js';

// Ensure tests never require external API keys or live network
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://paybridge:paybridge@localhost:5432/paybridge_db';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'paybridge-automated-test-secret-key';
process.env.PAYMENT_GATEWAY_MODE = 'SIMULATOR';

test('1. Dynamic QRIS charge works offline in SIMULATOR mode with valid EMVCo payload', async () => {
  const previousMode = env.PAYMENT_GATEWAY_MODE;
  env.PAYMENT_GATEWAY_MODE = 'SIMULATOR';
  try {
    const result = await createDynamicQrisCharge({
      orderId: 'PB-TEST-2026-001',
      amountIdr: 450_000,
      customerName: 'Raka Pratama',
      customerEmail: 'raka@kampus.ac.id',
      invoiceTitle: 'UI/UX Landing Page UMKM',
    });

    assert.equal(result.orderId, 'PB-TEST-2026-001');
    assert.equal(result.gatewayName, 'XENDIT_SIMULATOR');
    assert.ok(result.gatewayTransactionId.startsWith('qr_sim_'));
    assert.ok(result.qrisString.startsWith('000201010212'));
    assert.ok(result.qrisString.includes('5406450000'));
    assert.ok(result.expiresAt.getTime() > Date.now());
  } finally {
    env.PAYMENT_GATEWAY_MODE = previousMode;
  }
});

test('2. Xendit QR payment status mapping covers SUCCEEDED, EXPIRED, CANCELLED, FAILED, ACTIVE', () => {
  assert.equal(mapXenditStatusToEnum('SUCCEEDED'), GatewayTransactionStatus.SETTLEMENT);
  assert.equal(mapXenditStatusToEnum('COMPLETED'), GatewayTransactionStatus.SETTLEMENT);
  assert.equal(mapXenditStatusToEnum('EXPIRED'), GatewayTransactionStatus.EXPIRE);
  assert.equal(mapXenditStatusToEnum('INACTIVE'), GatewayTransactionStatus.EXPIRE);
  assert.equal(mapXenditStatusToEnum('CANCELLED'), GatewayTransactionStatus.CANCEL);
  assert.equal(mapXenditStatusToEnum('FAILED'), GatewayTransactionStatus.DENY);
  assert.equal(mapXenditStatusToEnum('ACTIVE'), GatewayTransactionStatus.PENDING);
});

test('3. Xendit x-callback-token verification uses timing-safe comparison and rejects invalid tokens', () => {
  const expectedToken = 'xnd-callback-secret-token-2026';
  assert.equal(verifyXenditCallbackToken(expectedToken, expectedToken), true);
  assert.equal(verifyXenditCallbackToken('wrong-token', expectedToken), false);
  assert.equal(verifyXenditCallbackToken('', expectedToken), false);

  const digest = createWebhookVerificationDigest('PB-001', 'SUCCEEDED', 450_000, expectedToken);
  assert.equal(digest.length, 64);
});

test('4. Webhook amount validation prevents payment tampering mismatch', () => {
  assert.equal(validateWebhookAmount(450_000, 450_000), true);
  assert.equal(validateWebhookAmount(450_000, '450000.00'), true);
  assert.equal(validateWebhookAmount(450_000, 45_000), false);
  assert.equal(validateWebhookAmount(450_000, -1000), false);
  assert.equal(validateWebhookAmount(450_000, 'invalid'), false);
});

test('5. Deterministic benchmark: FAILED_WEBHOOK improves accuracy from 0% to 100%', () => {
  const metrics = simulateScenarioMetrics(SimulationScenario.FAILED_WEBHOOK, 20, 6000, 4);
  assert.equal(metrics.webhookOnlyAccuracyPct, 0);
  assert.equal(metrics.hybridAccuracyPct, 100);
  assert.equal(metrics.pollingRecoveredCount + metrics.reconcileRecoveredCount, 20);
});

test('6. Deterministic benchmark: DELAYED_WEBHOOK recovers SLA accuracy and lowers latency', () => {
  const metrics = simulateScenarioMetrics(SimulationScenario.DELAYED_WEBHOOK, 20, 6500, 4);
  assert.equal(metrics.webhookOnlyAccuracyPct, 35);
  assert.equal(metrics.hybridAccuracyPct, 100);
  assert.ok(metrics.avgHybridLatencyMs < metrics.avgWebhookLatencyMs);
});

test('7. Deterministic benchmark: DUPLICATE_WEBHOOK blocks 100% of replayed webhooks', () => {
  const metrics = simulateScenarioMetrics(SimulationScenario.DUPLICATE_WEBHOOK, 20, 0, 4);
  assert.equal(metrics.webhookSuccessCount, 20);
  assert.equal(metrics.duplicateBlockedCount, 60);
  assert.equal(metrics.hybridAccuracyPct, 100);
});

test('8. IDR to BTC/ETH market conversion works gracefully even without external API keys', async () => {
  const conversion = await convertIdrToCrypto(1_500_000);
  assert.equal(conversion.amountIdr, 1_500_000);
  assert.ok(conversion.btcRateIdr > 0);
  assert.ok(conversion.ethRateIdr > 0);
  assert.ok(conversion.btcAmount > 0 && conversion.btcAmount < 1);
  assert.ok(conversion.ethAmount > 0 && conversion.ethAmount < 5);
});

test('9. JWT authentication round-trip and 6-digit OTP generation enforce integrity', () => {
  const token = signAuthToken({ userId: 'usr-raka-01', email: 'raka@paybridge.id' });
  const decoded = verifyAuthToken(token);
  assert.equal(decoded.userId, 'usr-raka-01');
  assert.equal(decoded.email, 'raka@paybridge.id');

  assert.throws(() => verifyAuthToken(`${token}tampered`), AppError);

  const otp = generateSixDigitOtp();
  assert.match(otp, /^\d{6}$/);
});

test('10. Rate limiter middleware blocks brute-force requests past threshold with HTTP 429', () => {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 2,
    message: 'Rate limit test triggered',
  });

  const fakeReq = { ip: '127.0.0.1', path: '/login', socket: {} } as never;
  const fakeRes = {} as never;
  const errors: unknown[] = [];
  const next = (err?: unknown) => {
    if (err) errors.push(err);
  };

  limiter(fakeReq, fakeRes, next);
  limiter(fakeReq, fakeRes, next);
  limiter(fakeReq, fakeRes, next);

  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof AppError);
  assert.equal((errors[0] as AppError).statusCode, 429);
});
