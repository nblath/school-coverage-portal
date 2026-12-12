/**
 * School Coverage Portal — Pure-V8 RS256 Google ID Token Verifier (`JwtVerify.gs`)
 *
 * Verifies Google Identity Services RS256 JWTs entirely inside V8 without external URL fetches
 * or extra OAuth scopes, checking full PKCS#1 v1.5 SHA-256 padding against admin-synced JWKS.
 */

const GOOGLE_JWKS_PROP_KEY_ = 'GOOGLE_JWKS_JSON';
const SHA256_DER_PREFIX_ = Object.freeze([
  0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86,
  0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05,
  0x00, 0x04, 0x20
]);

function b64UrlToUint8Bytes_(b64Url) {
  const s = String(b64Url || '').trim();
  if (!s || !/^[A-Za-z0-9\-_]+={0,2}$/.test(s)) {
    throw new Error('Invalid base64url encoding.');
  }
  let signed;
  if (typeof Utilities !== 'undefined' && typeof Utilities.base64DecodeWebSafe === 'function') {
    signed = Utilities.base64DecodeWebSafe(s);
  } else if (typeof Utilities !== 'undefined' && typeof Utilities.base64Decode === 'function') {
    const clean = s.replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 ? clean + '='.repeat(4 - (clean.length % 4)) : clean;
    signed = Utilities.base64Decode(pad);
  } else {
    throw new Error('Base64 decoder unavailable.');
  }
  const out = new Array(signed.length);
  for (let i = 0; i < signed.length; i++) {
    out[i] = signed[i] & 0xff;
  }
  return out;
}

function bytesToBigInt_(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    const h = (bytes[i] & 0xff).toString(16);
    hex += h.length === 1 ? ('0' + h) : h;
  }
  return BigInt('0x' + (hex || '0'));
}

