import { describe, it, expect } from 'vitest';
import { estimateListCost, selectPaygPacks, renderEstimate, PAYG_TIERS, SUBSCRIPTION_TIERS, PRICING_SOURCE } from '../src/pricing.js';

describe('pricing ladder pins (live bouncify.io/pricing values, retrieved 2026-12-09)', () => {
  it('USD PAYG tiers match the published page exactly', () => {
    expect(PAYG_TIERS.USD).toEqual([[3000, 12], [10000, 24], [30000, 49], [100000, 119], [200000, 199], [500000, 379], [1000000, 599], [2000000, 999]]);
  });
  it('INR PAYG tiers match the published page exactly', () => {
    expect(PAYG_TIERS.INR).toEqual([[3000, 600], [10000, 1300], [30000, 2600], [100000, 5900], [200000, 9900], [500000, 19900], [1000000, 34900], [2000000, 59900]]);
  });
  it('EUR PAYG tiers match the published page exactly (no 2M EUR tier published)', () => {
    expect(PAYG_TIERS.EUR).toEqual([[3000, 10], [10000, 20], [30000, 40], [100000, 100], [200000, 170], [500000, 320], [1000000, 500]]);
  });
  it('subscription tiers match the published page (USD/EUR; none published for INR)', () => {
    expect(SUBSCRIPTION_TIERS.USD).toEqual([[10000, 19], [30000, 39], [100000, 99], [200000, 159], [500000, 299], [1000000, 479]]);
    expect(SUBSCRIPTION_TIERS.EUR).toEqual([[10000, 15], [30000, 30], [100000, 80], [200000, 130], [500000, 250], [1000000, 400]]);
    expect(SUBSCRIPTION_TIERS.INR).toEqual([]);
  });
  it('pricing source is stamped with a retrieval date', () => {
    expect(PRICING_SOURCE).toMatch(/retrieved 2026-12-09/);
  });
});

describe('selectPaygPacks', () => {
  it('single best-fit pack when a tier covers the remainder', () => {
    const plan = selectPaygPacks(15000, PAYG_TIERS.USD);
    expect(plan.packs).toEqual([{ credits: 30000, quantity: 1, price: 49 }]);
    expect(plan.total).toBe(49);
  });
  it('large-pack multiple + best-fit remainder over 1M', () => {
    const plan = selectPaygPacks(2_500_000, PAYG_TIERS.USD);
    expect(plan.packs).toEqual([
      { credits: 2000000, quantity: 1, price: 999 },
      { credits: 500000, quantity: 1, price: 379 },
    ]);
    expect(plan.total).toBe(1378);
    expect(plan.per_credit_rate).toBeCloseTo(1378 / 2_500_000, 6);
  });
  it('amounts below the smallest tier still get the smallest pack', () => {
    const plan = selectPaygPacks(10, PAYG_TIERS.USD);
    expect(plan.total).toBe(12);
  });
});

describe('estimateListCost', () => {
  it('100 free credits cover tiny lists (cost 0)', () => {
    const est = estimateListCost(100, 'USD');
    expect(est.covered_by_free_credits).toBe(true);
    expect(est.credits_to_purchase).toBe(0);
    expect(est.payg?.total).toBe(0);
  });
  it('free credits subtract before pack selection', () => {
    const est = estimateListCost(3000, 'USD'); // 2900 billable → smallest covering pack 3K $12
    expect(est.free_credits_applied).toBe(100);
    expect(est.credits_to_purchase).toBe(2900);
    expect(est.payg?.total).toBe(12);
  });
  it('boundary: exactly 10K emails → one 10K pack at $24 (USD PAYG)', () => {
    const est = estimateListCost(10000, 'USD');
    expect(est.payg?.total).toBe(24);
    expect(est.payg?.per_credit_rate).toBeCloseTo(0.0024, 6);
  });
  it('savings_vs_smallest_pack_pct is arithmetic on published tiers', () => {
    const est = estimateListCost(1000000, 'USD');
    const smallestRate = 12 / 3000;
    const rate = 599 / 1_000_000;
    expect(est.payg?.savings_vs_smallest_pack_pct).toBeCloseTo(((smallestRate - rate) / smallestRate) * 100, 1);
  });
  it('over-largest-pack counts produce combination + sales-team note', () => {
    const est = estimateListCost(3_000_000, 'USD');
    expect(est.payg?.total).toBeGreaterThan(0);
    expect(est.notes.join(' ')).toContain('largest published USD pack');
  });
  it('INR (no published subscription tab) degrades honestly', () => {
    const est = estimateListCost(50000, 'INR');
    expect(est.subscription).toBeNull();
    expect(est.subscription_note).toContain('No monthly subscription tiers are published for INR');
    expect(est.payg?.total).toBeGreaterThan(0);
  });
  it('EUR subscription alternative is the smallest published tier covering the count', () => {
    const est = estimateListCost(9000, 'EUR');
    expect(est.subscription?.price_per_month).toBe(15);
    expect(est.subscription?.credits_per_month).toBe(10000);
  });
  it('count above largest subscription tier → honest top-out note', () => {
    const est = estimateListCost(2_000_000, 'USD');
    expect(est.subscription).toBeNull();
    expect(est.subscription_note).toContain('top out at 1,000,000/month');
  });
});

describe('renderEstimate (human-readable block)', () => {
  it('paid estimate mentions packs, free credits, source and CTAs', () => {
    const text = renderEstimate(estimateListCost(50000, 'USD'));
    expect(text).toContain('50,000 emails (USD)');
    expect(text).toContain('100,000-credit pack ($119)'); // 49,900 billable → best-fit 100K pack
    expect(text).toContain('after 100 free credits');
  });
  it('free-credit-covered estimate shows zero cost', () => {
    const text = renderEstimate(estimateListCost(50, 'USD'));
    expect(text).toContain('$0');
    expect(text).toContain('100 free credits');
  });
  it('always names the pricing source and signup URL', () => {
    const text = renderEstimate(estimateListCost(123456, 'EUR'));
    expect(text).toContain('retrieved 2026-12-09');
    expect(text).toContain('https://app.bouncify.io/register');
    expect(text).toContain('https://app.bouncify.io/buy-credits');
  });
});
