import express from 'express';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const SERVICE_NAME = 'payments';
const PORT = Number(process.env.PORT ?? 8080);
const DB_PATH = process.env.DB_PATH ?? '/data/payments.db';

// Demo kuralı: bu tutarın üstündeki ödemeler reddedilir (başarısız akışı göstermek için)
const MAX_AMOUNT_CENTS = 100000;

// --- Veri deposu: ödeme kayıtları sadece bu servise ait ---
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS payments (
    id           TEXT PRIMARY KEY,
    order_id     TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status       TEXT NOT NULL,
    created_at   TEXT NOT NULL
  ) STRICT
`);

function log(correlationId, message, extra = {}) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    service: SERVICE_NAME,
    correlationId,
    message,
    ...extra,
  }));
}

const app = express();

app.get('/healthz', (req, res) => res.json({ status: 'ok' }));

app.use((req, res, next) => {
  req.correlationId = req.get('X-Correlation-Id') ?? randomUUID();
  res.set('X-Correlation-Id', req.correlationId);
  log(req.correlationId, 'request received', { method: req.method, path: req.path });
  next();
});

app.use(express.json());

app.post('/payments', (req, res) => {
  const { correlationId } = req;
  const { orderId, amountCents } = req.body ?? {};

  if (typeof orderId !== 'string' || !Number.isInteger(amountCents) || amountCents < 1) {
    return res.status(400).json({ error: 'orderId (string) and amountCents (positive integer) are required' });
  }

  const paymentId = randomUUID();
  const status = amountCents > MAX_AMOUNT_CENTS ? 'declined' : 'succeeded';

  db.prepare('INSERT INTO payments (id, order_id, amount_cents, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(paymentId, orderId, amountCents, status, new Date().toISOString());

  log(correlationId, `payment ${status}`, { paymentId, orderId, amountCents });

  if (status === 'declined') {
    return res.status(402).json({ paymentId, status });
  }
  res.status(201).json({ paymentId, status });
});

app.get('/payments/:id', (req, res) => {
  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'payment not found' });
  res.json(payment);
});

app.use((err, req, res, next) => {
  const status = err.status ?? 500;
  log(req.correlationId, 'request failed', { status, error: err.message });
  res.status(status).json({ error: status < 500 ? 'invalid request' : 'internal error' });
});

const server = app.listen(PORT, () => log(null, `listening on port ${PORT}`));

process.on('SIGTERM', () => {
  log(null, 'SIGTERM received, shutting down');
  server.close(() => db.close());
});
