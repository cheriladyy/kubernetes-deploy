import express from 'express';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const SERVICE_NAME = 'inventory';
const PORT = Number(process.env.PORT ?? 8080);
const DB_PATH = process.env.DB_PATH ?? '/data/inventory.db';

// --- Veri deposu: ürünler, fiyatlar, stok ve rezervasyonlar bu servise ait ---
const db = new DatabaseSync(DB_PATH);
db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    sku              TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    stock            INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS reservations (
    id         TEXT PRIMARY KEY,
    sku        TEXT NOT NULL,
    quantity   INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  -- Demo için örnek ürünler (zaten varsa dokunmaz)
  INSERT OR IGNORE INTO products VALUES
    ('book-1', 'Book', 25000, 10),
    ('mug-1',  'Mug',  12000, 5);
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

app.get('/inventory/:sku', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE sku = ?').get(req.params.sku);
  if (!product) return res.status(404).json({ error: 'product not found' });
  res.json(product);
});

app.post('/inventory/reservations', (req, res) => {
  const { correlationId } = req;
  const { sku, quantity } = req.body ?? {};

  if (typeof sku !== 'string' || !Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'sku (string) and quantity (positive integer) are required' });
  }

  const product = db.prepare('SELECT * FROM products WHERE sku = ?').get(sku);
  if (!product) return res.status(404).json({ error: 'product not found' });

  // Tek sorguda "yeterli stok varsa düş": iki istek aynı stoğu kapamaz
  const result = db.prepare('UPDATE products SET stock = stock - ? WHERE sku = ? AND stock >= ?')
    .run(quantity, sku, quantity);

  if (result.changes === 0) {
    log(correlationId, 'insufficient stock', { sku, requested: quantity, available: product.stock });
    return res.status(409).json({ error: 'insufficient stock' });
  }

  const reservationId = randomUUID();
  db.prepare('INSERT INTO reservations (id, sku, quantity, created_at) VALUES (?, ?, ?, ?)')
    .run(reservationId, sku, quantity, new Date().toISOString());

  log(correlationId, 'stock reserved', { reservationId, sku, quantity });
  res.status(201).json({ reservationId, sku, quantity, unitPriceCents: product.unit_price_cents });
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
