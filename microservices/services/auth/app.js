// Gateway'in parçası: Traefik ForwardAuth her isteği önce buraya sorar.
// 2xx dönersek istek servise geçer, değilse bizim cevabımız istemciye döner.
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const SERVICE_NAME = 'gateway-auth';
const PORT = Number(process.env.PORT ?? 8080);

// Geçerli anahtarlar Kubernetes Secret'tan env olarak gelir: "key1,key2"
const API_KEYS = (process.env.API_KEYS ?? '')
  .split(',')
  .map((key) => key.trim())
  .filter(Boolean)
  .map((key) => Buffer.from(key));

function log(correlationId, message, extra = {}) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    service: SERVICE_NAME,
    correlationId,
    message,
    ...extra,
  }));
}

// timingSafeEqual: karşılaştırma süresi anahtar hakkında ipucu vermesin
function isValidKey(key) {
  if (!key) return false;
  const given = Buffer.from(key);
  return API_KEYS.some((expected) => expected.length === given.length && timingSafeEqual(expected, given));
}

const app = express();

app.get('/healthz', (req, res) => res.json({ status: 'ok' }));

app.get('/verify', (req, res) => {
  // İstemci correlation id gönderdiyse onu kullan, yoksa burada üret
  const correlationId = req.get('X-Correlation-Id') ?? randomUUID();

  // Traefik orijinal isteğin bilgisini X-Forwarded-* header'larıyla gönderir
  const request = { method: req.get('X-Forwarded-Method'), uri: req.get('X-Forwarded-Uri') };

  res.set('X-Correlation-Id', correlationId);

  if (!isValidKey(req.get('X-Api-Key'))) {
    log(correlationId, 'request rejected: invalid or missing API key', request);
    return res.status(401).json({ error: 'invalid or missing API key' });
  }

  log(correlationId, 'request authorized', request);
  res.sendStatus(200);
});

if (API_KEYS.length === 0) {
  log(null, 'WARNING: API_KEYS is empty, every request will be rejected');
}

const server = app.listen(PORT, () => log(null, `listening on port ${PORT}`));

process.on('SIGTERM', () => {
  log(null, 'SIGTERM received, shutting down');
  server.close();
});