function bigIntToBytesPadded_(val, targetLen) {
  let hex = val.toString(16);
  if (hex.length % 2 === 1) hex = '0' + hex;
  if (hex.length > targetLen * 2) return null;
  while (hex.length < targetLen * 2) hex = '0' + hex;
  const out = new Array(targetLen);
  for (let i = 0; i < targetLen; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function modPow_(base, exp, mod) {
  const zero = BigInt(0);
  const one = BigInt(1);
  if (mod <= one) return zero;
  let result = one;
  let b = base % mod;
  let e = exp;
  while (e > zero) {
    if ((e & one) === one) result = (result * b) % mod;
    e = e >> one;
    b = (b * b) % mod;
  }
  return result;
}

function validatePublicRsaJwk_(rawKey) {
  if (!rawKey || typeof rawKey !== 'object') {
    throw new Error('Each JWKS key entry must be an object.');
  }
  const privateFields = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth'];
  for (let i = 0; i < privateFields.length; i++) {
    if (rawKey[privateFields[i]] !== undefined) {
      throw new Error('JWKS must contain public keys only (private field "' + privateFields[i] + '" is forbidden).');
    }
  }
  if (String(rawKey.kty || '') !== 'RSA') {
    throw new Error('Unsupported JWKS key type "' + (rawKey.kty || '') + '": only RSA keys are accepted.');
  }
  const kid = String(rawKey.kid || '').trim();
  if (!kid) throw new Error('Each JWKS RSA key must include a non-empty "kid".');
  if (rawKey.alg !== undefined && String(rawKey.alg) !== 'RS256') {
    throw new Error('Unsupported JWKS key alg "' + rawKey.alg + '": expected RS256.');
  }
  if (rawKey.use !== undefined && String(rawKey.use) !== 'sig') {
    throw new Error('Unsupported JWKS key use "' + rawKey.use + '": expected sig.');
  }
  const nStr = String(rawKey.n || '').trim();
  const eStr = String(rawKey.e || '').trim();
  if (!nStr || !eStr) throw new Error('JWKS RSA key "' + kid + '" is missing modulus "n" or exponent "e".');

  const nBytes = b64UrlToUint8Bytes_(nStr);
  const eBytes = b64UrlToUint8Bytes_(eStr);
  if (nBytes.length < 128 || nBytes[0] === 0) {
    throw new Error('JWKS RSA key "' + kid + '" has invalid modulus size.');
  }
  const eVal = bytesToBigInt_(eBytes);
  if (eVal < BigInt(3) || (eVal & BigInt(1)) !== BigInt(1)) {
    throw new Error('JWKS RSA key "' + kid + '" has invalid public exponent.');
  }
  return { kid: kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: nStr, e: eStr };
}

function readStoredGoogleJwks_() {
  try {
    const sp = PropertiesService.getScriptProperties();
    const raw = sp ? sp.getProperty(GOOGLE_JWKS_PROP_KEY_) : '';
    if (!raw) return { keys: [], syncedAt: 0, syncedAtFormatted: '', syncedBy: '' };
    const parsed = JSON.parse(raw);
    const keys = (parsed && Array.isArray(parsed.keys)) ? parsed.keys : [];
    return {
      keys: keys,
      syncedAt: Number(parsed && parsed.syncedAt) || 0,
      syncedAtFormatted: String((parsed && parsed.syncedAtFormatted) || ''),
      syncedBy: String((parsed && parsed.syncedBy) || '')
    };
  } catch (_e) {
    return { keys: [], syncedAt: 0, syncedAtFormatted: '', syncedBy: '' };
  }
}

function getGoogleSigningKeysMeta_() {
  const stored = readStoredGoogleJwks_();
  return {
    configured: stored.keys.length > 0,
    count: stored.keys.length,
    kids: stored.keys.map(k => k.kid),
    syncedAt: stored.syncedAt,
    syncedAtFormatted: stored.syncedAtFormatted,
    syncedBy: stored.syncedBy
  };
}

/**
 * Admin Endpoint: Validates and stores Google's public RSA JWKS keys (`GOOGLE_JWKS_JSON`).
 * Note: Google rotates public keys periodically; admins should re-sync when keys rotate.
 */
function syncGoogleSigningKeys(jwks) {
  const admin = requireAdmin_();
  const ctx = loadContext_(admin);
  RBAC.requirePermission(admin, PERMISSIONS.SYSTEM_MAINTENANCE, ctx);

  let parsed = jwks;
  if (typeof jwks === 'string') {
    try {
      parsed = JSON.parse(jwks);
    } catch (_e) {
      throw new Error('Invalid JWKS JSON payload.');
    }
  }
  const rawKeys = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.keys) ? parsed.keys : null);
  if (!rawKeys || rawKeys.length === 0) {
    throw new Error('JWKS must include at least one RSA public key.');
  }
  if (rawKeys.length > 16) {
    throw new Error('JWKS exceeds maximum supported key count (16).');
  }

  const seenKids = {};
  const cleanKeys = [];
  for (let i = 0; i < rawKeys.length; i++) {
    const clean = validatePublicRsaJwk_(rawKeys[i]);
    if (seenKids[clean.kid]) {
      throw new Error('Duplicate JWKS key ID (kid): "' + clean.kid + '".');
    }
    seenKids[clean.kid] = true;
    cleanKeys.push(clean);
  }

  const now = new Date();
  const payload = {
    keys: cleanKeys,
    syncedAt: now.getTime(),
    syncedAtFormatted: Utilities.formatDate(now, ctx.tz || 'America/New_York', 'yyyy-MM-dd HH:mm:ss'),
    syncedBy: admin
  };
  PropertiesService.getScriptProperties().setProperty(GOOGLE_JWKS_PROP_KEY_, JSON.stringify(payload));

  return {
    ok: true,
    count: cleanKeys.length,
    kids: cleanKeys.map(k => k.kid),
    syncedAt: payload.syncedAt,
    syncedAtFormatted: payload.syncedAtFormatted,
    message: 'Synced ' + cleanKeys.length + ' Google RSA public signing key(s). Re-sync if Google rotates keys.'
  };
}

