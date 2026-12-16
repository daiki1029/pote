#!/usr/bin/env node
// inbox/ に置いた写真・動画を、公開用に変換して docs/ に追加します。
//  - 位置情報(GPS)などのメタデータはすべて削除
//  - 写真: 長辺2048pxのWebP + 正方形サムネイル
//  - 動画: 長辺1280px(720p相当)のMP4(H.264) + サムネイル  ※ffmpegが必要
// 処理が終わった元ファイルは inbox/processed/ に移動します（Gitには含まれません）。

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import exifr from 'exifr';
import { ROOT, DOCS, DIRS, loadDb, saveDb } from './lib.mjs';

const run = promisify(execFile);

const INBOX = path.join(ROOT, 'inbox');
const DONE = path.join(INBOX, 'processed');

const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif', '.tif', '.tiff']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.3gp']);

const PHOTO_MAX = 2048;   // 写真の長辺(px)
const THUMB_SIZE = 500;   // サムネイル(正方形)
const VIDEO_MAX = 1280;   // 動画の長辺(px)
const VIDEO_CRF = '26';   // 画質(小さいほど高画質・大容量)
const VIDEO_AUDIO = false; // false: 音声をすべて削除する
const PREVIEW_SEC = 6;     // ページ上でループ再生するお試し版の長さ(秒)
const PREVIEW_MAX = 640;   // お試し版の長辺(px)
const POSTER_MAX = 960;    // 再生前に表示する静止画の長辺(px)
const WARN_MB = 50;       // GitHubが警告を出すサイズ
const LIMIT_MB = 100;     // GitHubが拒否するサイズ

// ---------- ユーティリティ ----------

const pad = (n) => String(n).padStart(2, '0');
// ローカル時刻の "YYYY-MM-DDTHH:mm:ss"
const toLocalIso = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const idFromDate = (iso, hash) => `${iso.replace(/[-:]/g, '').replace('T', '-')}-${hash}`;
const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);

async function fileHash(file) {
  const buf = await fs.readFile(file);
  return crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
}

// カメラが自動で付けたファイル名でなければ、ファイル名をキャプションにする
// 例: 「ひまわりの種.jpg」→ キャプション「ひまわりの種」
function captionFromName(file) {
  const base = path.basename(file, path.extname(file)).trim();
  const auto = [
    /^(img|dsc|dscn|dscf|pxl|mov|vid|mvimg|photo|video|image|screenshot|line_|s_|スクリーンショット)[\s_-]*[\d_\-\s.]*/i,
    /^[\d_\-\s.]+$/,
    /^[0-9a-f-]{16,}$/i,
    /^[\w-]{16,}$/,          // ランダムな英数字だけの長い名前（ダウンロード・LINE保存など）
  ];
  if (auto.some((re) => re.test(base) && base.replace(re, '').trim() === '')) return '';
  return base;
}

