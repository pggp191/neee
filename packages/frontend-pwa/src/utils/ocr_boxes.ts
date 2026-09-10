/** Stark / layout boxes. Never invented for PDF/xlsx. */

export type OverlayField = 'vendorName' | 'invoiceNumber' | 'invoiceDate' | 'totalAmount';

export type OverlayUnit = 'ratio' | 'px';

export type OverlayBox = {
  field: OverlayField;
  x: number;
  y: number;
  width: number;
  height: number;
  unit: OverlayUnit;
  confidence?: number;
  value?: string;
};

const FIELD_KEYS: Record<string, OverlayField> = {
  vendorname: 'vendorName',
  vendor: 'vendorName',
  vendor_name: 'vendorName',
  invoicenumber: 'invoiceNumber',
  invoice_number: 'invoiceNumber',
  invoicedate: 'invoiceDate',
  invoice_date: 'invoiceDate',
  date: 'invoiceDate',
  totalamount: 'totalAmount',
  total: 'totalAmount',
  total_amount: 'totalAmount',
};

const BOX_MAP_KEYS = [
  'boundingBoxes',
  'fieldBoundingBoxes',
  'field_bounding_boxes',
  '_bboxes',
  'bboxes',
  'coordinates',
  'boxes',
] as const;

export const LOW_CONFIDENCE = 0.8;
export const CONF_HIGH = 0.85;
export const CONF_MEDIUM = 0.75;
/** Inclusive millinormalised Stark overlay range. */
export const OVERLAY_COORD_MIN = 0;
export const OVERLAY_COORD_MAX = 1000;

export function clampOverlayCoord(n: number): number {
  return Math.min(Math.max(n, OVERLAY_COORD_MIN), OVERLAY_COORD_MAX);
}

function clampMilliRect(rect: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const x = clampOverlayCoord(rect.x);
  const y = clampOverlayCoord(rect.y);
  const right = clampOverlayCoord(rect.x + rect.width);
  const bottom = clampOverlayCoord(rect.y + rect.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normaliseConfidence(raw: number): number {
  return raw > 1 ? raw / 100 : raw;
}

function fieldConfidence(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return normaliseConfidence(value);
  if (!value || typeof value !== 'object') return undefined;
  const rec = value as Record<string, unknown>;
  const n = asNumber(rec.confidence ?? rec.score);
  return n === null ? undefined : normaliseConfidence(n);
}

function fieldValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value !== 'object') return undefined;
  const rec = value as Record<string, unknown>;
  const inner = rec.value ?? rec.text ?? rec.raw;
  if (inner === null || inner === undefined) return undefined;
  if (typeof inner === 'string' || typeof inner === 'number') return String(inner);
  return undefined;
}

function milliHint(rec: Record<string, unknown>): boolean {
  const space = rec.coordinateSpace ?? rec.bboxSpace ?? rec.coordSpace ?? rec.normalizedTo;
  return space === 1000 || space === '1000' || space === 'milli' || space === 'normalized_1000';
}

function percentHint(rec: Record<string, unknown>): boolean {
  const space = rec.coordinateSpace ?? rec.bboxSpace ?? rec.coordSpace;
  return space === 100 || space === '100' || space === 'percent';
}

