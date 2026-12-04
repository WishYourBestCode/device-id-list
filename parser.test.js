'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMac, extractMacs, parseInput, dedupeRecords, formatRecords } = require('./parser.js');

const A = '02:11:22:33:44:55';
const B = '02:11:22:33:44:66';
const record = (serial = '', macs = [], device = '') => ({ device, serial, macs });

test('normalizes full MAC forms and rejects invalid or incomplete values', () => {
  for (const value of ['02:11:22:33:44:55', '02-11-22-33-44-55', '0211.2233.4455', '021122334455']) assert.equal(normalizeMac(value), A);
  assert.equal(normalizeMac('a2:b3:c4:d5:e6:f7'), 'A2:B3:C4:D5:E6:F7');
  for (const value of ['00:00:00:00:00:00', 'FF-FF-FF-FF-FF-FF', '02:11-22:33:44:55', '02:11:22:33:44', '1021122334455', '02:11:22:33:44:5Z', '192.0.2.10']) assert.equal(normalizeMac(value), '');
});

test('does not extract partial addresses, IPv6 segments or longer identifiers', () => {
  for (const value of ['aa:bb:cc:dd:ee:ff:11:22', '2001:db8:aa:bb:cc:dd:ee:ff', 'x021122334455x', '0021122334455', '02-11-22-33-44-55-66', '02:11-22:33:44:55']) assert.deepEqual(extractMacs(value), [], value);
  assert.deepEqual(extractMacs('MAC:02:11:22:33:44:55 and physical address: 02-11-22-33-44-66'), [A, B]);
  assert.deepEqual(extractMacs('02:11:22:33:44:55 0211.2233.4455'), [A]);
  assert.deepEqual(extractMacs('Its address is 02:11:22:33:44:55.'), [A]);
});

test('pairs labelled device blocks and preserves serial spelling and leading zeros', () => {
  const result = parseInput('Device: LAPTOP-01\nSerial Number: 000aBc12\nMAC: 02-11-22-33-44-55\nWi-Fi MAC: 02:11:22:33:44:66\n\nHostname: LAPTOP-02\nS/N: XyZ-009');
  assert.deepEqual(result.records, [record('000aBc12', [A, B], 'LAPTOP-01'), record('XyZ-009', [], 'LAPTOP-02')]);
  assert.deepEqual(result.warnings, []);
});

test('serial labels take precedence over values shaped like MAC addresses', () => {
  assert.deepEqual(parseInput('Serial: 021122334455').records, [record('021122334455')]);
  assert.deepEqual(parseInput('SerialNumber\n------------\n021122334455').records, [record('021122334455')]);
  assert.deepEqual(parseInput('021122334455', { mode: 'serial' }).records, [record('021122334455')]);
  assert.deepEqual(parseInput('021122334455', { mode: 'mac' }).records, [record('', [A])]);
});

test('reads OCR labels followed by their value on the next line', () => {
  assert.deepEqual(parseInput('S/N:\nABC123\nMAC:\n02:11:22:33:44:55').records, [record('ABC123', [A])]);
  assert.deepEqual(parseInput('Device:\nPC-01\nSerial Number:\n00123\nMAC Address:\n02:11:22:33:44:55').records, [record('00123', [A], 'PC-01')]);
  assert.deepEqual(parseInput('S/N:\n021122334466\nMAC:\n02:11:22:33:44:55').records, [record('021122334466', [A])]);
});

test('reads same-line IDs in either order without carrying MACs into the prior device', () => {
  assert.deepEqual(parseInput('Serial: A1 MAC: 02:11:22:33:44:55\nSerial: B2 MAC: 02:11:22:33:44:66').records, [record('A1', [A]), record('B2', [B])]);
  assert.deepEqual(parseInput('MAC: 02:11:22:33:44:55 Serial: A1\nMAC: 02:11:22:33:44:66 Serial: B2').records, [record('A1', [A]), record('B2', [B])]);
});

test('starts another device when a serial or hostname is repeated', () => {
  assert.deepEqual(parseInput('Serial: A1\nMAC: 02:11:22:33:44:55\nSerial: B2\nMAC: 02:11:22:33:44:66').records, [record('A1', [A]), record('B2', [B])]);
  assert.deepEqual(parseInput('Device: ONE\nMAC: 02:11:22:33:44:55\nDevice: TWO\nMAC: 02:11:22:33:44:66').records, [record('', [A], 'ONE'), record('', [B], 'TWO')]);
});

test('reads ipconfig physical-address padding while ignoring network metadata', () => {
  const result = parseInput('Host Name . . . . . . . . . . . . : PC-01\nIPv4 Address. . . . . . . . . . . : 192.0.2.10\nPhysical Address. . . . . . . . . : 02-11-22-33-44-55\nPhysical Address. . . . . . . . . : 02-11-22-33-44-66');
  assert.deepEqual(result.records, [record('', [A, B], 'PC-01')]);
  assert.equal(result.ignoredLines, 1);
});

