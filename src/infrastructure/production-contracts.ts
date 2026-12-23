import { z } from 'zod';

// Canonical signed /production/assignments wire contract. The thesis API
// consumes this source, with the same Zod version, via its vendored copy.
const requiredText = (name: string, max: number) => {
    const error = 'invalid_' + name;
    return z.string({ error }).max(max, error).trim().min(1, error);
};
const optionalText = (max: number) => z.unknown().optional()
    .transform(value => typeof value === 'string' ? value.slice(0, max) : '');
const orderId = requiredText('order_id', 80);
const workshopId = requiredText('workshop_id', 80);

export const assignmentIdsSchema = z.object({ orderId, workshopId });
const recipient = requiredText('recipient', 16).regex(/^[1-9][0-9]{6,14}$/, 'invalid_recipient');
const sizeCount = z.union([z.number().int().nonnegative(), z.string().refine(value => {
    return value.trim().length > 0 && Number.isSafeInteger(Number(value)) && Number(value) >= 0;
})], { error: 'invalid_sizes' });
const attachmentSchema = z.looseObject({
    filename: z.string({ error: 'invalid_design_attachment' }),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'application/pdf'], { error: 'invalid_design_attachment' }),
    dataUrl: z.string({ error: 'invalid_design_attachment' }),
}).superRefine((attachment, ctx) => {
    const prefix = 'data:' + attachment.mediaType + ';base64,';
    const encoded = attachment.dataUrl.slice(prefix.length);
    if (!attachment.dataUrl.startsWith(prefix) || !z.base64().min(1).safeParse(encoded).success) {
        ctx.addIssue({ code: 'custom', message: 'invalid_design_attachment' });
        return;
    }
    const bytes = atob(encoded);
    if (bytes.length < 8 || bytes.length > 2_000_000) {
        ctx.addIssue({ code: 'custom', message: 'invalid_design_bytes' });
    } else if (attachment.mediaType === 'image/png' && !bytes.startsWith('\x89PNG\r\n\x1a\n')) {
        ctx.addIssue({ code: 'custom', message: 'invalid_png_bytes' });
    }
});

export const productionAssignmentSchema = z.object({
    orderId,
    workshopId,
    workshopName: requiredText('workshop_name', 120),
    stage: requiredText('stage', 120),
    quantity: z.union([z.string(), z.number()], { error: 'invalid_quantity' })
        .transform(Number).pipe(z.number({ error: 'invalid_quantity' }).int('invalid_quantity').min(1, 'invalid_quantity').max(5000, 'invalid_quantity')),
    product: requiredText('product', 80),
    material: requiredText('material', 120),
    color: requiredText('color', 80),
    sizes: z.record(z.string(), sizeCount, { error: 'invalid_sizes' }),
    processes: z.array(z.string({ error: 'invalid_processes' }), { error: 'invalid_processes' }),
    fabricBuyer: requiredText('fabric_buyer', 80),
    requiredBy: requiredText('required_by', 40),
    deliveryDistrict: requiredText('delivery_district', 120),
    notes: optionalText(1000),
    designReference: optionalText(200),
    designInstructions: optionalText(1000),
    attachments: z.preprocess(value => Array.isArray(value) ? value : [], z.array(attachmentSchema)),
    recipient: recipient.optional(),
    consultationOnly: z.unknown().optional().transform(value => value === true ? true : undefined),
    availabilityReference: z.preprocess(value => value || undefined, requiredText('availability_reference', 80).optional()),
}).superRefine((spec, ctx) => {
    if (Object.values(spec.sizes).reduce<number>((sum, value) => sum + Number(value), 0) !== spec.quantity) {
        ctx.addIssue({ code: 'custom', path: ['sizes'], message: 'invalid_sizes' });
    }
    if (!spec.consultationOnly && spec.processes.includes('sublimation') && !spec.attachments.some(file => file.mediaType === 'image/png')) {
        ctx.addIssue({ code: 'custom', path: ['attachments'], message: 'missing_png_design' });
    }
});

export const productionActionSchema = z.object({});
export const productionStatusSchema = z.object({
    orderId: z.string().min(1),
    workshopId: z.string().min(1),
    state: z.string().min(1),
    effects: z.array(z.object({
        phase: z.string().min(1),
        ordinal: z.number().int().nonnegative(),
        state: z.string().min(1),
        provider_receipt_id: z.string().nullable(),
        error: z.string().nullable(),
        created_at: z.string().optional(),
        updated_at: z.string().optional(),
    })),
    lastError: z.string().nullable(),
    consultedAt: z.string().optional(),
    responseDeadline: z.string().optional(),
});
export type ProductionStatus = z.infer<typeof productionStatusSchema>;
export const productionNotFoundSchema = z.object({ error: z.literal('not_found') });

export function assignmentPath(order: string, workshop: string, action?: 'expire' | 'progress'): string {
    const ids = assignmentIdsSchema.parse({ orderId: order, workshopId: workshop });
    return '/production/assignments/' + encodeURIComponent(ids.orderId) + '/' + encodeURIComponent(ids.workshopId)
        + (action ? '/' + action : '');
}

export const productionListResponseSchema = z.object({
    coordination: z.array(productionStatusSchema.nullable()),
});
export const productionProgressResponseSchema = z.object({
    coordination: productionStatusSchema,
});
