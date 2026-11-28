// [DEVELOPED / MODIFIED FROM PRAKTIKUM]: Migrasi gateway ke Xendit QR Codes API + Offline Sandbox Simulator tanpa API key eksternal.
import { GatewayTransactionStatus } from '@prisma/client';
import { env } from '../config/env.js';
import { generateRandomHexToken } from '../utils/tokenUtils.js';

export interface CreateQrisChargeInput {
  orderId: string;
  amountIdr: number;
  customerName: string;
  customerEmail: string;
  invoiceTitle: string;
}

export interface QrisChargeResult {
  orderId: string;
  gatewayTransactionId: string;
  gatewayName: string;
  qrisString: string;
  qrisUrl: string | null;
  expiresAt: Date;
  rawResponse: Record<string, unknown>;
}

export interface GatewayStatusQueryResult {
  orderId: string;
  gatewayTransactionId: string;
  transactionStatus: GatewayTransactionStatus;
  rawStatus: string;
  settlementTime: string | null;
  grossAmount: string;
}

const XENDIT_API_VERSION = '2022-07-31';

function buildBasicAuthHeader(): string {
  const credentials = Buffer.from(`${env.XENDIT_SECRET_KEY}:`).toString('base64');
  return `Basic ${credentials}`;
}

function isLiveXenditConfigured(): boolean {
  return (
    env.PAYMENT_GATEWAY_MODE !== 'SIMULATOR' &&
    !env.XENDIT_SECRET_KEY.includes('SAMPLE_KEY')
  );
}

function buildDynamicEmvQrisString(orderId: string, amountIdr: number): string {
  const amountText = String(amountIdr);
  const amountTag = `54${String(amountText.length).padStart(2, '0')}${amountText}`;
  const orderTag = `62${String(orderId.length + 4).padStart(2, '0')}01${String(orderId.length).padStart(2, '0')}${orderId}`;
  return `00020101021226610014ID.CO.QRIS.WWW0215ID2026XENDIT9990303UMI520454995303360${amountTag}5802ID5909PAYBRIDGE6007JAKARTA${orderTag}6304A1B2`;
}

export async function createDynamicQrisCharge(
  input: CreateQrisChargeInput,
): Promise<QrisChargeResult> {
  if (!isLiveXenditConfigured()) {
    return createSimulatedQrisCharge(input);
  }

  try {
    return await requestXenditQrisCharge(input);
  } catch {
    return createSimulatedQrisCharge(input);
  }
}

async function requestXenditQrisCharge(
  input: CreateQrisChargeInput,
): Promise<QrisChargeResult> {
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  const baseUrl = env.XENDIT_API_URL.replace(/\/$/, '');

  const response = await fetch(`${baseUrl}/qr_codes`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'api-version': XENDIT_API_VERSION,
      Authorization: buildBasicAuthHeader(),
    },
    body: JSON.stringify({
      reference_id: input.orderId,
      type: 'DYNAMIC',
      currency: 'IDR',
      amount: input.amountIdr,
      expires_at: expiresAt.toISOString(),
      metadata: {
        customer_name: input.customerName,
        customer_email: input.customerEmail,
        invoice_title: input.invoiceTitle.slice(0, 80),
      },
    }),
    signal: AbortSignal.timeout(8000),
  });

  const data = (await response.json()) as Record<string, unknown>;
  if (!response.ok || typeof data.qr_string !== 'string') {
    throw new Error(String(data.message ?? `Xendit HTTP ${response.status}`));
  }

  return {
    orderId: input.orderId,
    gatewayTransactionId: String(data.id ?? `qr_${generateRandomHexToken(8)}`),
    gatewayName: env.PAYMENT_GATEWAY_MODE,
    qrisString: data.qr_string,
    qrisUrl: null,
    expiresAt: typeof data.expires_at === 'string' ? new Date(data.expires_at) : expiresAt,
    rawResponse: data,
  };
}

function createSimulatedQrisCharge(input: CreateQrisChargeInput): QrisChargeResult {
  const gatewayTransactionId = `qr_sim_${generateRandomHexToken(8)}`;
  const qrisString = buildDynamicEmvQrisString(input.orderId, input.amountIdr);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

  return {
    orderId: input.orderId,
    gatewayTransactionId,
    gatewayName: 'XENDIT_SIMULATOR',
    qrisString,
    qrisUrl: null,
    expiresAt,
    rawResponse: {
      id: gatewayTransactionId,
      reference_id: input.orderId,
      type: 'DYNAMIC',
      currency: 'IDR',
      amount: input.amountIdr,
      status: 'ACTIVE',
      channel_code: 'ID_DANA',
      qr_string: qrisString,
      expires_at: expiresAt.toISOString(),
      note: 'Generated via PayBridge Xendit Offline Simulator',
    },
  };
}

