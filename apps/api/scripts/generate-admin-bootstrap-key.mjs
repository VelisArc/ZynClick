import crypto from 'crypto';

const key = `vak_${crypto.randomBytes(32).toString('base64url')}`;
console.log('Copy this value to backend env as ADMIN_BOOTSTRAP_KEY:');
console.log(key);
