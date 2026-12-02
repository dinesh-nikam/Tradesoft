#!/usr/bin/env node
/**
 * Generates fresh cryptographic secrets formatted for TradeSoft .env / container secret stores.
 * Outputs to stdout only without modifying files on disk.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import console from 'node:console';

const { privateKey } = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const escapedPem = privateKey.trim().replace(/\n/g, '\\n');
const mfaKey = randomBytes(32).toString('base64');
const cursorSecret = randomBytes(32).toString('hex');
const opsToken = randomBytes(24).toString('hex');
const smtpPass = randomBytes(24).toString('base64url');

console.log(
  '# Paste into cloud environment / secrets manager (one-line escaped PEM works with @tradesoft/config):',
);
console.log(`JWT_SIGNING_KEY_CURRENT="${escapedPem}"`);
console.log(`MFA_ENCRYPTION_KEY="${mfaKey}"`);
console.log(`CURSOR_SECRET="${cursorSecret}"`);
console.log(`OPS_METRICS_TOKEN="${opsToken}"`);
console.log(`SMTP_PASSWORD="${smtpPass}"`);
