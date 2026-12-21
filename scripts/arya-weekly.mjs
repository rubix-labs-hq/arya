// Sales and Trends is authoritative for purchases. Editing flags are voluntary,
// cumulative and per message, so never divide them by installs or call them users.
export function salesWindow(rows) {
  let firstDownloads = 0, updates = 0, trials = 0, iaps = 0
  const byDevice = {}, byCountry = {}, proceeds = {}, paidRows = []
  for (const row of rows) {
    const units = Number(row.Units)
    if (!Number.isInteger(units)) throw Error('Invalid unit count')
    const type = row['Product Type Identifier'], dev = row.Device || 'Other', cc = row['Country Code'] || 'Other'
    if (['1F', 'F1'].includes(type)) {
      firstDownloads += units
      byDevice[dev] = (byDevice[dev] || 0) + units
      byCountry[cc] = (byCountry[cc] || 0) + units
    } else if (['7F', 'F7'].includes(type)) updates += units
    else if (row.SKU?.startsWith('app.reel.ios.pro.')) {
      if (row['Order Type'] === 'Free Trial Intro Offer' && row.Subscription === 'New') trials += units
      else if (Number(row['Customer Price']) > 0) {
        iaps += units
        paidRows.push({ day: row.day, units })
        const currency = row['Currency of Proceeds']
        if (!/^[A-Z]{3}$/.test(currency) || !row['Developer Proceeds']?.trim() || !Number.isFinite(Number(row['Developer Proceeds']))) {
          proceeds.unknown = null
        } else proceeds[currency] = (proceeds[currency] || 0) + units * Number(row['Developer Proceeds'])
      }
    }
  }
  return { firstDownloads, updates, trials, iaps, paidRows, byDevice, byCountry, proceeds }
}

const fields = ['Imported media', 'Edited timeline', 'Exported video', 'Edited on another launch', 'Viewed Pro']
export function editingSample(items, start, end) {
  const totals = [0, 0, 0, 0, 0]
  let reports = 0
  for (const item of items) {
    const day = item.createdAt?.slice(0, 10)
    if (!day || day < start || day > end) continue
    const lines = item.text.replaceAll('\r', '').split('\n')
    const marker = lines.lastIndexOf('Editing milestones')
    if (marker < 0) continue
    const values = fields.map((key, i) => lines[marker + 1 + i])
    if (!values.every((line, i) => [fields[i] + ': yes', fields[i] + ': no'].includes(line))) continue
    reports++
    values.forEach((line, i) => { if (line.endsWith(': yes')) totals[i]++ })
  }
  return { reports, totals }
}

export function weeklyLines(sales, sample, missing, start, end) {
  const proceeds = Object.entries(sales.proceeds).map(([currency, amount]) =>
    amount == null ? 'unreported currency or amount' : currency + ' ' + amount.toFixed(2)).join(', ')
  return [
    '## Arya · ' + start + ' to ' + end,
    missing.length ? 'Partial Sales and Trends data. Missing ' + missing.join(', ') : 'All daily Sales and Trends reports received.',
    '- First-time downloads ' + sales.firstDownloads + ' · Updates ' + sales.updates,
    '- New Pro trials ' + sales.trials + ' · Paid Pro units (net) ' + sales.iaps,
    '- Estimated developer proceeds by currency · ' + (proceeds || 'No paid rows reported'),
    !sample ? '- Editing milestones unavailable. Feedback access or coverage incomplete.' :
      sample.reports ? '- Voluntary feedback messages ' + sample.reports + ' · ' + fields.map((key, i) => key + ' ' + sample.totals[i]).join(' · ') :
        '- No voluntary editing reports received. Activation is unknown.',
  ]
}