export async function simulateXenditSandboxPayment(
  gatewayTransactionId: string | null,
  amountIdr: number,
): Promise<{ isLiveXenditSimulated: boolean; rawResponse?: Record<string, unknown> }> {
  const canCallLiveXenditSimulate =
    env.PAYMENT_GATEWAY_MODE === 'XENDIT_DEVELOPMENT' &&
    isLiveXenditConfigured() &&
    Boolean(gatewayTransactionId?.startsWith('qr_')) &&
    !gatewayTransactionId?.startsWith('qr_sim_');

  if (!canCallLiveXenditSimulate || !gatewayTransactionId) {
    return { isLiveXenditSimulated: false };
  }

  try {
    const baseUrl = env.XENDIT_API_URL.replace(/\/$/, '');
    const response = await fetch(
      `${baseUrl}/qr_codes/${encodeURIComponent(gatewayTransactionId)}/payments/simulate`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'api-version': XENDIT_API_VERSION,
          Authorization: buildBasicAuthHeader(),
        },
        body: JSON.stringify({ amount: amountIdr }),
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!response.ok) {
      return { isLiveXenditSimulated: false };
    }
    const data = (await response.json()) as Record<string, unknown>;
    return { isLiveXenditSimulated: true, rawResponse: data };
  } catch {
    return { isLiveXenditSimulated: false };
  }
}

export async function fetchGatewayTransactionStatus(
  orderId: string,
  fallbackTransaction: {
    gatewayTransactionId: string | null;
    amountIdr: number;
    simulatedGatewayStatus: GatewayTransactionStatus;
    gatewaySettledAt: Date | null;
  },
): Promise<GatewayStatusQueryResult> {
  const qrId = fallbackTransaction.gatewayTransactionId;
  const canQueryLiveXendit =
    isLiveXenditConfigured() &&
    Boolean(qrId?.startsWith('qr_')) &&
    !qrId?.startsWith('qr_sim_');

  if (canQueryLiveXendit && qrId) {
    try {
      return await queryLiveXenditQrPayments(orderId, qrId, fallbackTransaction.amountIdr);
    } catch {
      // Fall back to local gateway simulation state if Xendit API is unreachable
    }
  }

  return {
    orderId,
    gatewayTransactionId: qrId ?? `qr_sim_${orderId}`,
    transactionStatus: fallbackTransaction.simulatedGatewayStatus,
    rawStatus: fallbackTransaction.simulatedGatewayStatus.toLowerCase(),
    settlementTime: fallbackTransaction.gatewaySettledAt?.toISOString() ?? null,
    grossAmount: `${fallbackTransaction.amountIdr}.00`,
  };
}

async function queryLiveXenditQrPayments(
  orderId: string,
  qrId: string,
  amountIdr: number,
): Promise<GatewayStatusQueryResult> {
  const baseUrl = env.XENDIT_API_URL.replace(/\/$/, '');
  const response = await fetch(`${baseUrl}/qr_codes/${encodeURIComponent(qrId)}/payments`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'api-version': XENDIT_API_VERSION,
      Authorization: buildBasicAuthHeader(),
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`Xendit status query HTTP ${response.status}`);
  }

  const payload = (await response.json()) as {
    data?: Array<{ id?: string; status?: string; amount?: number; created?: string }>;
  };
  const payments = Array.isArray(payload.data) ? payload.data : [];
  const succeededPayment = payments.find(
    (item) => mapXenditStatusToEnum(String(item.status ?? '')) === GatewayTransactionStatus.SETTLEMENT,
  );
  const latestPayment = succeededPayment ?? payments[0];

  if (!latestPayment) {
    return {
      orderId,
      gatewayTransactionId: qrId,
      transactionStatus: GatewayTransactionStatus.PENDING,
      rawStatus: 'active',
      settlementTime: null,
      grossAmount: `${amountIdr}.00`,
    };
  }

  const rawStatus = String(latestPayment.status ?? 'PENDING');
  return {
    orderId,
    gatewayTransactionId: String(latestPayment.id ?? qrId),
    transactionStatus: mapXenditStatusToEnum(rawStatus),
    rawStatus: rawStatus.toLowerCase(),
    settlementTime: typeof latestPayment.created === 'string' ? latestPayment.created : null,
    grossAmount: String(latestPayment.amount ?? `${amountIdr}.00`),
  };
}

export function mapXenditStatusToEnum(rawStatus: string): GatewayTransactionStatus {
  const normalized = rawStatus.toUpperCase().trim();
  if (
    normalized === 'SUCCEEDED' ||
    normalized === 'COMPLETED' ||
    normalized === 'SETTLEMENT' ||
    normalized === 'PAID'
  ) {
    return GatewayTransactionStatus.SETTLEMENT;
  }
  if (normalized === 'EXPIRED' || normalized === 'EXPIRE' || normalized === 'INACTIVE') {
    return GatewayTransactionStatus.EXPIRE;
  }
  if (normalized === 'CANCELLED' || normalized === 'CANCEL') {
    return GatewayTransactionStatus.CANCEL;
  }
  if (normalized === 'FAILED' || normalized === 'DENY') {
    return GatewayTransactionStatus.DENY;
  }
  return GatewayTransactionStatus.PENDING;
}
