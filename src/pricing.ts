/**
 * estimate_list_cost — deterministic pricing-tier & savings estimator.
 *
 * SUBSTANTIATION (claims discipline): every number below is published by Bouncify's own
 * pricing page (https://bouncify.io/pricing, retrieved 2026-12-09 from the site repo at
 * merge b51782d). Tiers are labelled by plan type — PAYG (one-time packs, credits never
 * expire) vs monthly subscription.
 *
 * ERRATUM vs CR/company-context.md §3: the CR ladder (10K $19, 30K $39, 100K $99,
 * 200K $149, 500K $299, 1M $499) is the USD SUBSCRIPTION tab, and the live page shows
 * $159 (200K) and $479 (1M) for those subscription tiers. This module publishes the
 * LIVE page values, labelled per plan type (F-7 contingency, pre-approved at the plan gate).
 * No competitor comparisons, no accuracy claims — arithmetic on published tiers only.
 */
import { AUTH_CTA } from './client.js';

export const PRICING_SOURCE = 'https://bouncify.io/pricing (retrieved 2026-12-09)';
export const FREE_CREDITS = 100;
export const SIGNUP_URL = 'https://app.bouncify.io/register';
export const BUY_CREDITS_URL = 'https://app.bouncify.io/buy-credits';

export const CURRENCIES = ['USD', 'EUR', 'INR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** [credits, price] — PAYG packs (one-time purchase, credits never expire). */
export const PAYG_TIERS: Record<Currency, [number, number][]> = {
  USD: [[3000, 12], [10000, 24], [30000, 49], [100000, 119], [200000, 199], [500000, 379], [1000000, 599], [2000000, 999]],
  EUR: [[3000, 10], [10000, 20], [30000, 40], [100000, 100], [200000, 170], [500000, 320], [1000000, 500]],
  INR: [[3000, 600], [10000, 1300], [30000, 2600], [100000, 5900], [200000, 9900], [500000, 19900], [1000000, 34900], [2000000, 59900]],
};

/** [credits_per_month, price_per_month] — monthly subscriptions. INR has no published subscription tab. */
export const SUBSCRIPTION_TIERS: Record<Currency, [number, number][]> = {
  USD: [[10000, 19], [30000, 39], [100000, 99], [200000, 159], [500000, 299], [1000000, 479]],
  EUR: [[10000, 15], [30000, 30], [100000, 80], [200000, 130], [500000, 250], [1000000, 400]],
  INR: [],
};

export const CURRENCY_SYMBOLS: Record<Currency, string> = { USD: '$', EUR: '€', INR: '₹' };

export interface PackLine {
  credits: number;
  quantity: number;
  price: number;
}

export interface PaygPlan {
  packs: PackLine[];
  total: number;
  per_credit_rate: number | null;
  savings_vs_smallest_pack_pct: number | null;
}

export interface ListCostEstimate {
  email_count: number;
  currency: Currency;
  free_credits_applied: number;
  credits_to_purchase: number;
  covered_by_free_credits: boolean;
  payg: PaygPlan | null;
  subscription: { credits_per_month: number; price_per_month: number; note: string } | null;
  subscription_note?: string;
  pricing_source: string;
  signup_url: string;
  buy_credits_url: string;
  notes: string[];
}

export function isCurrency(v: string): v is Currency {
  return (CURRENCIES as readonly string[]).includes(v);
}

function formatMoney(amount: number, currency: Currency): string {
  const sym = CURRENCY_SYMBOLS[currency];
  return `${sym}${amount.toLocaleString('en-US')}`;
}

/** Cheapest covering PAYG plan for `credits`: largest-pack multiples + best-fit remainder pack. */
export function selectPaygPacks(credits: number, tiers: [number, number][]): PaygPlan {
  const sorted = [...tiers].sort((a, b) => a[0] - b[0]);
  const largest = sorted[sorted.length - 1];
  const packs: PackLine[] = [];
  let remaining = credits;
  const largeQty = Math.floor(remaining / largest[0]);
  if (largeQty > 0) {
    packs.push({ credits: largest[0], quantity: largeQty, price: largeQty * largest[1] });
    remaining -= largeQty * largest[0];
  }
  if (remaining > 0) {
    const fit = sorted.find(([c]) => c >= remaining) ?? largest;
    const qty = fit[0] >= remaining ? 1 : Math.ceil(remaining / fit[0]);
    const existing = packs.find((p) => p.credits === fit[0]);
    if (existing) existing.quantity += qty;
    else packs.push({ credits: fit[0], quantity: qty, price: qty * fit[1] });
  }
  const total = packs.reduce((sum, p) => sum + p.price, 0);
  const purchased = packs.reduce((sum, p) => sum + p.credits * p.quantity, 0);
  const smallest = sorted[0];
  const smallestRate = smallest[1] / smallest[0];
  const rate = total / purchased;
  return {
    packs,
    total,
    per_credit_rate: Number(rate.toFixed(6)),
    savings_vs_smallest_pack_pct: Number((((smallestRate - rate) / smallestRate) * 100).toFixed(1)),
  };
}

export function estimateListCost(emailCount: number, currency: Currency = 'USD'): ListCostEstimate {
  const freeApplied = Math.min(FREE_CREDITS, emailCount);
  const billable = emailCount - freeApplied;
  const notes: string[] = [];
  const coveredByFree = billable <= 0;

  const paygTiers = PAYG_TIERS[currency];
  const payg: PaygPlan | null = coveredByFree
    ? { packs: [], total: 0, per_credit_rate: null, savings_vs_smallest_pack_pct: null }
    : selectPaygPacks(billable, paygTiers);

  const subTiers = SUBSCRIPTION_TIERS[currency];
  let subscription: ListCostEstimate['subscription'] = null;
  let subscriptionNote: string | undefined;
  if (subTiers.length === 0) {
    subscriptionNote = `No monthly subscription tiers are published for ${currency} on the pricing page; pay-as-you-go packs apply.`;
  } else {
    const fit = subTiers.find(([c]) => c >= emailCount);
    if (fit) {
      subscription = {
        credits_per_month: fit[0],
        price_per_month: fit[1],
        note: `smallest published monthly subscription covering ${emailCount.toLocaleString('en-US')} verifications`,
      };
    } else {
      subscriptionNote = `Published ${currency} subscriptions top out at ${subTiers[subTiers.length - 1][0].toLocaleString('en-US')}/month — for larger volumes the pricing page directs to the sales team.`;
    }
  }

  if (emailCount > paygTiers[paygTiers.length - 1][0]) {
    notes.push(
      `One-time need exceeds the largest published ${currency} pack (${paygTiers[paygTiers.length - 1][0].toLocaleString('en-US')} credits) — this estimate is a repeat-purchase combination; for volume enterprise pricing the pricing page directs to the sales team.`,
    );
  }
  if (coveredByFree) {
    notes.push(`Covered by the ${FREE_CREDITS} free credits every new account receives — nothing to purchase.`);
  }

  return {
    email_count: emailCount,
    currency,
    free_credits_applied: freeApplied,
    credits_to_purchase: billable,
    covered_by_free_credits: coveredByFree,
    payg,
    subscription,
    ...(subscriptionNote ? { subscription_note: subscriptionNote } : {}),
    pricing_source: PRICING_SOURCE,
    signup_url: SIGNUP_URL,
    buy_credits_url: BUY_CREDITS_URL,
    notes,
  };
}

/** Human-readable summary appended to the JSON payload for agent-friendly output. */
export function renderEstimate(est: ListCostEstimate): string {
  const sym = CURRENCY_SYMBOLS[est.currency];
  const lines: string[] = [];
  lines.push(`Estimate for ${est.email_count.toLocaleString('en-US')} emails (${est.currency}):`);
  if (est.covered_by_free_credits) {
    lines.push(`  Estimated cost: ${sym}0 — covered by the ${est.free_credits_applied} free credits for new accounts.`);
  } else {
    const packStr = (est.payg?.packs ?? [])
      .map((p) => `${p.quantity}× ${p.credits.toLocaleString('en-US')}-credit pack (${formatMoney(p.price, est.currency)})`)
      .join(' + ');
    lines.push(`  Pay-as-you-go (one-time, credits never expire): ${packStr} = ${formatMoney(est.payg?.total ?? 0, est.currency)} after ${est.free_credits_applied} free credits.`);
    if (est.payg?.per_credit_rate != null) {
      lines.push(`  Effective rate: ${sym}${est.payg.per_credit_rate}/credit (${est.payg.savings_vs_smallest_pack_pct}% below the smallest-pack rate).`);
    }
    if (est.subscription) {
      lines.push(`  Subscription alternative: ${est.subscription.credits_per_month.toLocaleString('en-US')}/month at ${formatMoney(est.subscription.price_per_month, est.currency)}/month.`);
    }
    if (est.subscription_note) lines.push(`  Note: ${est.subscription_note}`);
  }
  for (const n of est.notes) lines.push(`  Note: ${n}`);
  lines.push(`  Source: ${est.pricing_source}`);
  lines.push(`  Sign up (${FREE_CREDITS} free credits): ${est.signup_url} · Buy credits: ${est.buy_credits_url}`);
  return lines.join('\n');
}

export function balanceUnavailableNote(): string {
  return `Balance lookup skipped (no BOUNCIFY_API_KEY set) — pricing works without a key. ${AUTH_CTA}`;
}
