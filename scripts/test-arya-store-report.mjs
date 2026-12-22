import { salesWindow, editingSample, weeklyLines } from './arya-weekly.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { summarize, parseReport } from './arya-store-report.mjs';

test('revisions replace whole dates and free trials stay separate from sales', () => {
  const analytics = { Date: '2026-12-14', 'App Apple Identifier': '6826357116', Device: 'iPhone' };
  const sales = parseReport(gzipSync('Apple Identifier\tParent Identifier\tSKU\tBegin Date\tDevice\tUnits\tOrder Type\tSubscription\tCustomer Price\n123\tarya-ios\tapp.reel.ios.pro.yearly\t12/14/2026\tiPhone\t1\tFree Trial Intro Offer\tNew\t0.00\n'));
  const result = summarize([
    { processed: '2026-12-16', rows: [{ ...analytics, Counts: 100, Event: 'Impression' }] },
    { processed: '2026-12-15', rows: [{ ...analytics, Counts: 99, Event: 'Page view' }] },
    { processed: '2026-12-16', rows: [{ ...analytics, Counts: 2, 'Download Type': 'First-time download' }, ...sales,
      { ...sales[0], 'Order Type': '', 'Customer Price': '9.99', Units: '3' }] },
  ], '2026-12-14', '2026-12-14');
  assert.deepEqual(result.devices, [{ device: 'iPhone', impressions: 100, views: 0, downloads: 2, trials: 1, paidUnits: 3, downloadsPerThousandImpressions: 20 }]);
});


test('weekly monitor separates trial, renewal, refund, free rows and currency totals', () => {
  const base = { SKU: 'app.reel.ios.pro.yearly', Units: '1', 'Product Type Identifier': 'IA9', 'Customer Price': '0.00' };
  const renewal = { ...base, 'Customer Price': '24.99', 'Currency of Proceeds': 'EUR', 'Developer Proceeds': '17.25' };
  const summary = salesWindow([base, { ...base, 'Order Type': 'Free Trial Intro Offer', Subscription: 'New' },
    { ...renewal, Units: '2' }, { ...renewal, Units: '-1' }, { ...renewal, 'Currency of Proceeds': 'USD' }]);
  assert.equal(summary.trials, 1);
  assert.equal(summary.iaps, 2);
  assert.deepEqual(summary.proceeds, { EUR: 17.25, USD: 17.25 });
  assert.match(weeklyLines(summary, null, ['2026-12-20'], '2026-12-14', '2026-12-20').join('\n'), /Partial.*2026-12-20/);
});

test('count complete opt-in summaries in the window only and never print their text', () => {
  const item = { createdAt: '2026-12-20', text: 'Private comment\nEditing milestones\nImported media: yes\nEdited timeline: no\nExported video: yes\nEdited on another launch: no\nViewed Pro: no' };
  const sample = editingSample([item, { ...item, text: 'Editing milestones' }, { ...item, createdAt: '2026-12-12' }], '2026-12-14', '2026-12-20');
  assert.deepEqual(sample, { reports: 1, totals: [1, 0, 1, 0, 0] });
  assert.doesNotMatch(weeklyLines(salesWindow([]), sample, [], '', '').join('\n'), /Private/);
});