function clampRatio(rect: {
  x: number;
  y: number;
  width: number;
  height: number;
}): { x: number; y: number; width: number; height: number } | null {
  const x = Math.min(Math.max(rect.x, 0), 1);
  const y = Math.min(Math.max(rect.y, 0), 1);
  const width = Math.min(Math.max(rect.width, 0), 1 - x);
  const height = Math.min(Math.max(rect.height, 0), 1 - y);
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function scaleToRatio(
  rectIn: { x: number; y: number; width: number; height: number },
  preferMilli: boolean,
  preferPercent: boolean,
): { x: number; y: number; width: number; height: number; unit: OverlayUnit } | null {
  let rect = rectIn;
  const maxEdge = Math.max(rect.x + rect.width, rect.y + rect.height, rect.x, rect.y);
  let divisor = 1;
  let unit: OverlayUnit = 'ratio';
  if (preferPercent || (maxEdge > 1 && maxEdge <= 100 && !preferMilli)) {
    divisor = 100;
  } else if (preferMilli || (maxEdge > 1 && maxEdge <= OVERLAY_COORD_MAX)) {
    divisor = OVERLAY_COORD_MAX;
    rect = clampMilliRect(rect);
  } else if (maxEdge > OVERLAY_COORD_MAX) {
    return { ...rect, unit: 'px' };
  }
  const ratio = clampRatio({
    x: rect.x / divisor,
    y: rect.y / divisor,
    width: rect.width / divisor,
    height: rect.height / divisor,
  });
  if (!ratio) return null;
  return { ...ratio, unit };
}

function fromYminXminYmaxXmax(
  ymin: number,
  xmin: number,
  ymax: number,
  xmax: number,
): { x: number; y: number; width: number; height: number } | null {
  const width = xmax - xmin;
  const height = ymax - ymin;
  if (width <= 0 || height <= 0) return null;
  return { x: xmin, y: ymin, width, height };
}

function parseRect(raw: unknown): { x: number; y: number; width: number; height: number } | null {
  if (Array.isArray(raw) && raw.length >= 4) {
    const ymin = asNumber(raw[0]);
    const xmin = asNumber(raw[1]);
    const ymax = asNumber(raw[2]);
    const xmax = asNumber(raw[3]);
    if (ymin === null || xmin === null || ymax === null || xmax === null) return null;
    return fromYminXminYmaxXmax(ymin, xmin, ymax, xmax);
  }
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const ymin = asNumber(rec.ymin ?? rec.y_min);
  const xmin = asNumber(rec.xmin ?? rec.x_min);
  const ymax = asNumber(rec.ymax ?? rec.y_max);
  const xmax = asNumber(rec.xmax ?? rec.x_max);
  if (ymin !== null && xmin !== null && ymax !== null && xmax !== null) {
    return fromYminXminYmaxXmax(ymin, xmin, ymax, xmax);
  }
  const x = asNumber(rec.x ?? rec.left);
  const y = asNumber(rec.y ?? rec.top);
  let width = asNumber(rec.width ?? rec.w);
  let height = asNumber(rec.height ?? rec.h);
  const right = asNumber(rec.right);
  const bottom = asNumber(rec.bottom);
  if (width === null && right !== null && x !== null) width = right - x;
  if (height === null && bottom !== null && y !== null) height = bottom - y;
  if (x === null || y === null || width === null || height === null) return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function pushBox(
  field: OverlayField,
  rect: { x: number; y: number; width: number; height: number },
  source: unknown,
  preferMilli: boolean,
  preferPercent: boolean,
  into: OverlayBox[],
): void {
  const scaled = scaleToRatio(rect, preferMilli, preferPercent);
  if (!scaled) return;
  into.push({
    field,
    x: scaled.x,
    y: scaled.y,
    width: scaled.width,
    height: scaled.height,
    unit: scaled.unit,
    confidence: fieldConfidence(source),
    value: fieldValue(source),
  });
}

function fromFieldObject(
  field: OverlayField,
  value: unknown,
  into: OverlayBox[],
  preferMilli: boolean,
  preferPercent: boolean,
): void {
  if (!value || typeof value !== 'object') return;
  const rec = value as Record<string, unknown>;
  const rect = parseRect(
    rec.boundingBox ?? rec.bbox ?? rec.box ?? rec.region ?? rec.coordinates ?? rec._bbox,
  );
  if (!rect) return;
  pushBox(field, rect, value, preferMilli || milliHint(rec), preferPercent || percentHint(rec), into);
}

function fromMap(
  map: unknown,
  into: OverlayBox[],
  preferMilli: boolean,
  preferPercent: boolean,
): void {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return;
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    const field = FIELD_KEYS[key.replace(/[\s-]/g, '').toLowerCase()];
    if (!field) continue;
    const rect = parseRect(value);
    if (rect) {
      pushBox(field, rect, value, preferMilli, preferPercent, into);
      continue;
    }
    fromFieldObject(field, value, into, preferMilli, preferPercent);
  }
}

/**
 * Read Stark coordinates from raw extracted JSON (Zod strips unknown keys).
 * Does not invent fallback zones for PDF_TEXT / XLSX / CSV.
 */
export function parseStarkOverlayBoxes(rawExtracted: unknown): OverlayBox[] {
  let value: unknown = rawExtracted;
  for (let i = 0; i < 2; i += 1) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        return [];
      }
    }
  }
  if (!value || typeof value !== 'object') return [];
  const rec = value as Record<string, unknown>;
  const preferMilli = milliHint(rec);
  const preferPercent = percentHint(rec);
  const boxes: OverlayBox[] = [];
  for (const key of BOX_MAP_KEYS) {
    fromMap(rec[key], boxes, preferMilli, preferPercent);
  }
  fromFieldObject('vendorName', rec.vendorName, boxes, preferMilli, preferPercent);
  fromFieldObject('invoiceNumber', rec.invoiceNumber, boxes, preferMilli, preferPercent);
  fromFieldObject('invoiceDate', rec.invoiceDate, boxes, preferMilli, preferPercent);
  fromFieldObject('totalAmount', rec.totalAmount, boxes, preferMilli, preferPercent);
  const seen = new Set<OverlayField>();
  return boxes.filter((box) => {
    if (seen.has(box.field)) return false;
    seen.add(box.field);
    return true;
  });
}

export const OVERLAY_LABEL: Record<OverlayField, string> = {
  vendorName: 'Vendor',
  invoiceNumber: 'Invoice no.',
  invoiceDate: 'Date',
  totalAmount: 'Total',
};

export function confidenceBand(confidence: number | undefined): 'high' | 'medium' | 'low' | 'unknown' {
  if (typeof confidence !== 'number') return 'unknown';
  if (confidence >= CONF_HIGH) return 'high';
  if (confidence >= CONF_MEDIUM) return 'medium';
  return 'low';
}

export function confidenceColor(confidence: number | undefined): string {
  const band = confidenceBand(confidence);
  if (band === 'high') return '#52c41a';
  if (band === 'medium') return '#13c2c2';
  if (band === 'low') return '#fa8c16';
  return '#1677ff';
}

export function confidencePercent(confidence: number | undefined): string | null {
  if (typeof confidence !== 'number') return null;
  return `${Math.round(confidence * 100)}%`;
}
