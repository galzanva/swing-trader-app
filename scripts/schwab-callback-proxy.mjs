import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, '.schwab-local');
const keyPath = path.join(dir, 'key.pem');
const certPath = path.join(dir, 'cert.pem');
fs.mkdirSync(dir, { recursive: true });
if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', '365',
    '-nodes',
    '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { stdio: 'inherit' });
}

const server = https.createServer(
  { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
  (req, res) => {
    const headers = { ...req.headers, host: 'localhost:3000' };
    const upstream = http.request({
      hostname: '127.0.0.1',
      port: 3000,
      path: req.url,
      method: req.method,
      headers,
    }, (up) => {
      res.writeHead(up.statusCode || 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end('Local app is not running on port 3000.');
    });
    req.pipe(upstream);
  },
);

server.listen(8182, '127.0.0.1', () => {
  console.log('Schwab local callback https://127.0.0.1:8182 -> http://127.0.0.1:3000');
});
