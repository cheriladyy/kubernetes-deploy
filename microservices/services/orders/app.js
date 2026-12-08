import express from 'express';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const SERVICE_NAME = 'orders';
const PORT = Number(process.env.PORT ?? 8080);
const DB_PATH = process.env.DB_PATH ?? '/data/orders.db';
const INVENTORY_URL = process.env.INVENTORY_URL ?? 'http://inventory';
const PAYMENTS_URL = process.env.PAYMENTS_URL ?? 'http://payments';
const NOTIFICATIONS_URL = process.env.NOTIFICATIONS_URL ?? 'http://notifications';

// --- Veri deposu: sadece bu servise ait SQLite dosyası ---
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    id           TEXT PRIMARY KEY,
    sku          TEXT NOT NULL,
    quantity     INTEGER NOT NULL,
    amount_cents INTEGER,
    status       TEXT NOT NULL,
    created_at   TEXT NOT NULL
  ) STRICT
`);

// Her log satırı tek satırlık JSON: servis adı + correlation id
function log(correlationId, message, extra = {}) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    service: SERVICE_NAME,
    correlationId,
    message,
    ...extra,
  }));
}

// Başka bir servise POST atar; correlation id'yi header ile iletir.
// Hata/zaman aşımında exception fırlatmak yerine { ok: false } döner.
async function post(url, body, correlationId) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Correlation-Id': correlationId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000), // bir servis takılırsa bekleyip kalmayalım
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    log(correlationId, 'downstream call failed', { url, error: error.message });
    return { ok: false, status: 503, data: null };
  }
}

const app = express();

// Health check: K8s probe'ları için. Log middleware'inden önce, loglar kirlenmesin.
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));

// Correlation id: gateway'den geleni kullan, yoksa üret. Cevaba da ekle.
app.use((req, res, next) => {
  req.correlationId = req.get('X-Correlation-Id') ?? randomUUID();
  res.set('X-Correlation-Id', req.correlationId);
  log(req.correlationId, 'request received', { method: req.method, path: req.path });
  next();
});

app.use(express.json());

// Satın alma akışı: Inventory -> Payments -> Notifications (hepsi senkron HTTP)
app.post('/orders', async (req, res) => {
  const { correlationId } = req;
  const { sku, quantity } = req.body ?? {};

  if (typeof sku !== 'string' || !Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'sku (string) and quantity (positive integer) are required' });
  }

  const orderId = randomUUID();
  db.prepare(`INSERT INTO orders (id, sku, quantity, status, created_at) VALUES (?, ?, ?, 'pending', ?)`)
    .run(orderId, sku, quantity, new Date().toISOString());

  const setStatus = (status, amountCents = null) =>
    db.prepare('UPDATE orders SET status = ?, amount_cents = ? WHERE id = ?').run(status, amountCents, orderId);

  // 1) Stok ayır
  const reservation = await post(`${INVENTORY_URL}/inventory/reservations`, { sku, quantity }, correlationId);
  if (!reservation.ok) {
    setStatus('rejected');
    log(correlationId, 'order rejected: inventory', { orderId, upstreamStatus: reservation.status });
    // 404 (ürün yok) ve 409 (stok yok) istemcinin hatası, olduğu gibi ilet; gerisi 503
    const status = [404, 409].includes(reservation.status) ? reservation.status : 503;
    return res.status(status).json({ orderId, status: 'rejected', reason: 'inventory' });
  }

  // Fiyat Inventory'ye ait; Orders sadece toplamı hesaplar
  const amountCents = reservation.data.unitPriceCents * quantity;

  // 2) Ödeme al
  const payment = await post(`${PAYMENTS_URL}/payments`, { orderId, amountCents }, correlationId);
  if (!payment.ok) {
    setStatus('payment_failed', amountCents);
    log(correlationId, 'order failed: payment', { orderId, upstreamStatus: payment.status });
    return res.status(payment.status === 402 ? 402 : 503).json({ orderId, status: 'payment_failed' });
  }

  setStatus('confirmed', amountCents);

  // 3) Bildirim: başarısız olsa bile sipariş geçerli kalır (hata izolasyonu)
  const notification = await post(`${NOTIFICATIONS_URL}/notifications`,
    { orderId, message: `Order ${orderId} confirmed` }, correlationId);
  if (!notification.ok) {
    log(correlationId, 'notification failed, order is still confirmed', { orderId });
  }

  log(correlationId, 'order confirmed', { orderId, amountCents });
  res.status(201).json({ orderId, status: 'confirmed', amountCents });
});

app.get('/orders/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'order not found' });
  res.json(order);
});

// Beklenmeyen hatalar (Express 5 async hataları da buraya yönlendirir)
app.use((err, req, res, next) => {
  const status = err.status ?? 500;
  log(req.correlationId, 'request failed', { status, error: err.message });
  res.status(status).json({ error: status < 500 ? 'invalid request' : 'internal error' });
});

const server = app.listen(PORT, () => log(null, `listening on port ${PORT}`));

// K8s pod'u durdururken SIGTERM gönderir: açık istekleri bitir, sonra kapan
process.on('SIGTERM', () => {
  log(null, 'SIGTERM received, shutting down');
  server.close(() => db.close());
});
