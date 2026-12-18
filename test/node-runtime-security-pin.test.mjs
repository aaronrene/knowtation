/**
 * Guards every Knowtation-owned Node.js runtime pin against the 9 Dec 2026
 * security release. Node 24.24.0 is the first 24.x release that includes those
 * fixes. The bundled Mac runtime must also match the official darwin-arm64
 * archive and the npm version shipped inside it.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const NODE_SECURITY_RELEASE = '24.24.0';
const BUNDLED_NPM = '11.21.3';
const DARWIN_ARM64_SHA256 = 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14';
const DOCKER_IMAGE = 'node:24.24.0-alpine3.25';

test('developer, CI, and Hub Docker pins are the Node.js 24.24.0 security release', () => {
  assert.equal(fs.readFileSync('.nvmrc', 'utf8').trim(), NODE_SECURITY_RELEASE);
  const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /node-version:\s*\["24\.24\.0"\]/);
  assert.doesNotMatch(ci, /node-version:\s*\[20\]/);
  const dockerfile = fs.readFileSync('hub/Dockerfile', 'utf8');
  assert.match(dockerfile, new RegExp(`^FROM ${DOCKER_IMAGE.replaceAll('.', '\\.')}\\s*$`, 'm'));
});

test('bundled Mac runtime pin matches the verified official Node.js 24.24.0 archive', () => {
  const runtimePackage = JSON.parse(fs.readFileSync('companion/runtime/package.json', 'utf8'));
  const runtimeLock = JSON.parse(fs.readFileSync('companion/runtime/package-lock.json', 'utf8'));
  const releaseLock = JSON.parse(fs.readFileSync('release/macos/release-lock.json', 'utf8'));
  const archive = `node-v${NODE_SECURITY_RELEASE}-darwin-arm64.tar.gz`;

  assert.equal(runtimePackage.engines.node, NODE_SECURITY_RELEASE);
  assert.equal(runtimePackage.engines.npm, BUNDLED_NPM);
  assert.equal(runtimeLock.packages[''].engines.node, NODE_SECURITY_RELEASE);
  assert.equal(runtimeLock.packages[''].engines.npm, BUNDLED_NPM);
  assert.equal(releaseLock.node.version, NODE_SECURITY_RELEASE);
  assert.equal(releaseLock.node.npmVersion, BUNDLED_NPM);
  assert.equal(releaseLock.node.archive, archive);
  assert.equal(releaseLock.node.url, `https://nodejs.org/dist/v${NODE_SECURITY_RELEASE}/${archive}`);
  assert.equal(releaseLock.node.sha256, DARWIN_ARM64_SHA256);

  const acquire = fs.readFileSync('scripts/release/macos/acquire-inputs.sh', 'utf8');
  assert.match(acquire, /j\.node\.version/);
  assert.match(acquire, /j\.node\.npmVersion/);
  assert.doesNotMatch(acquire, /24\.21\.0/);
  assert.doesNotMatch(acquire, /11\.19\.0/);
});
