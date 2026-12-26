/**
 * Prepayment for 1:1 advisor meetings. Non-members and Basic members pay when they send the request;
 * Pro members send the request without paying.
 *
 * Each tier's link and price come from Vercel environment variables, so the operator can change them
 * without code (see docs/operations.md). Without a link, the request is still sent and payment is arranged by email.
 */
export const paymentTiers = ["guest", "member"] as const;

export type PaymentTier = (typeof paymentTiers)[number];

export interface PaymentOption {
  tier: PaymentTier;
  /** Payment page, e.g. a Stripe Payment Link. Only https links are used. */
  url?: string;
  /** Shown as written, e.g. "$150 / 45 min". */
  price?: string;
}

const env: Record<PaymentTier, { url?: string; price?: string }> = {
  guest: { url: process.env.ADVISORY_PAYMENT_URL_GUEST, price: process.env.ADVISORY_PRICE_GUEST },
  member: { url: process.env.ADVISORY_PAYMENT_URL_MEMBER, price: process.env.ADVISORY_PRICE_MEMBER },
};

function httpsUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function getAdvisoryPaymentOptions(): PaymentOption[] {
  return paymentTiers.map((tier) => ({
    tier,
    url: httpsUrl(env[tier].url?.trim()),
    price: env[tier].price?.trim() || undefined,
  }));
}
