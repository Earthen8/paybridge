// [DEVELOPED / MODIFIED FROM PRAKTIKUM]: Endpoint webhook Xendit, active polling, rekonsiliasi manual, dan simulasi reliability lab.
import { SimulationScenario } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../config/database.js';
import { isSimulationModeActive } from '../config/env.js';
import { AuthenticatedRequest, requireAuth } from '../middleware/authMiddleware.js';
import { AppError } from '../utils/appError.js';
import {
  runResearchBenchmarkSimulation,
  simulateTransactionPaymentScenario,
} from '../services/simulationService.js';
import {
  getSystemReliabilityReport,
  NormalizedXenditWebhookInput,
  pollTransactionStatus,
  processXenditWebhook,
  runTransactionReconciliation,
} from '../services/verificationService.js';

export const verificationRouter = Router();

const xenditNestedDataSchema = z.object({
  id: z.string().optional(),
  qr_id: z.string().optional(),
  reference_id: z.string().min(1, 'reference_id is required'),
  amount: z.coerce.number().positive(),
  status: z.string().min(1, 'status is required'),
});

const xenditWebhookSchema = z.union([
  z.object({
    event: z.string().optional(),
    data: xenditNestedDataSchema,
  }),
  xenditNestedDataSchema,
]);

const singleSimulationSchema = z.object({
  orderId: z.string().min(1, 'orderId is required'),
  scenario: z.enum(['NORMAL', 'DELAYED_WEBHOOK', 'FAILED_WEBHOOK', 'DUPLICATE_WEBHOOK']),
  delayMs: z.coerce.number().int().min(500).max(60000).optional(),
  duplicateCount: z.coerce.number().int().min(2).max(10).optional(),
  autoRecoverWithPolling: z.boolean().optional(),
});

const batchBenchmarkSchema = z.object({
  scenario: z.nativeEnum(SimulationScenario),
  sampleSize: z.coerce.number().int().min(3).max(50).default(10),
  webhookDelayMs: z.coerce.number().int().min(500).max(60000).optional(),
  duplicateFactor: z.coerce.number().int().min(2).max(10).optional(),
});

function normalizeXenditWebhookPayload(
  parsed: z.infer<typeof xenditWebhookSchema>,
  rawBody: Record<string, unknown>,
): NormalizedXenditWebhookInput {
  const data = 'data' in parsed ? parsed.data : parsed;
  return {
    orderId: data.reference_id,
    gatewayTransactionId: data.id,
    qrId: data.qr_id,
    transactionStatus: data.status,
    amount: data.amount,
    rawPayload: rawBody,
  };
}

verificationRouter.post('/webhooks/xendit', async (request, response, next) => {
  try {
    const validatedPayload = xenditWebhookSchema.parse(request.body);
    const callbackToken = String(request.headers['x-callback-token'] ?? '');
    const normalized = normalizeXenditWebhookPayload(
      validatedPayload,
      request.body as Record<string, unknown>,
    );
    const result = await processXenditWebhook(normalized, callbackToken);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

verificationRouter.post('/poll/:orderId', async (request, response, next) => {
  try {
    const result = await pollTransactionStatus(String(request.params.orderId));
    response.json(result);
  } catch (error) {
    next(error);
  }
});

verificationRouter.post('/reconcile', requireAuth, async (_request, response, next) => {
  try {
    const result = await runTransactionReconciliation();
    response.json(result);
  } catch (error) {
    next(error);
  }
});

verificationRouter.post('/simulate-payment', async (request, response, next) => {
  try {
    if (!isSimulationModeActive()) {
      throw new AppError(
        'Mode simulasi dinonaktifkan pada lingkungan produksi.',
        403,
        'SIMULATION_DISABLED',
        'Aktifkan ENABLE_SIMULATION_MODE=true pada environment non-produksi untuk menjalankan simulasi.',
      );
    }
    const validatedInput = singleSimulationSchema.parse(request.body);
    const result = await simulateTransactionPaymentScenario(validatedInput);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

verificationRouter.post(
  '/simulate-benchmark',
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      if (!isSimulationModeActive()) {
        throw new AppError(
          'Mode simulasi dinonaktifkan pada lingkungan produksi.',
          403,
          'SIMULATION_DISABLED',
          'Aktifkan ENABLE_SIMULATION_MODE=true pada environment non-produksi untuk menjalankan simulasi.',
        );
      }
      const validatedInput = batchBenchmarkSchema.parse(request.body);
      const result = await runResearchBenchmarkSimulation({
        ...validatedInput,
        userId: request.user!.userId,
      });
      response.status(201).json({ simulationRun: result });
    } catch (error) {
      next(error);
    }
  },
);

verificationRouter.get('/reliability-report', requireAuth, async (_request, response, next) => {
  try {
    const report = await getSystemReliabilityReport();
    response.json({ ...report, isSimulationEnabled: isSimulationModeActive() });
  } catch (error) {
    next(error);
  }
});

verificationRouter.get('/audit-logs', requireAuth, async (request, response, next) => {
  try {
    const mechanismFilter =
      typeof request.query.mechanism === 'string' && request.query.mechanism !== 'ALL'
        ? request.query.mechanism
        : undefined;

    const [auditLogs, webhookEvents] = await Promise.all([
      prisma.auditLog.findMany({
        where: mechanismFilter ? { mechanism: mechanismFilter as never } : {},
        include: {
          invoice: { select: { invoiceNumber: true, clientName: true, amountIdr: true } },
          transaction: { select: { orderId: true, status: true, verifiedBy: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.webhookEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    response.json({ auditLogs, webhookEvents });
  } catch (error) {
    next(error);
  }
});
