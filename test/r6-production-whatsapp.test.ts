import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { MemoryOrderStore } from '../src/data/order-store.js';
import type { PortalOrder } from '../src/domain/orders.js';
import type { QuotationRequest } from '../src/domain/quotation-requests.js';
import type { WorkshopNotification } from '../src/domain/workshop-notifications.js';
import { ProductionWhatsAppClient, type ProductionStatus, type ProductionWhatsApp } from '../src/infrastructure/production-whatsapp.js';

test('R6 confirma el plan, envía una intención por taller y expone aceptación y avance', async () => {
  const sent: Array<{ orderId: string; workshopId: string; quantity: number; fabricBuyer: string | undefined }> = [];
  const statuses = new Map<string, ProductionStatus>();
  const production: ProductionWhatsApp = {
    async assign(order, notification) {
      const workshopId = notification.content.workshopId;
      sent.push({ orderId: order.id, workshopId, quantity: notification.content.quantity, fabricBuyer: order.fabricBuyer });
      const current = statuses.get(workshopId) || {
        orderId: order.id, workshopId, state: 'capacity_pending',
        effects: [{ phase: 'capacity', ordinal: 0, state: 'accepted', provider_receipt_id: 'wamid.test', error: null }],
        lastError: null,
      };
      statuses.set(workshopId, current);
      return current;
    },
    async status(_orderId, workshopId) { return statuses.get(workshopId) || null; },
    async progress(_orderId, workshopId) {
      const current = statuses.get(workshopId)!;
      const next = { ...current, state: 'progress_pending' };
      statuses.set(workshopId, next);
      return next;
    },
  };
  const server = createServer(createApp({ orderStore: new MemoryOrderStore(), productionWhatsApp: production }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { 'content-type': 'application/json', 'x-demo-actor': 'peru_activa' };
  try {
    const run = await fetch(`${base}/v1/demos/week-03/assignment-scenarios/balanced-polo/run`, { method: 'POST' });
    const { order } = await run.json();
    assert.equal(order.status, 'recommended');
    const confirm = () => fetch(`${base}/v1/orders/${order.id}/confirm`, {
      method: 'POST', headers, body: JSON.stringify({ workshopId: 'sim-workshop-b' }),
    });
    const first = await confirm();
    assert.equal(first.status, 200);
    const payload = await first.json();
    assert.equal(payload.order.status, 'assigned');
    assert.equal(payload.coordination[0].state, 'capacity_pending');
    assert.equal(sent[0]!.fabricBuyer, 'workshop');
    assert.equal(sent[0]!.quantity, 100);
    assert.equal((await confirm()).status, 200);
    assert.equal(sent.length, 2);
    assert.equal((await fetch(`${base}/v1/orders/${order.id}/production-coordination`, { headers })).status, 200);
    statuses.get('sim-workshop-b')!.state = 'accepted';
    const progress = await fetch(`${base}/v1/orders/${order.id}/production-coordination/sim-workshop-b/progress`, { method: 'POST', headers });
    assert.equal(progress.status, 200);
    assert.equal((await progress.json()).coordination.state, 'progress_pending');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('R6 entrega el PNG al taller de sublimación y solo tela y tallas a confección', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const client = new ProductionWhatsAppClient(
    'http://127.0.0.1:8022',
    'test-coordination-secret-more-than-32-bytes',
    async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ orderId: 'PED-TEST', workshopId: 'sim', state: 'capacity_pending', effects: [], lastError: null }), { status: 200 });
    },
  );
  const order = { id: 'PED-TEST', fabricBuyer: 'peru_activa' } as PortalOrder;
  const base = {
    orderId: 'PED-TEST', workshopId: 'sim', workshopName: 'Taller simulado', product: 'polo',
    quantity: 10, material: 'dry fit', color: 'azul', sizes: { M: 10 },
    requiredBy: '2026-11-01', deliveryDistrict: 'Lima', notes: 'Prueba', designReference: 'logo simulado',
  };
  const notification = (processes: string[]) => ({ content: { ...base, requiredProcesses: processes } }) as unknown as WorkshopNotification;
  const quotation = {
    request: { garment: { designAttachment: { name: 'logo.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }, designApplications: [{ placement: 'Espalda', method: 'printing', widthCm: 45, heightCm: 43.1 }] } },
  } as QuotationRequest;
  await client.assign(order, notification(['sewing', 'finishing']), quotation);
  await client.assign(order, notification(['sublimation', 'cutting']), quotation);
  assert.deepEqual(sent[0]!.attachments, []);
  assert.equal((sent[1]!.attachments as unknown[]).length, 1);
  assert.equal(sent[0]!.fabricBuyer, 'Perú Activa');
  assert.deepEqual(sent[0]!.sizes, { M: 10 });
  assert.equal(sent[0]!.designInstructions, '');
  assert.match(String(sent[1]!.designInstructions), /Medidas del estampado por confirmar en prenda real/);
  assert.doesNotMatch(String(sent[1]!.designInstructions), /45 × 43.1 cm/);
});


test('R8 conserva el diseño de la prenda correspondiente al coordinar pedidos de varias prendas', async () => {
  const sent: Array<Record<string, unknown>> = [];
  const client = new ProductionWhatsAppClient(
    'http://127.0.0.1:8022',
    'test-coordination-secret-more-than-32-bytes',
    async (_input, init) => {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ orderId: 'PED-SECOND', workshopId: 'sim', state: 'capacity_pending', effects: [], lastError: null }), { status: 200 });
    },
  );
  const order = { id: 'PED-SECOND', fabricBuyer: 'workshop', source: { type: 'quotation', quotationId: 'COT-AAAAAAAA', garmentIndex: 1 } } as PortalOrder;
  const quotation = { request: {
    garment: { designAttachment: { name: 'first.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } },
    additionalGarments: [{ designAttachment: { name: 'second.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgoB' } }],
  } } as QuotationRequest;
  const notification = { content: { workshopId: 'sim', workshopName: 'Simulado', requiredProcesses: ['printing'], sizes: { M: 10 }, quantity: 10, product: 'polo', material: 'algodón', color: 'azul', requiredBy: '2026-11-01', deliveryDistrict: 'Lima' } } as unknown as WorkshopNotification;
  await client.assign(order, notification, quotation);
  assert.deepEqual((sent[0]!.attachments as Array<{filename: string}>).map(item => item.filename), ['second.png']);
});

test('el cliente R6 firma las rutas de coordinación y valida solicitudes y respuestas HTTP', async () => {
  const { productionAssignmentSchema, productionStatusSchema } = await import('../src/infrastructure/production-contracts.js');
  const { coordinationSignature } = await import('../src/infrastructure/production-transport.js');
  const secret = 'fixture-coordination-secret-more-than-thirty-two-bytes';
  let requests = 0;
  let invalidOutput = false;
  const status = {
    orderId: 'PED-TEST', workshopId: 'sim', state: 'capacity_pending', effects: [], lastError: null,
  };
  const server = createServer(async (request, response) => {
    requests++;
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString('utf8');
    const timestamp = String(request.headers['x-r6-timestamp']);
    assert.equal(request.headers['x-r6-signature'], 'sha256=' + coordinationSignature(body, timestamp, secret));
    if (request.url === '/production/assignments' && request.method === 'POST') {
      assert.equal(productionAssignmentSchema.parse(JSON.parse(body)).orderId, 'PED-TEST');
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(invalidOutput ? { ...status, effects: 'invalid' } : productionStatusSchema.parse(status)));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new ProductionWhatsAppClient('http://127.0.0.1:' + (server.address() as AddressInfo).port, secret);
    const order = { id: 'PED-TEST', fabricBuyer: 'workshop' } as PortalOrder;
    const notification = { content: {
      workshopId: 'sim', workshopName: 'Simulado', quantity: 10, product: 'polo',
      material: 'algodón', color: 'azul', sizes: { M: 10 }, requiredProcesses: ['sewing'],
      requiredBy: '2026-12-30', deliveryDistrict: 'Lima',
    } } as unknown as WorkshopNotification;
    assert.equal((await client.assign(order, notification)).state, 'capacity_pending');
    assert.equal((await client.status(order.id, 'sim'))?.state, 'capacity_pending');
    await client.progress(order.id, 'sim');
    await client.expire(order.id, 'sim');
    assert.equal(requests, 4);
    await assert.rejects(client.assign(order, { content: { ...notification.content, quantity: 11 } } as WorkshopNotification), /invalid_sizes/);
    assert.equal(requests, 4);
    invalidOutput = true;
    await assert.rejects(client.status(order.id, 'sim'), /production_whatsapp_invalid_response/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