test('does not invent pairs from separate serial and MAC lists', () => {
  const result = parseInput('Serial: A1\nSerial: B2\nMAC: 02:11:22:33:44:55\nMAC: 02:11:22:33:44:66');
  assert.deepEqual(result.records, [record('A1'), record('B2'), record('', [A, B])]);
  assert.ok(result.warnings.some(warning => warning.includes('kept unpaired')));
  const columns = parseInput('Serial Numbers:\nA1\nB2\n\nMAC Addresses:\n02:11:22:33:44:55\n02:11:22:33:44:66');
  assert.deepEqual(columns.records, [record('A1'), record('B2'), record('', [A, B])]);
  const reverse = parseInput('MAC: 02:11:22:33:44:55\nMAC: 02:11:22:33:44:66\nSerial: A1\nSerial: B2');
  assert.deepEqual(reverse.records, [record('', [A, B]), record('A1'), record('B2')]);
  const oneMac = parseInput('MAC: 02:11:22:33:44:55\nSerial: A1\nSerial: B2');
  assert.deepEqual(oneMac.records, [record('', [A]), record('A1'), record('B2')]);
});

test('unlabelled serials require serial-only mode and unsupported lines are reported', () => {
  const ambiguous = parseInput('ABC123\nAnother line of prose\n192.0.2.10');
  assert.deepEqual(ambiguous.records, []);
  assert.equal(ambiguous.ignoredLines, 3);
  assert.ok(ambiguous.warnings.length);
  assert.deepEqual(parseInput('000123\nAbC-456', { mode: 'serial' }).records, [record('000123'), record('AbC-456')]);
  assert.deepEqual(parseInput('Serial: ABC123\nMAC: 02:11:22:33:44:55', { mode: 'mac' }).records, [record('', [A])]);
});

test('reads CSV/TSV with quoted device names, extra columns, and multiple MAC columns', () => {
  const csv = 'Device,Serial Number,MAC Address,Model\n"Office, west",0000123,02-11-22-33-44-55,Example\n"Lab ""A""",S2,0211.2233.4466,Example';
  assert.deepEqual(parseInput(csv).records, [record('0000123', [A], 'Office, west'), record('S2', [B], 'Lab "A"')]);
  const tsv = 'ComputerName\tSerial\tEthernet MAC\tWi-Fi MAC\nPC-01\tABC\t02:11:22:33:44:55\t02:11:22:33:44:66';
  assert.deepEqual(parseInput(tsv).records, [record('ABC', [A, B], 'PC-01')]);
  assert.equal(parseInput('Serial,MAC\n"unfinished,02:11:22:33:44:55').records.length, 0);
});

test('reads PowerShell JSON records and MAC arrays without guessing missing fields', () => {
  const json = JSON.stringify([{ Device: 'PC-01', Serial: '00123', MAC: ['02-11-22-33-44-55', '0211.2233.4466'] }, { ComputerName: 'PC-02', SerialNumber: 'ABCDEF123456' }]);
  assert.deepEqual(parseInput(json).records, [record('00123', [A, B], 'PC-01'), record('ABCDEF123456', [], 'PC-02')]);
  assert.deepEqual(parseInput('{"Serial":"00123","MAC":"02:11:22:33:44:55"}').records, [record('00123', [A])]);
  assert.equal(parseInput('{"Serial":').records.length, 0);
  assert.ok(parseInput('{"Serial":').warnings.length);
});

test('reports invalid MACs and skips placeholder serials', () => {
  const result = parseInput('Serial: To Be Filled By O.E.M.\nMAC: 02:11:22:33:44:ZZ');
  assert.deepEqual(result.records, []);
  assert.equal(result.warnings.length, 2);
});

test('deduplication removes only exact records and retains different IDs or labels', () => {
  const records = [record('SN1', [A, B], 'PC'), record('SN1', [B, A], 'PC'), record('SN1', [A], 'PC'), record('SN1', [A, B], 'PC2'), record('sn1', [A, B], 'PC')];
  assert.equal(dedupeRecords(records).length, 4);
});

test('combined export repeats serial for each adapter and keeps blank fields', () => {
  const rows = [record('000123', [A, B], 'PC'), record('S2'), record('', [A])];
  assert.equal(formatRecords(rows), 'Device\tSerial Number\tMAC Address\nPC\t000123\t02:11:22:33:44:55\nPC\t000123\t02:11:22:33:44:66\n\tS2\t\n\t\t02:11:22:33:44:55');
  assert.equal(formatRecords(rows, { fields: 'serial', headers: false }), '000123\nS2');
  assert.equal(formatRecords(rows, { fields: 'mac', headers: false, macStyle: 'plain' }), '021122334455\n021122334466');
});

test('escapes spreadsheet formulas, delimiters, quotes, and line breaks', () => {
  const dangerous = record('=1+1', [A], ' +SUM(1,2)');
  assert.equal(formatRecords([dangerous], { format: 'csv', headers: false }), '"\'+SUM(1,2)",\'=1+1,02:11:22:33:44:55');
  const quoted = record('A"B', [], 'Room, west\nAnnex');
  assert.equal(formatRecords([quoted], { format: 'csv', headers: false }), '"Room, west\nAnnex","A""B",');
  const cells = formatRecords([record('@SUM(A1:A2)', [], 'PC\tWest')], { headers: false });
  assert.equal(cells, '"PC\tWest"\t\'@SUM(A1:A2)\t');
});

test('separate output is unique by value and can deliberately retain duplicates', () => {
  const records = [record('SN', [A]), record('SN', [A], 'Other')];
  assert.equal(formatRecords(records, { fields: 'serial', headers: false }), 'SN');
  assert.equal(formatRecords(records, { fields: 'serial', headers: false, unique: false }), 'SN\nSN');
  assert.equal(formatRecords(records, { fields: 'mac', headers: false, macStyle: 'hyphen' }), '02-11-22-33-44-55');
  assert.equal(formatRecords([], { headers: true }), '');
});
