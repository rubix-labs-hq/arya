// Read-only. Supply one day's Sales and Trends file per day, and all matching
// Standard analytics segments. Label each analytics file by its processing date.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

export function parseReport(buffer) {
  const data = buffer[0] === 31 && buffer[1] === 139 ? gunzipSync(buffer) : buffer;
  const [header, ...lines] = data.toString('utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  const keys = header.split('\t');
  if (!keys.includes('Apple Identifier') && !keys.includes('App Apple Identifier')) throw Error('Unsupported report header');
  return lines.filter(Boolean).map(line => {
    const fields = line.split('\t');
    return Object.fromEntries(keys.map((key, i) => [key, fields[i]?.trim()]));
  });
}

export function summarize(reports, from, to) {
  const dates = new Map(), totals = new Map();
  for (const { processed, rows } of reports) {
    for (const row of rows) {
      const sales = 'Apple Identifier' in row;
      if (sales ? row['Apple Identifier'] !== '6826357116' && row['Parent Identifier'] !== 'arya-ios'
        : row['App Apple Identifier'] !== '6826357116') continue;
      const day = sales ? row['Begin Date'].replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2') : row.Date;
      if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw Error('Invalid report date');
      if (day < from || day > to) continue;
      // Apple reissues prior dates. Replace the entire earlier day for this report,
      // including rows that disappeared. Keep all segments for the latest instance.
      const kind = sales ? 'sales' : 'Event' in row ? 'discovery' : 'downloads';
      const key = day + '/' + kind;
      if (!dates.has(key) || dates.get(key).processed < processed) dates.set(key, { processed, rows: [] });
      if (dates.get(key).processed === processed) dates.get(key).rows.push(row);
    }
  }
  for (const { rows } of dates.values()) {
    for (const row of rows) {
      const device = row.Device || 'Other';
      if (!totals.has(device)) totals.set(device, { device, impressions: 0, views: 0, downloads: 0, trials: 0, paidUnits: 0 });
      const t = totals.get(device), n = Number(row.Counts ?? row.Units);
      if (!Number.isFinite(n)) throw Error('Invalid count');
      if (row.Event === 'Impression') t.impressions += n;
      if (row.Event === 'Page view') t.views += n;
      if (row['Download Type'] === 'First-time download') t.downloads += n;
      if (row.SKU?.startsWith('app.reel.ios.pro.')) {
        if (row['Order Type'] === 'Free Trial Intro Offer' && row.Subscription === 'New') t.trials += n;
        else if (Number(row['Customer Price']) > 0) t.paidUnits += n;
      }
    }
  }
  return { coverage: [...dates.keys()].sort(), devices: [...totals.values()].map(t => ({
    ...t, downloadsPerThousandImpressions: t.impressions ? +(1000 * t.downloads / t.impressions).toFixed(2) : null,
  })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , from, to, ...files] = process.argv;
  if (!files.length || ![from, to].every(s => /^\d{4}-\d\d-\d\d$/.test(s)) || from > to)
    throw Error('Usage: node scripts/arya-store-report.mjs FROM TO YYYY-MM-DD=FILE ...');
  const reports = files.map(arg => {
    if (!/^\d{4}-\d\d-\d\d=./.test(arg)) throw Error('Label each input with its processing date');
    return { processed: arg.slice(0,10), rows: parseReport(readFileSync(arg.slice(11))) };
  });
  const report = summarize(reports, from, to);
  console.log(JSON.stringify(report, null, 2));
  for (let date = new Date(from); date.toISOString().slice(0,10) <= to; date.setUTCDate(date.getUTCDate()+1)) {
    for (const kind of ['discovery', 'downloads', 'sales']) {
      const key = date.toISOString().slice(0,10) + '/' + kind;
      if (!report.coverage.includes(key)) {
        console.error('No Arya rows for', key, '– totals are partial.');
        process.exitCode = 2;
      }
    }
  }
}
