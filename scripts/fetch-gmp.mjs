import { writeFileSync } from 'node:fs';

function getMonthParams(offsetMonths = 0) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + offsetMonths, 1);
  const month = d.getMonth() + 1;
  const year = d.getFullYear();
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
  if (!text || text === '-' || /^tba$/i.test(text)) return null;

  // Handle "28-Dec" or "28 Dec" (no year) with Dec->Jan rollover safety
  const noYearMatch = text.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})$/);
  let normalized;
  if (noYearMatch) {
    const now = new Date();
    let yr = now.getFullYear();
    const monStr = noYearMatch[2].toLowerCase().slice(0, 3);
    if (now.getMonth() === 11 && monStr === 'jan') yr += 1;
    if (now.getMonth() === 0 && monStr === 'dec') yr -= 1;
    normalized = `${noYearMatch[1]} ${noYearMatch[2]} ${yr}`;
  } else {
    normalized = text.replace(/-/g, ' ');
  }

  const ts = Date.parse(normalized);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d;
}

function isSmeRow(row) {
  const category = stripHtml(
    row['~IPO_Category'] || row.Category || row.category || ''
  ).toUpperCase();
  const name = stripHtml(row.Name || row['~ipo_name'] || '').toUpperCase();
  return category.includes('SME') || name.includes('SME');
}

function deriveStatus(row) {
  const rawStatus = stripHtml(
    row.Status || row['~status'] || row.status || row['~IPO_Status'] || ''
  ).toLowerCase();
  const rawName = stripHtml(row.Name || row['~ipo_name'] || '').toLowerCase();

  // 1. Explicit Status field (if InvestorGain populates it)
  if (/\blisted\b/.test(rawStatus)) return 'listed';
  if (/\b(allotted|alloted|allotment)\b/.test(rawStatus)) return 'allotted';
  if (/\bupcoming\b/.test(rawStatus)) return 'upcoming';
  if (/\b(open|closing today|live)\b/.test(rawStatus)) return 'open';
  if (/\bclosed\b/.test(rawStatus)) return 'closed';

  // 2. Date-based classification
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const nowMs = today.getTime();

  const openDate = parseInvestorGainDate(row.Open);
  const closeDate = parseInvestorGainDate(row.Close);
  const boaDate = parseInvestorGainDate(row['BoA Dt'] || row.BoA || row.Allotment);
  const listingDate = parseInvestorGainDate(row.Listing);

  if (listingDate && listingDate.getTime() < nowMs) return 'listed';
  if (/\b(allotted|alloted|allotment)\b/.test(rawName)) return 'allotted';
  if (openDate && openDate.getTime() > nowMs) return 'upcoming';
  if (openDate && closeDate && openDate.getTime() <= nowMs && closeDate.getTime() >= nowMs) {
    return 'open';
  }
  if (boaDate && boaDate.getTime() <= nowMs) return 'allotted';
  if (closeDate && closeDate.getTime() < nowMs) return 'closed';

  // 3. Name badge fallback
  if (/\blisted\b/.test(rawName)) return 'listed';
  if (/\bupcoming\b/.test(rawName)) return 'upcoming';
  if (/\b(open|closing today|live)\b/.test(rawName)) return 'open';
  if (/\bclosed\b/.test(rawName)) return 'closed';

  // If Open date is missing/TBA and not closed/listed, treat as upcoming
  return 'upcoming';
}

async function fetchMonth(offsetMonths) {
  const { month, year, fy, v } = getMonthParams(offsetMonths);
  const url = `https://webnodejs.investorgain.com/cloud/v2/report/data-read/331/1/${month}/${year}/${fy}/0/all?search=&v=${v}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Accept: 'application/json',
      Referer: 'https://www.investorgain.com/',
      Origin: 'https://www.investorgain.com',
    },
  });

  if (!res.ok) {
    console.warn(`Warning: month offset ${offsetMonths} returned HTTP ${res.status}`);
    return [];
  }
  const data = await res.json();
  return data.reportTableData ?? data.data ?? [];
}

async function run() {
  const [currRows, nextRows] = await Promise.all([fetchMonth(0), fetchMonth(1)]);

  // Deduplicate by cleaned IPO name
  const seen = new Map();
  for (const row of [...currRows, ...nextRows]) {
    const key = stripHtml(row.Name || row['~ipo_name'] || '').toLowerCase();
    if (key && !seen.has(key)) {
      seen.set(key, row);
    }
  }
  const rawRows = [...seen.values()];

  const items = rawRows.map((row) => {
    const price = parsePrice(row['Price (₹)'] ?? row.Price);
    const gmpPct = parseFloatVal(row.gmp_percent_calc ?? row['~gmp_percent_calc']);
    const gmpVal =
      price !== null && gmpPct !== null ? Number(((price * gmpPct) / 100).toFixed(2)) : null;
    const estListing =
      price !== null && gmpVal !== null ? Number((price + gmpVal).toFixed(2)) : null;

    return {
      name: stripHtml(row.Name || row['~ipo_name']),
      price,
      gmpPct,
      gmpVal,
      estListing,
      sub: stripHtml(row.Sub) || '-',
      lot: stripHtml(row.Lot) || '-',
      open: stripHtml(row.Open) || '-',
      close: stripHtml(row.Close) || '-',
      boa: stripHtml(row['BoA Dt'] || row.BoA || row.Allotment) || '-',
      listing: stripHtml(row.Listing) || '-',
      status: deriveStatus(row),
      rawStatus: stripHtml(row.Status || row['~status'] || row.status || ''),
      isSme: isSmeRow(row),
    };
  });

  items.sort((a, b) => (b.gmpPct ?? -Infinity) - (a.gmpPct ?? -Infinity));

  const payload = {
    updatedAt: new Date().toISOString(),
    totalRawRows: rawRows.length,
    counts: items.reduce((acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      return acc;
    }, {}),
    items,
  };

  writeFileSync('data.json', JSON.stringify(payload, null, 2));
  console.log('Saved data.json:', payload.counts);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
