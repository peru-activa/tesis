import { requireOperationalRecord } from '../domain/preview-scope.js';
import { assignmentPath, type ProductionStatus } from './production-contracts.js';
import { requestProduction } from './production-transport.js';
import type { WorkshopNotification } from '../domain/workshop-notifications.js';
import type { PortalOrder } from '../domain/orders.js';
import type { QuotationRequest } from '../domain/quotation-requests.js';

export type { ProductionStatus } from './production-contracts.js';

export interface ProductionWhatsApp {
  assign(order: PortalOrder, notification: WorkshopNotification, quotation?: QuotationRequest, recipient?: string, availabilityReference?: string): Promise<ProductionStatus>;
  consult?(order: PortalOrder, notification: WorkshopNotification, recipient: string): Promise<ProductionStatus>;
  expire?(orderId: string, workshopId: string): Promise<ProductionStatus>;
  status(orderId: string, workshopId: string): Promise<ProductionStatus | null>;
  progress(orderId: string, workshopId: string): Promise<ProductionStatus>;
}

const processLabels: Record<string, string> = {
  fabric_sourcing: 'compra de tela', design: 'diseño', transfer_printing: 'impresión para sublimación',
  patternmaking: 'patronaje', cutting: 'corte', sewing: 'confección', sublimation: 'sublimación',
  printing: 'estampado', vinyl: 'vinil', embroidery: 'bordado', notions: 'avíos',
  ironing: 'planchado', finishing: 'acabado', quality_control: 'control de calidad', delivery: 'entrega',
};

export class ProductionWhatsAppClient implements ProductionWhatsApp {
  constructor(private readonly baseUrl: string, private readonly secret: string, private readonly fetchImpl = fetch) {
    if (Buffer.byteLength(secret) < 32) throw new Error('PRODUCTION_COORDINATION_SECRET is too short');
  }

  private async request(path: string, method: 'GET' | 'POST', input?: unknown): Promise<ProductionStatus | null> {
    return requestProduction(this.baseUrl, this.secret, this.fetchImpl, path, method, input);
  }

  async assign(order: PortalOrder, notification: WorkshopNotification, quotation?: QuotationRequest, recipient?: string, availabilityReference?: string): Promise<ProductionStatus> {
    requireOperationalRecord(order);
    const content = notification.content;
    const garmentIndex = order.source?.garmentIndex ?? 0;
    const garment = quotation ? [quotation.request.garment, ...(quotation.request.additionalGarments ?? [])][garmentIndex] : undefined;
    const needsArtwork = content.requiredProcesses.some((process) =>
      ['design', 'transfer_printing', 'sublimation', 'printing', 'embroidery', 'vinyl'].includes(process));
    const files = needsArtwork
      ? [garment?.designAttachment, ...(garment?.designApplications ?? []).map((item) => item.attachment)]
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .map((item) => ({ filename: item.name, mediaType: item.mediaType, dataUrl: item.dataUrl }))
      : [];
    const fabricBuyer = order.fabricBuyer || quotation?.quotation?.fabricBuyer;
    if (!fabricBuyer) throw new Error('missing_fabric_buyer');
    const result = await this.request('/production/assignments', 'POST', {
      orderId: order.id,
      ...(recipient ? { recipient } : {}),
      ...(availabilityReference ? { availabilityReference } : {}),
      workshopId: content.workshopId,
      workshopName: content.workshopName,
      stage: processLabels[
        content.requiredProcesses.find((process) => ['sewing', 'sublimation', 'printing', 'embroidery', 'cutting'].includes(process))
          || content.requiredProcesses[0] || 'finishing'
      ] || 'producción',
      quantity: content.quantity,
      product: content.product,
      material: content.material,
      color: content.color,
      sizes: content.sizes,
      processes: content.requiredProcesses,
      fabricBuyer: fabricBuyer === 'peru_activa' ? 'Perú Activa' : 'taller',
      requiredBy: content.requiredBy,
      deliveryDistrict: content.deliveryDistrict,
      notes: content.notes,
      designReference: needsArtwork ? content.designReference : 'No aplica para esta etapa',
      designInstructions: needsArtwork ? garment?.designApplications?.map((application) => [
        application.method,
        application.placement,
        application.widthCm && application.heightCm
          ? application.attachment?.mediaType === 'application/pdf'
            ? `Archivo PDF: ${application.widthCm} × ${application.heightCm} cm`
            : 'Medidas del estampado por confirmar en prenda real'
          : '',
      ].filter(Boolean).join(', ')).join('; ') || garment?.customizationDetails || '' : '',
      attachments: files,
    });
    if (!result) throw new Error('production_assignment_missing');
    return result;
  }

  async consult(order: PortalOrder, notification: WorkshopNotification, recipient: string): Promise<ProductionStatus> {
    requireOperationalRecord(order);
    const content = notification.content;
    const result = await this.request('/production/assignments', 'POST', {
      orderId: workshopAvailabilityReference(order, content.workshopId), workshopId: content.workshopId,
      workshopName: content.workshopName, recipient, consultationOnly: true,
      stage: 'Consulta de disponibilidad, sin asignación', quantity: content.quantity,
      product: content.product, material: content.material, color: content.color, sizes: content.sizes,
      processes: content.requiredProcesses, fabricBuyer: order.fabricBuyer === 'peru_activa' ? 'Perú Activa' : 'taller',
      requiredBy: content.requiredBy, deliveryDistrict: content.deliveryDistrict,
      notes: 'Consulta de disponibilidad. Perú Activa confirmará por separado la asignación.',
      designReference: 'La ficha definitiva se envía al confirmar la asignación.', attachments: [],
    });
    if (!result) throw new Error('availability_missing');
    return result;
  }

  async expire(orderId: string, workshopId: string): Promise<ProductionStatus> {
    const result = await this.request(assignmentPath(orderId, workshopId, 'expire'), 'POST');
    if (!result) throw new Error('availability_missing');
    return result;
  }

  status(orderId: string, workshopId: string): Promise<ProductionStatus | null> {
    return this.request(assignmentPath(orderId, workshopId), 'GET');
  }

  async progress(orderId: string, workshopId: string): Promise<ProductionStatus> {
    const result = await this.request(assignmentPath(orderId, workshopId, 'progress'), 'POST');
    if (!result) throw new Error('production_assignment_missing');
    return result;
  }
}

export function productionWhatsAppFromEnvironment(): ProductionWhatsApp | undefined {
  const baseUrl = process.env.PRODUCTION_COORDINATION_URL;
  const secret = process.env.PRODUCTION_COORDINATION_SECRET;
  if (!baseUrl && !secret) return undefined;
  if (!baseUrl || !secret) throw new Error('Production WhatsApp coordination configuration incomplete');
  return new ProductionWhatsAppClient(baseUrl, secret);
}

export function availabilityReference(orderId: string): string { return `DISP-${orderId}`; }

export function workshopAvailabilityReference(order: PortalOrder, workshopId: string): string {
  return order.automation?.availabilityReferences?.[workshopId] ?? availabilityReference(order.id);
}
