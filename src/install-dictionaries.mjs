import { createWriteStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { dictionaryDirectory, dictionaryPairs, normalizeWord } from './dictionary.mjs';

const wikdictVersion = '2_2026-06';
const requested = process.argv.slice(2);
const pairs = requested.length ? [...new Set(requested)] : dictionaryPairs;
if (pairs.some((pair) => !dictionaryPairs.includes(pair))) throw new Error('无效的词典语言对。');
await mkdir(dictionaryDirectory, { recursive: true });

const execFileAsync = promisify(execFile);
async function downloadFile(url, path) {
  if (process.platform === 'win32') {
    const args = ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; Invoke-WebRequest -UseBasicParsing -Uri $env:REWARDS_DICTIONARY_URL -OutFile $env:REWARDS_DICTIONARY_OUT -TimeoutSec 100"];
    const options = {
      windowsHide: true, timeout: 110_000,
      env: { ...process.env, REWARDS_DICTIONARY_URL: url, REWARDS_DICTIONARY_OUT: path },
    };
    try {
      await execFileAsync('pwsh.exe', args, options);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(error.stderr?.trim() || '词典下载失败。');
      await execFileAsync('powershell.exe', args, options);
    }
    return;
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`下载失败，HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: 'wx' }));
}

async function install(pair) {
  const path = join(dictionaryDirectory, pair + '.sqlite3');
  const suffix = randomUUID();
  const temporary = path + '.' + suffix + '.tmp';
  const download = path + '.' + suffix + '.download';
  const korean = pair.split('-').includes('ko');
  const url = korean
    ? `https://dl.fbaipublicfiles.com/arrival/dictionaries/${pair}.txt`
    : `https://download.wikdict.com/dictionaries/sqlite/${wikdictVersion}/${pair}.sqlite3`;
  let db;
  let source;
  try {
    await downloadFile(url, download);
    let entries;
    if (korean) {
      const words = new Map();
      for (const line of (await readFile(download, 'utf8')).trim().split(/\r?\n/)) {
        const [word, translation] = line.trim().split(/\s+/);
        if (!word || !translation) continue;
        if (!words.has(word)) words.set(word, new Set());
        words.get(word).add(translation);
      }
      entries = Array.from(words, ([word, choices]) => ({ word, translations: [...choices].slice(0, 8).join(' | '), rank: 0 }));
    } else {
      source = new DatabaseSync(download, { readOnly: true });
      entries = source.prepare('SELECT written_rep AS word, trans_list AS translations, rel_importance AS rank FROM simple_translation').iterate();
    }

    db = new DatabaseSync(temporary);
    db.exec(`
      CREATE TABLE words (
        term_key TEXT NOT NULL, term TEXT NOT NULL, translations TEXT NOT NULL, rank REAL NOT NULL,
        PRIMARY KEY (term_key, term)
      ) STRICT, WITHOUT ROWID;
      BEGIN;
    `);
    const insert = db.prepare('INSERT OR REPLACE INTO words VALUES (?, ?, ?, ?)');
    for (const { word, translations, rank } of entries) {
      if (word && translations && word.length <= 120) insert.run(normalizeWord(word), word, translations, Number(rank) || 0);
    }
    db.exec('COMMIT');
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM words').get();
    if (count < 100) throw new Error('下载的词条数量异常。');
    db.close();
    db = null;
    await rename(temporary, path);
    console.log(`${pair} ${count} 条`);
  } finally {
    db?.close();
    source?.close();
    for (const file of [temporary, download]) {
      await unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}

const failures = [];
let next = 0;
await Promise.all(Array.from({ length: Math.min(4, pairs.length) }, async () => {
  while (next < pairs.length) {
    const pair = pairs[next++];
    try {
      await install(pair);
    } catch (error) {
      failures.push(pair);
      console.error(`${pair} ${error.message}`);
    }
  }
}));
if (failures.length) {
  console.error(`请重试 node src/install-dictionaries.mjs ${failures.join(' ')}`);
  process.exitCode = 1;
}
