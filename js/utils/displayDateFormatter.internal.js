/* Private Display-Only Date Formatter (Track 1 Revision 16 F1 Boundary) */

const UI_SUMMARY_FORMATTER = Symbol('UI_SUMMARY_FORMATTER');
const PDF_DISPLAY_RENDERER = Symbol('PDF_DISPLAY_RENDERER');
const STRICT_UTC_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function createDtoError(message) {
  const err = new Error(`ERR_INVALID_DISPLAY_DATE_DTO: ${message}`);
  err.code = 'ERR_INVALID_DISPLAY_DATE_DTO';
  return err;
}

function parseDisplayDateDto(input) {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw createDtoError('Expected plain Object.prototype JSON object.');
  }

  const ds = Object.getOwnPropertyDescriptors(input);
  const allowed = ['__immutableType', 'iso', 'epochMs'];
  const keys = Reflect.ownKeys(ds);
  if (keys.length !== 3 || keys.some((k) => typeof k !== 'string' || !allowed.includes(k))) {
    throw createDtoError('Exact 3 enumerable string keys required; symbols and extra keys forbidden.');
  }

  for (const k of allowed) {
    const d = ds[k];
    if (!d || !Object.prototype.hasOwnProperty.call(d, 'value') || d.get || d.set || !d.enumerable) {
      throw createDtoError('Accessor, symbol, or non-enumerable descriptors are forbidden.');
    }
  }

  const { __immutableType, iso, epochMs } = input;
  if (
    __immutableType !== 'Date' ||
    typeof epochMs !== 'number' ||
    !Number.isSafeInteger(epochMs) ||
    Math.abs(epochMs) > 8.64e15 ||
    typeof iso !== 'string' ||
    !STRICT_UTC_ISO_REGEX.test(iso)
  ) {
    throw createDtoError('Invalid type, out-of-range epochMs, or malformed UTC ISO string.');
  }

  const parsed = new Date(epochMs);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== iso) {
    throw createDtoError('epochMs and iso do not represent the same UTC instant.');
  }

  return Object.freeze({ iso, epochMs });
}

function toDetachedDisplayDate(dto, consumer) {
  if (consumer !== UI_SUMMARY_FORMATTER && consumer !== PDF_DISPLAY_RENDERER) {
    const err = new Error('ERR_FORBIDDEN_DATE_CONVERSION_BOUNDARY: Unapproved display consumer sentinel.');
    err.code = 'ERR_FORBIDDEN_DATE_CONVERSION_BOUNDARY';
    throw err;
  }
  const validated = parseDisplayDateDto(dto);
  return new Date(validated.epochMs);
}

export function formatUiDate(dto, locale = 'en-IN') {
  const displayDate = toDetachedDisplayDate(dto, UI_SUMMARY_FORMATTER);
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(displayDate);
}

export function formatPdfDate(dto, locale = 'en-IN') {
  const displayDate = toDetachedDisplayDate(dto, PDF_DISPLAY_RENDERER);
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(displayDate);
}
