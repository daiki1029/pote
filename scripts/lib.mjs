import fs from 'node:fs/promises';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DOCS = path.join(ROOT, 'docs');
export const DIRS = {
  photos: path.join(DOCS, 'media', 'photos'),
  thumbs: path.join(DOCS, 'media', 'thumbs'),
  videos: path.join(DOCS, 'media', 'videos'),
};
const DB = path.join(DOCS, 'media.json');

export async function loadDb() {
  try {
    const db = JSON.parse(await fs.readFile(DB, 'utf8'));
    db.site ??= {};
    db.items ??= [];
    return db;
  } catch (err) {
    if (err.code === 'ENOENT') return { site: {}, items: [] };
    throw new Error(`docs/media.json を読めませんでした（JSONの書き方が崩れていないか確認してください）: ${err.message}`);
  }
}

export async function saveDb(db) {
  db.items.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  await fs.writeFile(DB, JSON.stringify(db, null, 2) + '\n');
}
