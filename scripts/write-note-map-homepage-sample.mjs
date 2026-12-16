/**
 * Write the public homepage sample pictures.
 * The live site is static, so the first screen reads these files instead of a vault.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVaultPicture, withDomainPreview } from '../lib/note-neighborhood.mjs';
import { createExploreSampleVault } from './explore-sample-vault.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const vault = createExploreSampleVault();
try {
  const picture = await loadVaultPicture({ vaultId: 'sample', vaultPath: vault, ignore: [] }, { mode: 'explore' }, {});
  const domain = withDomainPreview(picture);
  const assets = path.join(root, 'web', 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'note-map-sample.json'), `${JSON.stringify(picture)}\n`);
  fs.writeFileSync(path.join(assets, 'note-map-sample-domain.json'), `${JSON.stringify(domain)}\n`);
} finally {
  fs.rmSync(vault, { recursive: true, force: true });
}