async function findFfmpeg() {
  const candidates = [process.env.FFMPEG_PATH, 'ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].filter(Boolean);
  for (const bin of candidates) {
    try {
      await run(bin, ['-version']);
      return bin;
    } catch {}
  }
  return null;
}

async function makeThumb(input, out) {
  await sharp(input)
    .rotate()
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover', position: sharp.strategy.attention })
    .webp({ quality: 78 })
    .toFile(out);
}

// 出力ファイルにメタデータが残っていないか確認（安全装置）
async function assertImageClean(file) {
  const meta = await sharp(file).metadata();
  if (meta.exif || meta.xmp || meta.iptc) throw new Error(`メタデータが残っています: ${file}`);
}

// ---------- 写真 ----------

// 向きを補正し、LINEやスクリーンショットで付く上下(左右)の黒い帯を切り取る。
// 帯の中に小さなアイコン(ⓘ など)があっても、「ほぼ真っ黒な行・列」とみなして切る。
// 写真そのものを削りすぎないよう、残る面積が元の40%未満になる場合は切り取らない。
async function trimBars(source) {
  const oriented = await sharp(source).rotate().png().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = oriented.info;
  try {
    const { data } = await sharp(oriented.data).greyscale().raw().toBuffer({ resolveWithObject: true });
    // 明るい画素(>60)が6%未満で、平均もかなり暗い行・列を「帯」とみなす（小さなアイコン入りでもOK）
    const isBar = (count, sum, bright) => sum / count < 24 && bright / count < 0.06;
    const rowBar = (y) => {
      let sum = 0, bright = 0;
      for (let x = 0; x < W; x++) { const v = data[y * W + x]; sum += v; if (v > 60) bright++; }
      return isBar(W, sum, bright);
    };
    let top = 0, bottom = H - 1;
    while (top < H && rowBar(top)) top++;
    while (bottom > top && rowBar(bottom)) bottom--;
    const colBar = (x) => {
      let sum = 0, bright = 0;
      for (let y = top; y <= bottom; y++) { const v = data[y * W + x]; sum += v; if (v > 60) bright++; }
      return isBar(bottom - top + 1, sum, bright);
    };
    let left = 0, right = W - 1;
    while (left < W && colBar(left)) left++;
    while (right > left && colBar(right)) right--;

    // 帯が細すぎる(1%未満)なら写真の一部とみなして無視
    const minY = H * 0.01, minX = W * 0.01;
    if (top < minY) top = 0;
    if (H - 1 - bottom < minY) bottom = H - 1;
    if (left < minX) left = 0;
    if (W - 1 - right < minX) right = W - 1;

    const w = right - left + 1;
    const h = bottom - top + 1;
    const kept = (w * h) / (W * H);
    if (kept >= 0.4 && kept < 0.995) {
      return await sharp(oriented.data).extract({ left, top, width: w, height: h }).png().toBuffer();
    }
  } catch {}
  return oriented.data;
}

async function processPhoto(file, hash) {
  const ext = path.extname(file).toLowerCase();

  // 撮影日時（メタデータ削除前に読む）
  let taken = null;
  try {
    const exif = await exifr.parse(file, ['DateTimeOriginal', 'CreateDate']);
    taken = exif?.DateTimeOriginal ?? exif?.CreateDate ?? null;
  } catch {}
  if (!(taken instanceof Date) || isNaN(taken)) taken = (await fs.stat(file)).mtime;
  const date = toLocalIso(taken);
  const id = idFromDate(date, hash);

  // HEIC は macOS の sips で一旦 JPEG に変換（sharp が HEIC を読めないため）
  let source = file;
  let tmp = null;
  if (ext === '.heic' || ext === '.heif') {
    tmp = path.join(os.tmpdir(), `ham-${hash}.jpg`);
    try {
      await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '95', file, '--out', tmp]);
    } catch {
      throw new Error('HEICの変換に失敗しました（HEICの変換はmacOSでのみ対応しています）');
    }
    source = tmp;
  }

  const src = `media/photos/${id}.webp`;
  const thumb = `media/thumbs/${id}.webp`;
  try {
    const base = await trimBars(source);
    // sharp はデフォルトで EXIF/GPS 等のメタデータをすべて削除する
    const info = await sharp(base)
      .resize(PHOTO_MAX, PHOTO_MAX, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(path.join(DOCS, src));
    await makeThumb(base, path.join(DOCS, thumb));
    await assertImageClean(path.join(DOCS, src));
    await assertImageClean(path.join(DOCS, thumb));

    return {
      id, type: 'photo', src, thumb,
      width: info.width, height: info.height,
      date, caption: captionFromName(file), hash,
      _size: info.size,
    };
  } finally {
    if (tmp) await fs.rm(tmp, { force: true });
  }
}

// ---------- 動画 ----------

