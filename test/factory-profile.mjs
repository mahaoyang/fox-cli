import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { factoryCredentials, saveFactoryCredentials } from '../server/infrastructure/providers/factory-credentials.mjs';
import { exportProfile, validateProfileEntry, restoreProfile } from '../server/infrastructure/files/profile-transfer.mjs';
import { normalizeCreationSettings } from '../server/domain/creation-settings.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fox-factory-'));
try {
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  saveFactoryCredentials(a, 'fk-test-a');
  fs.writeFileSync(path.join(a, '.factory', 'auth.json'), '{"nativeAuth":true}');
  saveFactoryCredentials(a, 'fk-test-a');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, '.factory', 'auth.json'))), { nativeAuth: true }, 'Fox key storage does not overwrite Droid native authentication');
  assert.deepEqual(factoryCredentials(b), {});
  assert.throws(() => saveFactoryCredentials(a, 'bad key'));
  const settings = {}; normalizeCreationSettings(settings, new Map());
  assert.ok(settings.tools.factory);
  const profile = validateProfileEntry(exportProfile({ provider: 'factory', name: 'Factory', settings: settings.tools.factory }, a));
  await restoreProfile(profile, b);
  assert.equal(factoryCredentials(b).apiKey, 'fk-test-a');
  saveFactoryCredentials(b, 'fk-test-b');
  assert.equal(factoryCredentials(a).apiKey, 'fk-test-a');
  console.log('PASS Factory credentials: isolation, validation, profile export/restore and defaults');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
