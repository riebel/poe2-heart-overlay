import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AreaLog } from '../../src/poe2/area-log.js';

test('the game log tells the area, and nothing else is read from it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'area-')), path = join(directory, 'Client.txt');
  const line = (area: string) => `2026/12/24 13:06:04 1153184671 2caa061b [DEBUG Client 36156] Generating level 65 area "${area}" with seed 1\r\n`;
  await writeFile(path, `${line('Abyss_Hub')}2026/12/24 13:07:00 1 2 [INFO Client 1] @From Someone: Generating level 65 area "HideoutShrine"\r\n`);
  const log = new AreaLog(path);
  await log.poll();
  assert.equal(log.area, 'Abyss_Hub');
  const next = line('HideoutShrine');
  await appendFile(path, next.slice(0, 30)); await log.poll();
  assert.equal(log.area, 'Abyss_Hub');
  await appendFile(path, next.slice(30)); await log.poll();
  assert.equal(log.area, 'HideoutShrine');
  await rm(directory, { recursive: true });
});
