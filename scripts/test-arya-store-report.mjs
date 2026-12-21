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