async function probe(ffmpeg, file) {
  // ffmpeg -i は出力先がないと失敗終了するが、情報は stderr に出る
  const stderr = await run(ffmpeg, ['-hide_banner', '-i', file]).then((r) => r.stderr, (e) => e.stderr ?? '');
  const apple = stderr.match(/com\.apple\.quicktime\.creationdate\s*:\s*([^\s;]+)/);
  const generic = stderr.match(/creation_time\s*:\s*([^\s;]+)/);
  let date = null;
  const raw = apple?.[1] ?? generic?.[1];
  if (raw) {
    const d = new Date(raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    if (!isNaN(d)) date = d;
  }
  const dur = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const duration = dur ? Math.round(+dur[1] * 3600 + +dur[2] * 60 + +dur[3]) : null;
  return { date, duration, stderr };
}

async function processVideo(file, hash, ffmpeg) {
  if (!ffmpeg) {
    throw new Error('動画の変換には ffmpeg が必要です。ターミナルで `brew install ffmpeg` を実行してから再度お試しください');
  }
  const info = await probe(ffmpeg, file);
  const date = toLocalIso(info.date ?? (await fs.stat(file)).mtime);
  const id = idFromDate(date, hash);
  const src = `media/videos/${id}.mp4`;
  const preview = `media/videos/${id}-preview.mp4`;
  const poster = `media/photos/${id}-poster.webp`;
  const thumb = `media/thumbs/${id}.webp`;
  const out = path.join(DOCS, src);
  const scale = (long) => `scale='if(gte(iw,ih),min(${long},iw),-2)':'if(gte(iw,ih),-2,min(${long},ih))',format=yuv420p`;
  const noMeta = ['-map_metadata', '-1', '-map_chapters', '-1']; // 位置情報などのメタデータを削除
  const created = [];

  try {
    // 本編
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', file,
      '-map', '0:v:0', ...(VIDEO_AUDIO ? ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', '128k'] : ['-an']),
      '-vf', scale(VIDEO_MAX),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', VIDEO_CRF, '-profile:v', 'high',
      ...noMeta,
      '-movflags', '+faststart', // ダウンロード途中から再生できるように
      out,
    ], { maxBuffer: 50 * 1024 * 1024 });
    created.push(out);

    // お試し版（ページ上で音なしループ再生する軽量版）。冒頭の手ブレを避けて少し後ろから
    const start = info.duration && info.duration > PREVIEW_SEC + 3 ? 1.5 : 0;
    const previewOut = path.join(DOCS, preview);
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-t', String(PREVIEW_SEC), '-i', out,
      '-an', '-vf', scale(PREVIEW_MAX),
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '30', '-profile:v', 'high',
      ...noMeta, '-movflags', '+faststart',
      previewOut,
    ], { maxBuffer: 50 * 1024 * 1024 });
    created.push(previewOut);

    // 安全装置: 位置情報・音声が残っていないか確認
    for (const f of created) {
      const check = await probe(ffmpeg, f);
      if (/location|©xyz|GPS/i.test(check.stderr)) throw new Error('変換後の動画に位置情報が残っていたため中止しました');
      if (!VIDEO_AUDIO && /Stream #.*Audio:/.test(check.stderr)) throw new Error('変換後の動画に音声が残っていたため中止しました');
    }

    // 静止画（再生前の表示用）とサムネイル
    const grab = (ss) =>
      run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', ss, '-i', out, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'],
        { encoding: 'buffer', maxBuffer: 100 * 1024 * 1024 }).then((r) => r.stdout);
    let frame = await grab(String(start + 0.3));
    if (!frame.length) frame = await grab('0');
    const meta = await sharp(frame).metadata();
    await sharp(frame).resize(POSTER_MAX, POSTER_MAX, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toFile(path.join(DOCS, poster));
    created.push(path.join(DOCS, poster));
    await makeThumb(frame, path.join(DOCS, thumb));
    created.push(path.join(DOCS, thumb));

    const { size } = await fs.stat(out);
    const { size: pSize } = await fs.stat(previewOut);
    return {
      id, type: 'video', src, preview, poster, thumb,
      width: meta.width, height: meta.height, duration: info.duration,
      date, caption: captionFromName(file), hash,
      _size: size, _extra: `お試し版 ${(pSize / 1024).toFixed(0)}KB`,
    };
  } catch (err) {
    for (const f of created) await fs.rm(f, { force: true });
    throw err;
  }
}

