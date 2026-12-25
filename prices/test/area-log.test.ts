import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AreaLog, WELL_AREA } from '../src/area-log.js';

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
test('the Well is known by the name the player sees, whatever way leads there', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'area-')), path = join(directory, 'Client.txt'), log = new AreaLog(path);
  const at = '2026/12/25 02:04:42 1197279046', enter = (id: string, name: string) => `${at} 2caa061b [DEBUG Client 1] Generating level 80 area "${id}" with seed 1\r\n${at} 775ae813 [INFO Client 1] [SCENE] Set Source [(null)]\r\n${at} 775ae813 [INFO Client 1] [SCENE] Set Source [${name}]\r\n`;
  const seen = async (text: string) => { await appendFile(path, text); await log.poll(); return log.area; };
  assert.equal(await seen(enter('Some_Other_Name', 'The Well of Souls')), WELL_AREA);
  // The world map was opened.
  assert.equal(await seen(`${at} 775ae813 [INFO Client 1] [SCENE] Set Source [Act 2]\r\n`), WELL_AREA);
  assert.equal(await seen(enter('HideoutShrine', 'Shrine Hideout')), 'HideoutShrine');
  assert.equal(await seen(`${at} 2 [INFO Client 1] #Someone: [SCENE] Set Source [The Well of Souls]\r\n`), 'HideoutShrine');
  assert.equal(await seen(`${at} 4cba6a99 [INFO Client 1] [LOADING SCREEN] (The Well of Souls) Duration = 1.4 seconds\r\n`), WELL_AREA);
  await rm(directory, { recursive: true });
});
