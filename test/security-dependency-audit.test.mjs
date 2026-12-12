/**
 * Production dependency gate for the GitHub bridge.
 *
 * exceljs 4.4.0 still declares unzipper ^0.10.11. That range cannot reach
 * unzipper 0.12.5, which is the first release that rejects a Zip Slip path
 * whose name only shares a prefix with the destination (GHSA-2756-j7rr-9464).
 * npm's suggested repair is a downgrade of exceljs to 1.7.0. This file proves
 * the forward pin instead: the lockfile installs the patched libraries, a
 * hostile archive stays inside its folder, and a spreadsheet still becomes notes.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { importExcelXlsx } from '../lib/importers/excel-xlsx.mjs';

const require = createRequire(import.meta.url);
const unzipper = require('unzipper');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} lockPath
 * @returns {Array<{ name: string, version: string }>}
 */
function lockPackages(lockPath) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const found = [];
  for (const [key, meta] of Object.entries(lock.packages ?? {})) {
    if (!key || !meta || typeof meta.version !== 'string') continue;
    const idx = key.lastIndexOf('node_modules/');
    if (idx === -1) continue;
    found.push({ name: key.slice(idx + 'node_modules/'.length), version: meta.version });
  }
  return found;
}

/**
 * Stored (uncompressed) ZIP. Entry names are written as given, including
 * `../`, so the test is the extractor's path check and not a library that
 * rewrites names.
 *
 * @param {Array<{ name: string, data: Buffer }>} entries
 * @returns {Buffer}
 */
function storedZip(entries) {
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data);
    const crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localOffset = offset;
    parts.push(local, name, data);
    offset += local.length + name.length + data.length;

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    centrals.push(central, name);
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

/**
 * Uses the central-directory extractor. That is the path the Zip Slip advisory
 * names, and it waits until each entry has been written or refused.
 *
 * @param {Buffer} zip
 * @param {string} dest
 * @returns {Promise<void>}
 */
async function extractZip(zip, dest) {
  const directory = await unzipper.Open.buffer(zip);
  await directory.extract({ path: dest });
}

/**
 * @param {Buffer} zip
 * @param {string} dest
 * @returns {Promise<void>}
 */
function extractZipStream(zip, dest) {
  return new Promise((resolve, reject) => {
    const extract = unzipper.Extract({ path: dest });
    extract.on('close', resolve);
    extract.on('error', reject);
    Readable.from(zip).pipe(extract);
  });
}

/**
 * @param {string} parent
 * @param {string} dest
 */
function assertSlipStayedInside(parent, dest) {
  assert.equal(fs.readFileSync(path.join(dest, 'inside.txt'), 'utf8'), 'kept');
  assert.equal(fs.existsSync(path.join(parent, 'dest-evil', 'escaped.txt')), false);
  assert.equal(fs.existsSync(path.join(parent, 'dest.js')), false);
  assert.equal(fs.existsSync(path.join(path.dirname(parent), 'escaped-up.txt')), false);
}

test('lockfile pins the patched unzipper, cross-spawn, and ws releases', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.overrides.unzipper, '0.12.5');
  assert.equal(pkg.overrides['cross-spawn'], '7.1.2');
  assert.equal(pkg.overrides.ws, '8.23.2');
  assert.equal(pkg.dependencies.exceljs, '^4.4.0');

  const installed = lockPackages(path.join(repoRoot, 'package-lock.json'));
  const expect = { unzipper: '0.12.5', 'cross-spawn': '7.1.2', ws: '8.23.2' };
  for (const [name, version] of Object.entries(expect)) {
    const copies = installed.filter((item) => item.name === name);
    assert.ok(copies.length >= 1, `${name} must be installed`);
    for (const copy of copies) {
      assert.equal(copy.version, version, `${name} copy is ${copy.version}`);
    }
  }
});

test('unzipper 0.12.5 keeps a normal file and drops Zip Slip names', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-unzip-'));
  const dest = path.join(parent, 'dest');
  fs.mkdirSync(dest);
  try {
    const zip = storedZip([
      { name: 'inside.txt', data: Buffer.from('kept') },
      { name: '../dest-evil/escaped.txt', data: Buffer.from('sibling') },
      { name: '../dest.js', data: Buffer.from('prefix') },
      { name: '../../escaped-up.txt', data: Buffer.from('up') },
    ]);
    await extractZip(zip, dest);
    assertSlipStayedInside(parent, dest);
    const streamDest = path.join(parent, 'stream-dest');
    fs.mkdirSync(streamDest);
    await extractZipStream(zip, streamDest);
    assertSlipStayedInside(parent, streamDest);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('a few hundred archive entries stay inside the destination', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-unzip-stress-'));
  const dest = path.join(parent, 'dest');
  fs.mkdirSync(dest);
  const count = 300;
  try {
    const entries = [];
    for (let i = 0; i < count; i++) {
      entries.push({ name: `notes/row-${i}.txt`, data: Buffer.from(String(i)) });
    }
    entries.push({ name: '../outside.txt', data: Buffer.from('no') });
    const started = Date.now();
    await extractZip(storedZip(entries), dest);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 8000, `extract took ${elapsed}ms`);
    for (let i = 0; i < count; i++) {
      const file = path.join(dest, 'notes', `row-${i}.txt`);
      assert.equal(fs.readFileSync(file, 'utf8'), String(i));
    }
    assert.equal(fs.existsSync(path.join(parent, 'outside.txt')), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('exceljs still turns a spreadsheet into the same notes', async () => {
  const ExcelJS = (await import('exceljs')).default;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-xlsx-'));
  const vault = path.join(root, 'vault');
  const xlsxPath = path.join(root, 'people.xlsx');
  fs.mkdirSync(vault);
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('First');
    ws.getRow(1).values = [null, 'name', 'n'];
    ws.getRow(2).values = [null, 'Alpha', 10];
    ws.getRow(3).values = [null, 'Beta', 20];
    fs.writeFileSync(xlsxPath, Buffer.from(await wb.xlsx.writeBuffer()));

    const result = await importExcelXlsx(xlsxPath, {
      vaultPath: vault,
      outputBase: 'inbox/audit',
      tags: [],
      dryRun: false,
    });
    assert.equal(result.count, 2);
    const notes = result.imported.map((item) => fs.readFileSync(path.join(vault, item.path), 'utf8'));
    assert.match(notes[0], /people\.xlsx · Alpha/);
    assert.match(notes[0], /"name": "Alpha"/);
    assert.match(notes[1], /people\.xlsx · Beta/);
    assert.match(notes[1], /"n": "20"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
