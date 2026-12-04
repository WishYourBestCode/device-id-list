(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DeviceParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAC_SOURCE = '(?:[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}|[0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2}){5}|[0-9A-Fa-f]{4}(?:\\.[0-9A-Fa-f]{4}){2}|[0-9A-Fa-f]{12})';
  const MAC_EXACT = new RegExp('^(?:' + MAC_SOURCE + ')$');
  const EMPTY_SERIAL = /^(?:none|n\/?a|not (?:available|applicable|specified)|unknown|default string|system serial number|to be filled by o\.?e\.?m\.?)$/i;
  const HEADER_NAMES = new Set(['serialnumber', 'serialnumbers', 'serial', 'serials', 'serialno', 'sn', 'servicetag', 'mac', 'macs', 'macaddress', 'macaddresses', 'physicaladdress', 'physicaladdresses', 'device', 'devicename', 'computer', 'computername', 'hostname']);

  function normalizedKey(value) {
    return String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function fieldKind(value) {
    const key = normalizedKey(value);
    if (/^(?:serial(?:number|numbers|no|s)?|sn|servicetag)$/.test(key)) return 'serial';
    if (/^(?:(?:wifi|wlan|lan|ethernet|bluetooth))?(?:mac(?:address|addresses|addr|s)?|physicaladdress(?:es)?)$/.test(key)) return 'mac';
    if (/^(?:device(?:name)?|computer(?:name)?|hostname)$/.test(key)) return 'device';
    return '';
  }

  function cleanValue(value) {
    return String(value == null ? '' : value).replace(/\u0000/g, '').trim();
  }

  function unquote(value) {
    const cleaned = cleanValue(value);
    if (cleaned.length > 1 && ((cleaned[0] === '"' && cleaned.at(-1) === '"') || (cleaned[0] === "'" && cleaned.at(-1) === "'"))) return cleaned.slice(1, -1).trim();
    return cleaned;
  }

  function normalizeMac(value) {
    const text = cleanValue(value);
    if (!MAC_EXACT.test(text)) return '';
    const digits = text.replace(/[:.\-]/g, '').toUpperCase();
    if (digits === '000000000000' || digits === 'FFFFFFFFFFFF') return '';
    return digits.match(/.{2}/g).join(':');
  }

  function extractMacs(value) {
    const text = String(value == null ? '' : value);
    const expression = new RegExp(MAC_SOURCE, 'g');
    const found = [];
    let match;
    while ((match = expression.exec(text))) {
      const before = text[match.index - 1] || '';
      const after = text[match.index + match[0].length] || '';
      if (/[a-z0-9]/i.test(before) || /[a-z0-9]/i.test(after)) { expression.lastIndex = match.index + 1; continue; }
      // Do not take a six-pair substring out of IPv6, a longer hardware ID,
      // a GUID, or an invalid mixed-separator address.
      if (/[:\-]/.test(after) || (after === '.' && /[a-f0-9]/i.test(text[match.index + match[0].length + 1] || ''))) { expression.lastIndex = match.index + 1; continue; }
      if (/[:.\-]/.test(before)) {
        const prefix = text.slice(Math.max(0, match.index - 80), match.index);
        if (!/(?:\bmac(?:\s*address)?|\bphysical\s*address|\bether)\s*[:=]\s*$/i.test(prefix)) { expression.lastIndex = match.index + 1; continue; }
      }
      const mac = normalizeMac(match[0]);
      if (mac && !found.includes(mac)) found.push(mac);
    }
    return found;
  }

  function isSerial(value) {
    const text = unquote(value);
    return Boolean(text && !EMPTY_SERIAL.test(text) && !/^[-=_\s]+$/.test(text));
  }

  function serialCandidate(value) {
    const text = unquote(value);
    if (!isSerial(text) || HEADER_NAMES.has(normalizedKey(text))) return '';
    if (!/^[a-z0-9][a-z0-9._\/-]{0,127}$/i.test(text)) return '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text) || (normalizeMac(text) && !/^[a-f0-9]{12}$/i.test(text))) return '';
    return text;
  }

  function cleanRecord(value) {
    const record = value || {};
    const rawMacs = Array.isArray(record.macs) ? record.macs : [record.macs || ''];
    return {
      device: cleanValue(record.device),
      serial: cleanValue(record.serial),
      macs: [...new Set(rawMacs.map(normalizeMac).filter(Boolean))]
    };
  }

  function dedupeRecords(records) {
    const seen = new Set();
    return (Array.isArray(records) ? records : []).map(cleanRecord).filter(record => {
      if (!record.serial && !record.macs.length) return false;
      const key = JSON.stringify([record.device, record.serial, [...record.macs].sort()]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function parseDelimited(text, delimiter) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (character === '"') {
        if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
        else if (quoted || !cell.trim()) quoted = !quoted;
        else cell += character;
      } else if (!quoted && character === delimiter) {
        row.push(cell); cell = '';
      } else if (!quoted && character === '\n') {
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += character;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return { rows, unclosedQuote: quoted };
  }

  function filterMode(records, mode) {
    return records.map(cleanRecord).map(record => ({
      device: record.device,
      serial: mode === 'mac' ? '' : record.serial,
      macs: mode === 'serial' ? [] : record.macs
    })).filter(record => record.serial || record.macs.length);
  }

  function parseInput(value, options) {
    const mode = ['both', 'mac', 'serial'].includes(options && options.mode) ? options.mode : 'both';
    const text = String(value == null ? '' : value).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    const records = [];
    const warningSet = new Set();
    let ignoredLines = 0;
    const warn = message => warningSet.add(message);
    const finish = () => ({ records: filterMode(records, mode), warnings: [...warningSet], ignoredLines });
    if (!text) return finish();

    function readKnownObject(object, rowLabel) {
      if (!object || typeof object !== 'object' || Array.isArray(object)) {
        ignoredLines++;
        warn('Some rows were not device records and were skipped.');
        return;
      }
      const record = { device: '', serial: '', macs: [] };
      for (const [key, raw] of Object.entries(object)) {
        const kind = fieldKind(key);
        if (kind === 'device' && raw != null) record.device = cleanValue(raw);
        if (kind === 'serial' && raw != null && isSerial(raw)) record.serial = cleanValue(raw);
        if (kind === 'mac' && raw != null) {
          const values = Array.isArray(raw) ? raw : [raw];
          for (const item of values) {
            const macs = extractMacs(item);
            if (cleanValue(item) && !macs.length) warn(rowLabel + ': a MAC value was not valid and was skipped.');
            record.macs.push(...macs);
          }
        }
      }
      record.macs = [...new Set(record.macs)];
      if (record.serial || record.macs.length) records.push(record);
      else ignoredLines++;
    }

    if (/^[\[{]/.test(text)) {
      let data;
      try { data = JSON.parse(text); }
      catch (_) {
        warn('This looks like JSON, but it is incomplete or invalid. Correct it before adding the records.');
        ignoredLines = text.split('\n').filter(line => line.trim()).length;
        return finish();
      }
      const objects = Array.isArray(data) ? data : [data];
      objects.forEach((object, index) => readKnownObject(object, 'Row ' + (index + 1)));
      if (!records.length) warn('No recognized Serial, MAC, or Device fields were found in the JSON.');
      return finish();
    }

    const firstLine = text.split('\n')[0];
    const delimiter = firstLine.includes('\t') ? '\t' : firstLine.includes(',') ? ',' : firstLine.includes(';') ? ';' : '\t';
    const parsedTable = parseDelimited(text, delimiter);
    const headings = (parsedTable.rows[0] || []).map(fieldKind);
    const isSingleColumn = (parsedTable.rows[0] || []).length === 1;
    const hasSectionHeading = isSingleColumn && parsedTable.rows.slice(1).some(row => row.length === 1 && fieldKind(row[0]) && fieldKind(row[0]) !== headings[0]);
    const isTable = headings.some(kind => kind === 'serial' || kind === 'mac') && !(isSingleColumn && (/[:=#]\s*$/.test(firstLine) || hasSectionHeading));
    if (isTable) {
      if (parsedTable.unclosedQuote) {
        warn('A quoted table value is incomplete. Close the quotation mark before adding these records.');
        ignoredLines = parsedTable.rows.length - 1;
        return finish();
      }
      parsedTable.rows.slice(1).forEach((cells, index) => {
        if (cells.every(cell => !cell.trim() || /^[-=]+$/.test(cell.trim()))) return;
        const object = {};
        cells.forEach((cell, column) => {
          const kind = headings[column];
          if (kind === 'mac') object.MAC = (object.MAC || []).concat(cell);
          else if (kind) object[kind] = unquote(cell);
        });
        readKnownObject(object, 'Row ' + (index + 2));
        if (cells.length > headings.length) warn('Some table rows have extra columns. Only columns with a recognized header were read.');
      });
      return finish();
    }

    const labelSource = '(?:serial\\s*(?:numbers?|no\\.?)?|serialnumber|s\\s*\\/\\s*n|s\\.?n\\.?|service\\s*tag|(?:(?:wi-?fi|wlan|ethernet|lan|bluetooth)\\s+)?mac(?:\\s*(?:addresses?|addr))?|physical\\s*addresses?|computer\\s*name|host\\s*name|device(?:\\s*name)?|model|part\\s*(?:number|no\\.?)|product\\s*name|sku|asset\\s*tag|firmware|status)';
    const labels = new RegExp('(^|[\\s,;|])(' + labelSource + ')(?:[\\s.]*[:=#]\\s*|\\s+|$)', 'gi');
    let current = { device: '', serial: '', macs: [] };
    let pending = '';
    let separateLists = false;
    let previousLineSerialOnly = false;
    const flush = () => {
      if (current.serial || current.macs.length) records.push(cleanRecord(current));
      current = { device: '', serial: '', macs: [] };
    };
    const lines = text.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flush(); pending = ''; separateLists = false; previousLineSerialOnly = false;
        continue;
      }
      if (/^[-=_\s]+$/.test(trimmed)) continue;
      labels.lastIndex = 0;
      const matches = [...line.matchAll(labels)];
      const fields = matches.map((match, index) => ({
        kind: fieldKind(match[2]),
        value: unquote(line.slice(match.index + match[0].length, index + 1 < matches.length ? matches[index + 1].index : line.length).replace(/[\s,;|]+$/, ''))
      }));
      const knownFields = fields.filter(field => field.kind);
      if (knownFields.length) {
        pending = '';
        const hasSerial = knownFields.some(field => field.kind === 'serial' && field.value);
        const hasMac = knownFields.some(field => field.kind === 'mac' && field.value);
        const hasDevice = knownFields.some(field => field.kind === 'device' && field.value);
        const pairedLine = hasSerial && hasMac;
        if (pairedLine && (current.serial || current.macs.length)) flush();
        if (pairedLine) separateLists = false;
        if (!pairedLine && !hasDevice && !current.device && !current.serial && current.macs.length > 1 && knownFields.some(field => field.kind === 'serial')) {
          flush(); separateLists = true;
          warn('Separate lists were detected. Their serial numbers and MAC addresses were kept unpaired; use one device per block to pair them.');
        }
        if (hasSerial && !hasMac && !hasDevice && previousLineSerialOnly) {
          separateLists = true;
          warn('Separate lists were detected. Their serial numbers and MAC addresses were kept unpaired; use one device per block to pair them.');
          if (current.serial && current.macs.length && !current.device) {
            records.push({ device: '', serial: '', macs: [...current.macs] });
            current.macs = [];
          }
        }
        for (const field of knownFields) {
          if (!field.value) {
            if ((field.kind === 'serial' && current.serial) || (field.kind === 'device' && current.device) || (field.kind === 'mac' && separateLists && current.serial)) flush();
            pending = field.kind;
            continue;
          }
          pending = '';
          if (field.kind === 'device') {
            if (current.device) flush();
            current.device = field.value;
            separateLists = false;
          } else if (field.kind === 'serial') {
            if (current.serial || (separateLists && current.macs.length)) flush();
            if (isSerial(field.value)) current.serial = field.value;
            else warn('An empty or placeholder serial number was skipped.');
          } else if (field.kind === 'mac') {
            if (separateLists && current.serial && !pairedLine) flush();
            const macs = extractMacs(field.value);
            if (!macs.length) warn('A labelled MAC address was not valid and was skipped. Check its 12 hexadecimal digits.');
            current.macs.push(...macs);
          }
        }
        previousLineSerialOnly = hasSerial && !hasMac && !hasDevice;
        continue;
      }

      if (fields.length) { ignoredLines++; continue; }
      const macs = extractMacs(trimmed);
      if (macs.length) {
        // A MAC-shaped value under an explicit serial header is a serial, not
        // a network address. The label is stronger evidence than its shape.
        if (pending === 'serial' || (mode === 'serial' && /^[a-f0-9]{12}$/i.test(trimmed))) {
          if (pending === 'serial') {
            if (current.serial) {
              flush(); separateLists = true;
              warn('Separate lists were detected. Their serial numbers and MAC addresses were kept unpaired; use one device per block to pair them.');
            }
            current.serial = unquote(trimmed);
          } else {
            flush(); records.push({ device: '', serial: unquote(trimmed), macs: [] });
          }
        } else {
          if (separateLists && current.serial) flush();
          current.macs.push(...macs);
        }
        previousLineSerialOnly = false;
        continue;
      }
      if (pending === 'device') {
        if (current.device) flush();
        current.device = unquote(trimmed); pending = '';
        continue;
      }
      const serial = serialCandidate(trimmed);
      if (serial && (mode === 'serial' || pending === 'serial')) {
        if (pending === 'serial') {
          if (current.serial) {
            flush(); separateLists = true;
            warn('Separate lists were detected. Their serial numbers and MAC addresses were kept unpaired; use one device per block to pair them.');
          }
          current.serial = serial;
        } else {
          flush(); records.push({ device: '', serial, macs: [] });
        }
        previousLineSerialOnly = true;
        continue;
      }
      ignoredLines++;
      previousLineSerialOnly = false;
    }
    flush();
    if (ignoredLines) warn(ignoredLines + ' unrecognized ' + (ignoredLines === 1 ? 'line was' : 'lines were') + ' skipped. Use a Serial label, a table header, or Serial only mode for unlabelled serial numbers.');
    return finish();
  }

  function formatRecords(values, options) {
    const settings = Object.assign({ fields: 'both', format: 'tsv', headers: true, macStyle: 'colon', unique: true }, options || {});
    const records = settings.unique ? dedupeRecords(values) : (Array.isArray(values) ? values : []).map(cleanRecord);
    const rows = [];
    const seen = new Set();
    const styleMac = mac => settings.macStyle === 'hyphen' ? mac.replace(/:/g, '-') : settings.macStyle === 'plain' ? mac.replace(/:/g, '') : mac;
    const append = row => {
      const key = JSON.stringify(row);
      if (settings.unique && seen.has(key)) return;
      seen.add(key); rows.push(row);
    };
    for (const record of records) {
      if (settings.fields === 'serial') {
        if (record.serial) append([record.serial]);
      } else if (settings.fields === 'mac') {
        record.macs.forEach(mac => append([styleMac(mac)]));
      } else {
        if (!record.serial && !record.macs.length) continue;
        (record.macs.length ? record.macs : ['']).forEach(mac => append([record.device, record.serial, styleMac(mac)]));
      }
    }
    if (!rows.length) return '';
    if (settings.headers) rows.unshift(settings.fields === 'mac' ? ['MAC Address'] : settings.fields === 'serial' ? ['Serial Number'] : ['Device', 'Serial Number', 'MAC Address']);
    const delimiter = settings.format === 'csv' ? ',' : settings.format === 'text' ? ' | ' : '\t';
    const safeCell = value => {
      let cell = cleanValue(value);
      // Spreadsheet programs can execute formulas when users paste or open
      // CSV/TSV. Keep all source fields as inert values in every output mode.
      if (/^\s*[=+\-@]/.test(cell)) cell = "'" + cell;
      if (settings.format === 'text') return cell.replace(/[\r\n\t]+/g, ' ');
      if (cell.includes(delimiter) || /["\r\n]/.test(cell)) return '"' + cell.replace(/"/g, '""') + '"';
      return cell;
    };
    return rows.map(row => row.map(safeCell).join(delimiter)).join('\n');
  }

  return { normalizeMac, extractMacs, parseInput, dedupeRecords, formatRecords };
});
