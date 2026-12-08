import express from 'express';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const SERVICE_NAME = 'notifications';
const PORT = Number(process.env.PORT ?? 8080);
const DB_PATH = process.env.DB_PATH ?? '/data/notifications.db';

// --- Veri deposu: gönderilen bildirimlerin kaydı sadece bu servise ait ---
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS notifications (
    id         TEXT PRIMARY KEY,
    order_id   TEXT NOT NULL,
    message    TEXT NOT NULL,
    created_at TEXT NOT NULL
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

// Gerçek e-posta/SMS göndermiyoruz: kaydedip logluyoruz (simülasyon)
app.post('/notifications', (req, res) => {
  const { correlationId } = req;
  const { orderId, message } = req.body ?? {};

  if (typeof orderId !== 'string' || typeof message !== 'string') {
    return res.status(400).json({ error: 'orderId (string) and message (string) are required' });
  }

  const notificationId = randomUUID();
  db.prepare('INSERT INTO notifications (id, order_id, message, created_at) VALUES (?, ?, ?, ?)')
    .run(notificationId, orderId, message, new Date().toISOString());

  log(correlationId, 'notification sent (simulated)', { notificationId, orderId });
  res.status(202).json({ notificationId, status: 'sent' });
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
