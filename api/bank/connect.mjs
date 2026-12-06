import { requireOwner } from '../_lib/auth.mjs';
import { listAspsps, startAuthorization } from '../_lib/enablebanking.mjs';
import { packState } from '../_lib/state.mjs';

const ACCESS_DAYS = 179;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let owner;
  try {
    owner = await requireOwner(req);
  } catch (error) {
    return res.status(error.status || 401).json({ error: error.message });
  }

  const redirectUrl = process.env.BANK_REDIRECT_URL || 'https://kakeibo.enginsarak.com/api/bank/callback';

  const asked = req.body && typeof req.body === 'object' ? req.body : {};
  const text = (value, fallback) => {
    const candidate = typeof value === 'string' ? value.trim() : '';
    return candidate || fallback;
  };

  const aspspName = text(asked.name, (process.env.BANK_ASPSP_NAME || '').trim());
  const country = text(asked.country, process.env.BANK_ASPSP_COUNTRY || 'DE').toUpperCase();
  let psuType = asked.psuType === 'business' ? 'business' : 'personal';

  if (!aspspName || aspspName.length > 120) return res.status(400).json({ error: 'A bank is required' });
  if (!/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: 'country must be a two letter code' });

  // Each bank sets its own limits, so the request is fitted to what this bank accepts.
  let details = null;
  try {
    const listed = await listAspsps(country);
    details = (listed.aspsps || []).find((aspsp) => aspsp.name === aspspName) || null;
  } catch {
    details = null;
  }

  const bankMaxSeconds = Number(details?.maximum_consent_validity);
  const accessSeconds = Number.isFinite(bankMaxSeconds) && bankMaxSeconds > 0
    ? Math.min(ACCESS_DAYS * 86400, bankMaxSeconds - 3600)
    : ACCESS_DAYS * 86400;
  const validUntil = new Date(Date.now() + accessSeconds * 1000).toISOString().replace(/\.\d+Z$/, 'Z');

  const psuTypes = Array.isArray(details?.psu_types) ? details.psu_types : [];
  if (psuTypes.length && !psuTypes.includes(psuType)) psuType = psuTypes[0];

  // BANK_AUTH_METHOD was set for one bank; it is only sent to a bank that offers a method by that name.
  const configuredMethod = (process.env.BANK_AUTH_METHOD || '').trim();
  const offeredMethods = Array.isArray(details?.auth_methods)
    ? details.auth_methods.map((method) => method?.name).filter(Boolean)
    : null;
  const authMethod = configuredMethod && (offeredMethods ? offeredMethods.includes(configuredMethod) : aspspName === (process.env.BANK_ASPSP_NAME || '').trim())
    ? configuredMethod
    : '';

  try {
    const result = await startAuthorization({
      aspsp: { name: aspspName, country },
      redirectUrl,
      state: packState(owner.sub),
      validUntil,
      psuType,
      ...(authMethod ? { authMethod } : {}),
    });

    return res.status(200).json({ url: result.url, authorizationId: result.authorization_id });
  } catch (error) {
    console.error('bank connect failed', aspspName, error.status, JSON.stringify(error.details || error.message));
    return res.status(error.status && error.status < 500 ? 502 : 500).json({
      error: 'Authorization could not be started',
      upstream: error.details?.message || error.details?.detail || error.message,
    });
  }
}
