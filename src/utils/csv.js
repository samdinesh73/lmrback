export const VALID_STATUSES = [
  'NEW',
  'FOLLOW_UP',
  'INTERESTED',
  'SITE_VISIT',
  'CLOSED',
  'NOT_INTERESTED',
];

const STATUS_DISPLAY_MAP = {
  NEW: 'New',
  FOLLOW_UP: 'Follow-up',
  INTERESTED: 'Interested',
  SITE_VISIT: 'Site Visit',
  CLOSED: 'Closed',
  NOT_INTERESTED: 'Not Interested',
};

export function normalizeStatus(input) {
  if (!input) return 'NEW';
  const cleaned = String(input).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (VALID_STATUSES.includes(cleaned)) return cleaned;
  return null;
}

export function formatStatusDisplay(status) {
  return STATUS_DISPLAY_MAP[status] || status;
}

export function formatCsvHeaderLabel(rawHeader) {
  const spaced = String(rawHeader || '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return 'Column';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function cleanCsvCellValue(rawValue, isEmail = false) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) return '';
  if (isEmail || trimmed.includes('@')) {
    return trimmed;
  }
  return trimmed
    .replace(/^_+|_+$/g, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseCSVLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseLeadsFromCSV(csvText) {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const rawHeaders = parseCSVLine(lines[0]);
  const normalizedHeaders = rawHeaders.map((h) =>
    h.toLowerCase().replace(/[^a-z0-9]/g, '')
  );

  const idxName = normalizedHeaders.findIndex(
    (h) =>
      h === 'fullname' ||
      h === 'name' ||
      h.includes('fullname') ||
      h.includes('clientname') ||
      h.includes('customername') ||
      h.includes('name')
  );
  const idxPhone = normalizedHeaders.findIndex(
    (h) =>
      h.includes('phone') ||
      h.includes('mobile') ||
      h.includes('whatsapp') ||
      h.includes('contact') ||
      h.includes('number')
  );
  const idxEmail = normalizedHeaders.findIndex(
    (h) => h === 'email' || h.includes('email') || h.includes('mail')
  );
  const idxProp = normalizedHeaders.findIndex(
    (h) =>
      h === 'propertyinterest' ||
      h === 'property' ||
      h.includes('property') ||
      h.includes('bhk') ||
      h.includes('project') ||
      h.includes('unit')
  );
  const idxPlotSize = normalizedHeaders.findIndex(
    (h) => h.includes('plotsize') || h.includes('sqft') || h.includes('size')
  );
  const idxPurpose = normalizedHeaders.findIndex((h) =>
    h.includes('purpose')
  );
  const idxBudget = normalizedHeaders.findIndex(
    (h) =>
      h.includes('budget') ||
      h.includes('price') ||
      h.includes('amount') ||
      h.includes('cost')
  );
  const idxLoc = normalizedHeaders.findIndex(
    (h) =>
      h.includes('location') ||
      h.includes('city') ||
      h.includes('area') ||
      h.includes('locality') ||
      h.includes('place')
  );
  const idxSource = normalizedHeaders.findIndex(
    (h) =>
      h.includes('source') ||
      h.includes('portal') ||
      h.includes('campaign') ||
      h.includes('platform')
  );

  const parsedLeads = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i]);

    const rawName = idxName >= 0 ? cols[idxName] : cols[0];
    const rawPhone = idxPhone >= 0 ? cols[idxPhone] : cols[1];
    const name = cleanCsvCellValue(rawName);
    const phone = cleanCsvCellValue(rawPhone);

    if (!name && !phone) continue;

    const email =
      idxEmail >= 0 ? cleanCsvCellValue(cols[idxEmail], true) : '';

    // Build informative propertyInterest even for questionnaire CSVs (like Meta Lead Ads)
    let propertyInterest =
      idxProp >= 0 ? cleanCsvCellValue(cols[idxProp]) : '';
    if (!propertyInterest) {
      const plotSizeVal =
        idxPlotSize >= 0 ? cleanCsvCellValue(cols[idxPlotSize]) : '';
      const purposeVal =
        idxPurpose >= 0 ? cleanCsvCellValue(cols[idxPurpose]) : '';
      const parts = [];
      if (plotSizeVal && plotSizeVal.toLowerCase() !== 'other') {
        parts.push(`Plot (${plotSizeVal})`);
      } else if (plotSizeVal) {
        parts.push('Plot');
      }
      if (purposeVal) {
        parts.push(purposeVal);
      }
      propertyInterest =
        parts.length > 0 ? parts.join(' • ') : 'Residential Inquiry';
    }

    const budget =
      idxBudget >= 0 && cols[idxBudget]
        ? cleanCsvCellValue(cols[idxBudget])
        : 'Not Specified';

    const location =
      idxLoc >= 0 && cols[idxLoc]
        ? cleanCsvCellValue(cols[idxLoc])
        : 'General';

    const rawSource =
      idxSource >= 0 && cols[idxSource]
        ? cleanCsvCellValue(cols[idxSource])
        : 'CSV Import';
    const sourceMap = {
      fb: 'Facebook (fb)',
      ig: 'Instagram (ig)',
    };
    const source = sourceMap[rawSource.toLowerCase()] || rawSource;

    // Preserve ALL CSV columns & values in original order for Lead Details
    const extraData = rawHeaders.map((rawHeader, colIdx) => {
      const headerNorm = normalizedHeaders[colIdx] || '';
      const isEmailCol =
        colIdx === idxEmail || headerNorm.includes('email');
      return {
        key: rawHeader,
        label: formatCsvHeaderLabel(rawHeader),
        value: cleanCsvCellValue(cols[colIdx] ?? '', isEmailCol),
      };
    });

    parsedLeads.push({
      name: (name || 'Unnamed Inquiry').slice(0, 150),
      phone: (phone || 'N/A').slice(0, 40),
      email: email ? email.slice(0, 191) : null,
      propertyInterest: propertyInterest.slice(0, 191),
      budget: (budget || 'Not Specified').slice(0, 80),
      location: (location || 'General').slice(0, 150),
      source: (source || 'CSV Import').slice(0, 80),
      extraData,
    });
  }

  return parsedLeads;
}

export function escapeCsvCell(value) {
  const str = String(value ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

export function generateLeadCode(seedOffset = 0) {
  const randomPart = Math.floor(1000 + Math.random() * 9000);
  const tsPart = Date.now().toString().slice(-4);
  return `LMR-${tsPart}${randomPart}${seedOffset ? `-${seedOffset}` : ''}`;
}
