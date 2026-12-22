import { writeFileSync } from 'node:fs';

function getCurrentParams() {
  const now = new Date();
  const month = now.getMonth() + 1;
  const year = now.getFullYear();
  const fyStart = month >= 4 ? year : year - 1;
  const fy = `${fyStart}-${String(fyStart + 1).slice(-2)}`;
  return { month, year, fy, v: Date.now() };
}

const stripHtml = (val = '') =>
  String(val ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[^;]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function parsePrice(raw) {
  const text = stripHtml(raw).replace(/,/g, '');
  const matches = text.match(/\d+(\.\d+)?/g);
  return matches ? parseFloat(matches[matches.length - 1]) : null;
}

function parseFloatVal(raw) {
  const text = stripHtml(raw).replace(/[%+,]/g, '');
  const match = text.match(/-?\d+(\.\d+)?/);
  return match ? parseFloat(match[0]) : null;
}

function parseInvestorGainDate(raw) {
  const text = stripHtml(raw).replace(/,/g, '').trim();
  if (!text || text === '-') return null;
  const noYearMatch = text.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})$/);
  const normalized = noYearMatch
    ? `${noYearMatch[1]} ${noYearMatch[2]} ${new Date().getFullYear()}`
    : text.replace(/-/g, ' ');
  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d;
}

function isSmeRow(row) {
  const category = stripHtml(row['~IPO_Category'] || row.Category || row.category || '').toUpperCase();
  const name = stripHtml(row.Name || row['~ipo_name'] || '').toUpperCase();
  return category.includes('SME') || name.includes('SME');
}

function isNotYetListed(row) {
  const rawStatus = stripHtml(
    row.Status || row['~status'] || row.status || row['~IPO_Status'] || ''
  ).toLowerCase();
  const rawName = stripHtml(row.Name || row['~ipo_name'] || '').toLowerCase();

  // Exclude only if explicitly marked as already listed
  if (/\blisted\b/.test(rawStatus) || /\blisted\b/.test(rawName)) {
    return false;
  }

  // Keep if explicitly Open, Closing Today, Upcoming, Live, Closed, or Allotment
  const combined = `${rawStatus} ${rawName}`;
  if (/\b(open|closing today|upcoming|live|closed|allotment)\b/.test(combined)) {
    const listingDate = parseInvestorGainDate(row.Listing);
    if (listingDate) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      // If listing date is strictly in the past, treat as already listed
      if (listingDate.getTime() < today.getTime()) return false;
    }
    return true;
  }

  // Fallback: keep if Listing date is today or in the future
  const listingDate = parseInvestorGainDate(row.Listing);
  if (listingDate) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return listingDate.getTime() >= today.getTime();
  }

  // Secondary fallback: keep if Close date is today or in the future
  const closeDate = parseInvestorGainDate(row.Close);
  if (closeDate) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return closeDate.getTime() >= today.getTime();
  }

  return true;
}

async function run() {
  const { month, year, fy, v } = getCurrentParams();
  const url = `https://webnodejs.investorgain.com/cloud/v2/report/data-read/331/1/${month}/${year}/${fy}/0/all?search=&v=${v}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Accept: 'application/json',
      Referer: 'https://www.investorgain.com/',
      Origin: 'https://www.investorgain.com',
    },
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const rawRows = data.reportTableData ?? data.data ?? [];
  const filtered = rawRows.filter(isNotYetListed);

  const mainboard = [];
  const sme = [];

  for (const row of filtered) {
    const price = parsePrice(row['Price (₹)'] ?? row.Price);
    const gmpPct = parseFloatVal(row.gmp_percent_calc ?? row['~gmp_percent_calc']);
    const gmpVal =
      price !== null && gmpPct !== null ? Number(((price * gmpPct) / 100).toFixed(2)) : null;
    const estListing =
      price !== null && gmpVal !== null ? Number((price + gmpVal).toFixed(2)) : null;

    const entry = {
      name: stripHtml(row.Name || row['~ipo_name']),
      price,
      gmpPct,
      gmpVal,
      estListing,
      sub: stripHtml(row.Sub) || '-',
      lot: stripHtml(row.Lot) || '-',
      open: stripHtml(row.Open) || '-',
      close: stripHtml(row.Close) || '-',
      listing: stripHtml(row.Listing) || '-',
      isSme: isSmeRow(row),
    };

    if (entry.isSme) sme.push(entry);
    else mainboard.push(entry);
  }

  const byGmpDesc = (a, b) => (b.gmpPct ?? -Infinity) - (a.gmpPct ?? -Infinity);
  mainboard.sort(byGmpDesc);
  sme.sort(byGmpDesc);

  const payload = {
    updatedAt: new Date().toISOString(),
    totalRawRows: rawRows.length,
    mainboard,
    sme,
  };

  writeFileSync('data.json', JSON.stringify(payload, null, 2));
  console.log(`Saved data.json (${mainboard.length} Mainboard, ${sme.length} SME)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});