function verifyRs256Signature_(signingInput, sigB64Url, jwk) {
  let nBytes;
  let eBytes;
  let sigBytes;
  try {
    nBytes = b64UrlToUint8Bytes_(jwk.n);
    eBytes = b64UrlToUint8Bytes_(jwk.e);
    sigBytes = b64UrlToUint8Bytes_(sigB64Url);
  } catch (_e) {
    return false;
  }

  const k = nBytes.length;
  if (k < 128 || sigBytes.length !== k) return false;

  const n = bytesToBigInt_(nBytes);
  const e = bytesToBigInt_(eBytes);
  const s = bytesToBigInt_(sigBytes);
  if (s >= n || e < BigInt(3) || (e & BigInt(1)) !== BigInt(1)) return false;

  const m = modPow_(s, e, n);
  const em = bigIntToBytesPadded_(m, k);
  if (!em || em.length !== k) return false;

  if (typeof Utilities === 'undefined' || typeof Utilities.computeDigest !== 'function' || !Utilities.DigestAlgorithm) {
    throw new Error('SHA-256 digest service unavailable.');
  }
  const signedDigest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, signingInput);
  if (!signedDigest || signedDigest.length !== 32) return false;

  const hashBytes = new Array(32);
  for (let i = 0; i < 32; i++) hashBytes[i] = signedDigest[i] & 0xff;

  const tLen = SHA256_DER_PREFIX_.length + 32;
  const psLen = k - tLen - 3;
  if (psLen < 8) return false;

  const expectedEm = new Array(k);
  let pos = 0;
  expectedEm[pos++] = 0x00;
  expectedEm[pos++] = 0x01;
  for (let i = 0; i < psLen; i++) expectedEm[pos++] = 0xff;
  expectedEm[pos++] = 0x00;
  for (let i = 0; i < SHA256_DER_PREFIX_.length; i++) expectedEm[pos++] = SHA256_DER_PREFIX_[i];
  for (let i = 0; i < 32; i++) expectedEm[pos++] = hashBytes[i];

  let diff = 0;
  for (let i = 0; i < k; i++) {
    diff |= (em[i] ^ expectedEm[i]);
  }
  return diff === 0;
}

function decodeJwtPartJson_(b64Url) {
  const bytes = b64UrlToUint8Bytes_(b64Url);
  const signed = bytes.map(b => (b > 127 ? b - 256 : b));
  if (typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function') {
    return JSON.parse(Utilities.newBlob(signed).getDataAsString());
  }
  throw new Error('Base64 decoder unavailable.');
}

function verifyGoogleIdTokenCrypto_(idToken, expectedClientId, expectedNonce) {
  const clientId = String(expectedClientId || '').trim();
  if (!clientId) {
    throw new Error('Google Sign-In Client ID (googleClientId) is not configured in Portal Settings.');
  }
  const raw = String(idToken || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error('Invalid Google ID token format.');
  }

  let header;
  let payload;
  try {
    header = decodeJwtPartJson_(parts[0]);
    payload = decodeJwtPartJson_(parts[1]);
  } catch (_e) {
    throw new Error('Could not decode Google ID token.');
  }
  if (!header || header.alg !== 'RS256' || !payload || typeof payload !== 'object') {
    throw new Error('Unsupported Google ID token algorithm.');
  }
  const kid = String(header.kid || '').trim();
  if (!kid) {
    throw new Error('Google ID token is missing signing key ID (kid).');
  }

  const stored = readStoredGoogleJwks_();
  if (!stored.keys.length) {
    throw new Error('Google Sign-In public signing keys are not configured. Ask an administrator to sync JWKS.');
  }
  const jwk = stored.keys.find(k => k && k.kid === kid && k.kty === 'RSA');
  if (!jwk) {
    throw new Error('Google ID token signing key (kid "' + kid + '") was not found in synced JWKS. Signing keys rotate periodically — ask an administrator to re-sync.');
  }

  if (!verifyRs256Signature_(parts[0] + '.' + parts[1], parts[2], jwk)) {
    throw new Error('Invalid Google ID token signature.');
  }

  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Invalid ID token issuer.');
  }
  if (String(payload.aud || '').trim() !== clientId) {
    throw new Error('ID token Client ID (aud) does not match configured Google Client ID.');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= nowSec) {
    throw new Error('Google ID token has expired. Please sign in again.');
  }
  const iat = Number(payload.iat);
  if (payload.iat === undefined || payload.iat === null || !Number.isFinite(iat) || iat > nowSec + 300) {
    throw new Error('Invalid Google ID token issued-at timestamp (iat).');
  }
  if (payload.email_verified !== true && String(payload.email_verified) !== 'true') {
    throw new Error('Google account email is not verified.');
  }
  const expNonce = String(expectedNonce || '').trim();
  if (!expNonce || !payload.nonce || String(payload.nonce) !== expNonce) {
    throw new Error('Sign-in session nonce is missing or invalid. Please refresh and try again.');
  }

  return { header: header, payload: payload, kid: kid };
}