// ---------- メイン ----------

async function main() {
  await fs.mkdir(INBOX, { recursive: true });
  for (const d of Object.values(DIRS)) await fs.mkdir(d, { recursive: true });

  // inbox/ 直下のファイルと、inbox/<タグ名>/ の中のファイルを集める
  // 例: inbox/sleep/ に入れた写真には "tags": ["sleep"] が付く
  const isMedia = (n) => PHOTO_EXT.has(path.extname(n).toLowerCase()) || VIDEO_EXT.has(path.extname(n).toLowerCase());
  const files = [];
  for (const e of await fs.readdir(INBOX, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    if (e.isFile() && isMedia(e.name)) files.push({ file: path.join(INBOX, e.name), tag: null });
    if (e.isDirectory() && e.name !== 'processed') {
      for (const sub of await fs.readdir(path.join(INBOX, e.name), { withFileTypes: true })) {
        if (sub.isFile() && !sub.name.startsWith('.') && isMedia(sub.name)) {
          files.push({ file: path.join(INBOX, e.name, sub.name), tag: e.name });
        }
      }
    }
  }

  if (!files.length) {
    console.log('inbox/ に写真・動画がありません。ファイルを入れてから再度実行してください。');
    return;
  }

  const db = await loadDb();
  const byHash = new Map(db.items.map((i) => [i.hash, i]));
  const hasVideo = files.some(({ file }) => VIDEO_EXT.has(path.extname(file).toLowerCase()));
  const ffmpeg = hasVideo ? await findFfmpeg() : null;

  await fs.mkdir(DONE, { recursive: true });
  let added = 0, skipped = 0, failed = 0;

  for (const { file, tag } of files) {
    const name = path.basename(file);
    const label = tag ? `${tag}/${name}` : name;
    const isVideo = VIDEO_EXT.has(path.extname(file).toLowerCase());
    try {
      const hash = await fileHash(file);
      const existing = byHash.get(hash);
      if (existing) {
        // 追加済みの写真をタグ付きフォルダに入れ直した場合は、タグだけ付ける
        if (tag && !(existing.tags ?? []).includes(tag)) {
          existing.tags = [...(existing.tags ?? []), tag];
          console.log(`・タグ「${tag}」を追加: ${label}`);
          added++;
        } else {
          console.log(`・スキップ（追加済み）: ${label}`);
          skipped++;
        }
      } else {
        process.stdout.write(`・${isVideo ? '動画' : '写真'}を変換中: ${label} ... `);
        const item = isVideo ? await processVideo(file, hash, ffmpeg) : await processPhoto(file, hash);
        const size = item._size;
        const extra = item._extra;
        delete item._size;
        delete item._extra;
        if (size > LIMIT_MB * 1024 * 1024) {
          for (const k of ['src', 'thumb', 'preview', 'poster']) if (item[k]) await fs.rm(path.join(DOCS, item[k]), { force: true });
          throw new Error(`変換後も ${mb(size)}MB あり、GitHubの上限(${LIMIT_MB}MB)を超えます。動画を短く切ってください`);
        }
        if (tag) item.tags = [tag];
        db.items.push(item);
        byHash.set(hash, item);
        added++;
        console.log(`完了 (${mb(size)}MB${extra ? ` / ${extra}` : ''})${size > WARN_MB * 1024 * 1024 ? ' ⚠️ 大きめです' : ''}`);
      }
      const doneDir = tag ? path.join(DONE, tag) : DONE;
      await fs.mkdir(doneDir, { recursive: true });
      await fs.rename(file, path.join(doneDir, name));
    } catch (err) {
      failed++;
      console.log(`\n  ✗ 失敗: ${label}\n    ${err.message}`);
    }
  }

  await saveDb(db);

  console.log(`\n追加 ${added} 件 / スキップ ${skipped} 件 / 失敗 ${failed} 件`);
  if (added) {
    console.log('キャプションを付けたい場合は docs/media.json の "caption" を編集してください。');
    console.log('公開するには: git add -A && git commit -m "写真を追加" && git push');
  }
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
