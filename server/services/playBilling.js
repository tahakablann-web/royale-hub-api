const crypto = require('crypto');

const DEFAULT_PACKAGE_NAME =
  process.env.GOOGLE_PLAY_PACKAGE_NAME || 'com.royalehub.decksstats';

const ALLOWED_PRODUCT_IDS = new Set([
  'royalehub_pro_monthly',
  'royalehub_pro_yearly',
  ...String(process.env.GOOGLE_PLAY_PRO_PRODUCT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
]);

function isAllowedProProductId(productId) {
  const clean = String(productId || '').trim();
  return Boolean(
    clean && (ALLOWED_PRODUCT_IDS.has(clean) || clean.startsWith('royalehub_pro'))
  );
}

function normalizeProPlanMeta({ productId = '', basePlanId = '', planType = '' } = {}) {
  const rawPlan = String(planType || '').trim().toLowerCase();
  const rawBase = String(basePlanId || '').trim().toLowerCase();
  const rawProd = String(productId || '').trim().toLowerCase();
  const resolvedPlan =
    rawPlan === 'yearly' ||
    rawPlan === 'annual' ||
    rawBase.includes('year') ||
    rawBase.includes('annual') ||
    rawBase.includes('p1y') ||
    rawProd.includes('yearly')
      ? 'yearly'
      : 'monthly';
  const resolvedBase =
    String(basePlanId || '').trim() ||
    (resolvedPlan === 'yearly' ? 'yearly' : 'monthly');
  return {
    planType: resolvedPlan,
    basePlanId: resolvedBase,
  };
}

function parseServiceAccountCredentials() {
  const raw = String(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const jsonStr = raw.startsWith('{')
      ? raw
      : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    if (parsed && parsed.client_email && parsed.private_key) {
      return parsed;
    }
    return null;
  } catch (e) {
    return null;
  }
}

function isPlayBillingConfigured() {
  return Boolean(parseServiceAccountCredentials());
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function fetchGoogleAccessToken(creds) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = base64UrlEncode(signer.sign(creds.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!res.ok) {
    throw new Error(`GOOGLE_OAUTH_HTTP_${res.status}`);
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw new Error('GOOGLE_OAUTH_NO_TOKEN');
  }
  return data.access_token;
}

const V2_GRANT_STATES = new Set([
  'SUBSCRIPTION_STATE_ACTIVE',
  'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  'SUBSCRIPTION_STATE_CANCELED',
]);

const V2_REJECT_ERROR_BY_STATE = {
  SUBSCRIPTION_STATE_PENDING: 'SUBSCRIPTION_PENDING',
  SUBSCRIPTION_STATE_ON_HOLD: 'SUBSCRIPTION_ON_HOLD',
  SUBSCRIPTION_STATE_PAUSED: 'SUBSCRIPTION_PAUSED',
  SUBSCRIPTION_STATE_EXPIRED: 'SUBSCRIPTION_EXPIRED',
};

async function verifyPlaySubscriptionPurchase({
  packageName = DEFAULT_PACKAGE_NAME,
  productId,
  basePlanId = '',
  planType = '',
  purchaseToken,
  credsOverride = null,
  fetchImpl = fetch,
} = {}) {
  const creds = credsOverride || parseServiceAccountCredentials();
  if (!creds) {
    return {
      ok: false,
      status: 501,
      error: 'PLAY_BILLING_NOT_CONFIGURED',
    };
  }
  const cleanPkg = String(packageName || DEFAULT_PACKAGE_NAME).trim();
  const cleanProduct = String(productId || '').trim();
  const cleanToken = String(purchaseToken || '').trim();
  if (!cleanProduct || !cleanToken) {
    return {
      ok: false,
      status: 400,
      error: 'PURCHASE_TOKEN_REQUIRED',
    };
  }
  if (!isAllowedProProductId(cleanProduct)) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_PRODUCT_ID',
    };
  }

  try {
    const accessToken = credsOverride?.accessToken || (await fetchGoogleAccessToken(creds));
    const baseAppUrl =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
      `${encodeURIComponent(cleanPkg)}`;
    const v2Endpoint = `${baseAppUrl}/purchases/subscriptionsv2/tokens/${encodeURIComponent(cleanToken)}`;

    let expiryMs = 0;
    let orderId = '';
    let autoRenewing = false;
    let paymentState = null;
    let needsAck = false;
    let verifiedProductId = cleanProduct;
    let verifiedBasePlanId = String(basePlanId || '').trim();

    // Primary: Google Play Developer API subscriptionsv2
    const v2Res = await fetchImpl(v2Endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (v2Res.ok) {
      const subV2 = await v2Res.json();
      const subState = String(subV2?.subscriptionState || '').trim().toUpperCase();
      if (V2_REJECT_ERROR_BY_STATE[subState]) {
        return {
          ok: false,
          status: 402,
          error: V2_REJECT_ERROR_BY_STATE[subState],
        };
      }
      if (!V2_GRANT_STATES.has(subState)) {
        return {
          ok: false,
          status: 402,
          error: 'SUBSCRIPTION_NOT_ACTIVE',
        };
      }
      const lineItem = Array.isArray(subV2?.lineItems) ? subV2.lineItems[0] : null;
      expiryMs = lineItem?.expiryTime ? new Date(lineItem.expiryTime).getTime() : 0;
      orderId = String(subV2?.latestOrderId || '');
      autoRenewing = Boolean(lineItem?.autoRenewingPlan?.autoRenewEnabled);
      paymentState = subState;
      verifiedProductId = String(lineItem?.productId || cleanProduct).trim();
      verifiedBasePlanId = String(
        lineItem?.offerDetails?.basePlanId || verifiedBasePlanId
      ).trim();
      if (!isAllowedProProductId(verifiedProductId)) {
        return {
          ok: false,
          status: 400,
          error: 'INVALID_PRODUCT_ID',
        };
      }
      if (
        verifiedProductId === 'royalehub_pro_monthly' &&
        verifiedBasePlanId &&
        !['monthly', 'yearly'].includes(verifiedBasePlanId.toLowerCase())
      ) {
        return {
          ok: false,
          status: 400,
          error: 'INVALID_BASE_PLAN_ID',
        };
      }
      needsAck =
        String(subV2?.acknowledgementState || '').toUpperCase() !==
        'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
    } else {
      // Fallback: Google Play v1 subscriptions endpoint
      const v1Endpoint =
        `${baseAppUrl}/purchases/subscriptions/${encodeURIComponent(cleanProduct)}` +
        `/tokens/${encodeURIComponent(cleanToken)}`;
      const res = await fetchImpl(v1Endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        return {
          ok: false,
          status: res.status === 404 || res.status === 400 ? 400 : 502,
          error: 'PLAY_PURCHASE_INVALID',
        };
      }
      const sub = await res.json();
      if (sub?.paymentState === 0 || sub?.paymentState === '0') {
        return {
          ok: false,
          status: 402,
          error: 'SUBSCRIPTION_PENDING',
        };
      }
      expiryMs = Number(sub?.expiryTimeMillis || 0);
      orderId = String(sub?.orderId || '');
      autoRenewing = Boolean(sub?.autoRenewing);
      paymentState = sub?.paymentState ?? null;
      needsAck = Number(sub?.acknowledgementState || 0) !== 1;
    }

    const active = Number.isFinite(expiryMs) && expiryMs > Date.now();
    if (!active) {
      return {
        ok: false,
        status: 402,
        error: 'SUBSCRIPTION_EXPIRED',
      };
    }

    if (needsAck) {
      const ackEndpoint =
        `${baseAppUrl}/purchases/subscriptions/${encodeURIComponent(verifiedProductId)}` +
        `/tokens/${encodeURIComponent(cleanToken)}:acknowledge`;
      const ackRes = await fetchImpl(ackEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      if (!ackRes.ok) {
        return {
          ok: false,
          status: 502,
          error: 'PLAY_ACKNOWLEDGE_FAILED',
        };
      }
    }

    const planMeta = normalizeProPlanMeta({
      productId: verifiedProductId,
      basePlanId: verifiedBasePlanId,
      planType,
    });
    return {
      ok: true,
      status: 200,
      orderId,
      productId: verifiedProductId,
      basePlanId: planMeta.basePlanId,
      planType: planMeta.planType,
      proExpiresAt: new Date(expiryMs).toISOString(),
      autoRenewing,
      paymentState,
      acknowledged: true,
    };
  } catch (e) {
    return {
      ok: false,
      status: 502,
      error: 'PLAY_VERIFICATION_FAILED',
    };
  }
}

function timingSafeTokenMatch(expected, actual) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(actual || ''), 'utf8');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyRtdnAuth(req, urlObj = null) {
  const expected = String(process.env.GOOGLE_PLAY_RTDN_TOKEN || '').trim();
  const isProd = process.env.NODE_ENV === 'production';
  if (!expected) {
    if (isProd) {
      return { ok: false, status: 503, error: 'RTDN_NOT_CONFIGURED' };
    }
    return { ok: true };
  }
  const authHeader = String(req?.headers?.authorization || '').trim();
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const queryToken = urlObj?.searchParams?.get('token') || '';
  const candidate = bearer || queryToken;
  if (!timingSafeTokenMatch(expected, candidate)) {
    return { ok: false, status: 401, error: 'RTDN_UNAUTHORIZED' };
  }
  return { ok: true };
}

function decodeRtdnPubSubMessage(body) {
  if (!body || typeof body !== 'object') return null;
  let payload = body;
  if (body.message && typeof body.message.data === 'string') {
    try {
      const jsonStr = Buffer.from(body.message.data, 'base64').toString('utf8');
      payload = JSON.parse(jsonStr);
    } catch (e) {
      return null;
    }
  }
  if (payload.testNotification) {
    return {
      isTest: true,
      packageName: String(payload.packageName || DEFAULT_PACKAGE_NAME),
      eventTimeMillis: Number(payload.eventTimeMillis || Date.now()),
    };
  }
  const subNote = payload.subscriptionNotification;
  if (!subNote || typeof subNote !== 'object') return null;
  return {
    isTest: false,
    packageName: String(payload.packageName || DEFAULT_PACKAGE_NAME),
    notificationType: Number(subNote.notificationType || 0),
    purchaseToken: String(subNote.purchaseToken || '').trim(),
    productId: String(subNote.subscriptionId || '').trim(),
    eventTimeMillis: Number(payload.eventTimeMillis || Date.now()),
  };
}

// Notification types from Google Play Billing RTDN:
// 1=RECOVERED, 2=RENEWED, 3=CANCELED, 4=PURCHASED, 5=ON_HOLD,
// 6=IN_GRACE_PERIOD, 7=RESTARTED, 10=PAUSED, 12=REVOKED, 13=EXPIRED
const RTDN_REVOKE_TYPES = new Set([5, 10, 12, 13]);
const RTDN_RENEW_TYPES = new Set([1, 2, 4, 6, 7]);

async function processPlayRtdnEvent(
  decoded,
  {
    purchasesStore = {},
    usersStore = [],
    verifyPurchaseFn = verifyPlaySubscriptionPurchase,
  } = {}
) {
  if (!decoded) {
    return { ok: false, status: 400, error: 'INVALID_RTDN_PAYLOAD' };
  }
  if (decoded.isTest) {
    return { ok: true, status: 200, action: 'test_acknowledged' };
  }
  if (!decoded.purchaseToken) {
    return { ok: false, status: 400, error: 'PURCHASE_TOKEN_REQUIRED' };
  }

  const tokenHash = crypto
    .createHash('sha256')
    .update(decoded.purchaseToken)
    .digest('hex');
  const existingPurchase = purchasesStore[tokenHash];
  if (!existingPurchase || !existingPurchase.userId) {
    return { ok: true, status: 200, ignored: true, reason: 'UNKNOWN_TOKEN' };
  }

  const uIdx = usersStore.findIndex((u) => u.userId === existingPurchase.userId);
  if (uIdx < 0) {
    return { ok: true, status: 200, ignored: true, reason: 'ACCOUNT_NOT_FOUND' };
  }

  const nType = Number(decoded.notificationType || 0);
  const nowIso = new Date().toISOString();

  if (RTDN_REVOKE_TYPES.has(nType)) {
    const clearExpiry = nType === 12 || nType === 13;
    usersStore[uIdx] = {
      ...usersStore[uIdx],
      isPro: false,
      proExpiresAt: clearExpiry ? null : usersStore[uIdx].proExpiresAt || null,
    };
    purchasesStore[tokenHash] = {
      ...existingPurchase,
      autoRenewing: false,
      lastNotificationType: nType,
      rtdnUpdatedAt: nowIso,
    };
    return {
      ok: true,
      status: 200,
      action: nType === 12 ? 'revoked' : 'suspended_or_expired',
      userId: existingPurchase.userId,
      isPro: false,
      mutated: true,
    };
  }

  if (nType === 3) {
    // User canceled renewal: keep active only until verified expiration
    let nextExpiry = existingPurchase.proExpiresAt || usersStore[uIdx].proExpiresAt || null;
    let stillActive = nextExpiry ? new Date(nextExpiry).getTime() > Date.now() : false;
    if (isPlayBillingConfigured() || verifyPurchaseFn !== verifyPlaySubscriptionPurchase) {
      const check = await verifyPurchaseFn({
        packageName: decoded.packageName,
        productId: decoded.productId || existingPurchase.productId,
        basePlanId: existingPurchase.basePlanId || '',
        planType: existingPurchase.planType || '',
        purchaseToken: decoded.purchaseToken,
      });
      if (check.ok) {
        nextExpiry = check.proExpiresAt;
        stillActive = true;
      } else if (check.error === 'SUBSCRIPTION_EXPIRED' || check.error === 'PLAY_PURCHASE_INVALID') {
        stillActive = false;
        nextExpiry = null;
      }
    }
    usersStore[uIdx] = {
      ...usersStore[uIdx],
      isPro: stillActive,
      proExpiresAt: nextExpiry,
    };
    purchasesStore[tokenHash] = {
      ...existingPurchase,
      autoRenewing: false,
      proExpiresAt: nextExpiry,
      lastNotificationType: nType,
      rtdnUpdatedAt: nowIso,
    };
    return {
      ok: true,
      status: 200,
      action: 'canceled_synced',
      userId: existingPurchase.userId,
      isPro: stillActive,
      proExpiresAt: nextExpiry,
      mutated: true,
    };
  }

  if (RTDN_RENEW_TYPES.has(nType)) {
    const check = await verifyPurchaseFn({
      packageName: decoded.packageName,
      productId: decoded.productId || existingPurchase.productId,
      basePlanId: existingPurchase.basePlanId || '',
      planType: existingPurchase.planType || '',
      purchaseToken: decoded.purchaseToken,
    });
    if (check.ok) {
      usersStore[uIdx] = {
        ...usersStore[uIdx],
        isPro: true,
        proExpiresAt: check.proExpiresAt,
      };
      purchasesStore[tokenHash] = {
        ...existingPurchase,
        autoRenewing: Boolean(check.autoRenewing),
        proExpiresAt: check.proExpiresAt,
        lastNotificationType: nType,
        rtdnUpdatedAt: nowIso,
      };
      return {
        ok: true,
        status: 200,
        action: 'renewed',
        userId: existingPurchase.userId,
        isPro: true,
        proExpiresAt: check.proExpiresAt,
        mutated: true,
      };
    }
    if (check.error === 'SUBSCRIPTION_EXPIRED' || check.error === 'PLAY_PURCHASE_INVALID') {
      usersStore[uIdx] = {
        ...usersStore[uIdx],
        isPro: false,
        proExpiresAt: null,
      };
      purchasesStore[tokenHash] = {
        ...existingPurchase,
        lastNotificationType: nType,
        rtdnUpdatedAt: nowIso,
      };
      return {
        ok: true,
        status: 200,
        action: 'expired_on_sync',
        userId: existingPurchase.userId,
        isPro: false,
        mutated: true,
      };
    }
  }

  return {
    ok: true,
    status: 200,
    action: 'unhandled_type_ignored',
    notificationType: nType,
  };
}

module.exports = {
  DEFAULT_PACKAGE_NAME,
  isAllowedProProductId,
  normalizeProPlanMeta,
  isPlayBillingConfigured,
  verifyPlaySubscriptionPurchase,
  verifyRtdnAuth,
  decodeRtdnPubSubMessage,
  processPlayRtdnEvent,
};
