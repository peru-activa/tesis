import { createHmac } from 'node:crypto';
import { productionAssignmentSchema, productionActionSchema, productionStatusSchema, productionNotFoundSchema, type ProductionStatus } from './production-contracts.ts';

export function coordinationSignature(body: string, timestamp: string, secret: string): string {
    return createHmac('sha256', secret).update(timestamp + '\n' + body).digest('hex');
}

export async function requestProduction(
    baseUrl: string, secret: string, fetchImpl: typeof fetch,
    path: string, method: 'GET' | 'POST', input?: unknown,
): Promise<ProductionStatus | null> {
    if (method === 'POST') {
        const schema = path === '/production/assignments' ? productionAssignmentSchema : productionActionSchema;
        schema.parse(input ?? {});
    }
    // Sign and transmit the original wire body, retaining legacy normalization
    // and fingerprints at the producer.
    const body = method === 'POST' ? JSON.stringify(input ?? {}) : '';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetchImpl(new URL(path, baseUrl), {
        method,
        headers: {
            'content-type': 'application/json',
            'x-r6-timestamp': timestamp,
            'x-r6-signature': 'sha256=' + coordinationSignature(body, timestamp, secret),
        },
        ...(method === 'POST' ? { body } : {}),
        signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok && response.status !== 404) throw new Error('production_whatsapp_' + response.status);
    let payload: unknown;
    try { payload = await response.json(); }
    catch (cause) { throw new Error('production_whatsapp_invalid_response', { cause }); }
    if (response.status === 404) {
        const missing = productionNotFoundSchema.safeParse(payload);
        if (!missing.success) throw new Error('production_whatsapp_invalid_response', { cause: missing.error });
        return null;
    }
    const parsed = productionStatusSchema.safeParse(payload);
    if (!parsed.success) throw new Error('production_whatsapp_invalid_response', { cause: parsed.error });
    return parsed.data;
}
