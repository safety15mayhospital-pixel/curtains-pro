import crypto from 'node:crypto';
const [codeArg] = process.argv.slice(2);
const secret = process.env.ACTIVATION_SECRET;
const code = String(codeArg || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
if (!code || !secret) {
  console.error('Usage: ACTIVATION_SECRET="your-secret" node scripts/generate-activation-key.mjs <store-code>');
  process.exit(1);
}
const hex = crypto.createHmac('sha256', secret).update('CURTAINS-CLOUD:' + code).digest('hex').toUpperCase().slice(0, 16);
console.log('ACTV-' + hex.match(/.{1,4}/g).join('-'));
