#!/usr/bin/env node
// 使い方: npm run remove -- <id> [<id> ...]
// id は docs/media.json の "id"（サイトで写真を開いたときのURLの # 以降と同じ）
import fs from 'node:fs/promises';
import path from 'node:path';
import { DOCS, loadDb, saveDb } from './lib.mjs';

const ids = process.argv.slice(2).map((s) => s.replace(/^.*#/, ''));
if (!ids.length) {
  console.log('使い方: npm run remove -- <id>\n例: npm run remove -- 20261216-152500-1a2b3c4d');
  process.exit(1);
}

const db = await loadDb();
for (const id of ids) {
  const item = db.items.find((i) => i.id === id);
  if (!item) {
    console.log(`✗ 見つかりません: ${id}`);
    process.exitCode = 1;
    continue;
  }
  for (const f of [item.src, item.thumb, item.preview, item.poster].filter(Boolean)) await fs.rm(path.join(DOCS, f), { force: true });
  db.items = db.items.filter((i) => i !== item);
  console.log(`✓ 削除しました: ${id}`);
}
await saveDb(db);
