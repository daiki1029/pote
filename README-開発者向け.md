# 開発者向け README

ハムスター「ポテ」の写真・動画アルバムサイトの、技術的な構成と仕組みをまとめた資料です。
日々の写真追加の手順は [README.md](README.md) を参照してください。

- 公開URL: https://daiki1029.github.io/pote/ （英語: `?lang=en`）
- リポジトリ: https://github.com/daiki1029/pote

---

## 1. 設計方針

| 方針 | 理由 |
|---|---|
| **静的サイトのみ**（サーバー・DB・ログイン機能なし） | 費用ゼロ。外から書き込む入口がなく、攻撃されにくい |
| **メディアの変換はローカルで行う** | 位置情報（EXIF/GPS）入りの元ファイルを一度もリポジトリに入れないため。CI で変換すると元ファイルの push が必要になる |
| **データは `docs/media.json` に集約** | 写真一覧もサイトの文章も1つのJSON。JS はそれを読んで画面を組み立てるだけ |
| **ビルドツール・フレームワークなし** | 素の HTML / CSS / ES Modules。依存はローカル変換用の `sharp` と `exifr` のみ |
| **公開範囲は「URLを知っている人」** | `noindex` で検索に出さない。ただしリポジトリは Public（§9 参照） |

---

## 2. 全体構成

```
┌──────────── ローカル（Mac・非公開） ────────────┐       ┌───── GitHub ─────┐       ┌── 閲覧者 ──┐
│                                               │       │                  │       │            │
│  normal/ sleep/ security/ ...  元写真           │       │  daiki1029/pote  │       │  ブラウザ   │
│      │  (.gitignore 済み)                      │       │  main ブランチ     │       │            │
│      │ コピー                                  │       │      │           │       │ index.html │
│      ▼                                        │  git  │      ▼           │ HTTPS │   app.js   │
│  inbox/[<タグ>/]                               │ push  │  GitHub Pages    │──────▶│     │      │
│      │  npm run add                           │──────▶│  (/docs を配信)   │       │     ▼      │
│      │  sharp / exifr / sips / ffmpeg         │       └──────────────────┘       │ media.json │
│      ▼                                        │                                  │ を読んで    │
│  docs/   ← 公開物（メタデータ削除済み）            │                                  │ 画面を組立  │
│   ├ media/{photos,thumbs,videos}/             │                                  └────────────┘
│   └ media.json                                │
└───────────────────────────────────────────────┘
```

---

## 3. ディレクトリ構成

```
Ham-portfolio/
├── docs/                      ★ GitHub Pages の公開元。ここ以外は配信されない
│   ├── index.html             ページの骨組み（各セクションの空コンテナ、meta / OGP）
│   ├── style.css              デザイン全般（レイアウト・アニメーション・レスポンシブ・英語用書体）
│   ├── app.js                 画面の構築と動き（ES Module、ライブラリなし）
│   ├── media.json             データ本体（§5）
│   ├── media/
│   │   ├── photos/            拡大表示用 WebP（長辺 2048px）
│   │   ├── thumbs/            一覧用 WebP（500px 正方形、被写体を自動で中央に配置）
│   │   └── videos/            H.264/AAC MP4（長辺 1280px）
│   ├── og.jpg                 共有プレビュー画像（1200×630）
│   └── .nojekyll              Jekyll の処理を止め、ファイルをそのまま配信する
│
├── scripts/                   ローカル専用の Node.js スクリプト
│   ├── add-media.mjs          npm run add      … 変換パイプライン（§4）
│   ├── remove-media.mjs       npm run remove   … ID を指定して削除
│   ├── preview.mjs            npm run preview  … 確認用の静的サーバー（Range 対応）
│   └── lib.mjs                共通処理（パス定数、media.json の読み書きと日付順ソート）
│
├── inbox/                     変換待ち（.gitignore）
│   ├── *.jpg ...              タグなし
│   ├── <タグ>/*.jpg            フォルダ名がタグになる（sleep / wakeup / security / interaction）
│   └── processed/[<タグ>/]     変換済みの元ファイルの移動先
│
├── normal/ sleep/ wakeup/ security/ interaction/ ポテ/
│                              元写真の置き場（.gitignore。コミットしない）
├── package.json               Node >= 20.11、依存: sharp, exifr
├── README.md                  運用手順（写真の追加・文章の変更）
└── README-開発者向け.md         この資料
```

---

## 4. メディア変換パイプライン（`scripts/add-media.mjs`）

### コマンド

```sh
npm install                 # 初回のみ
brew install ffmpeg         # 動画を扱う場合のみ（FFMPEG_PATH でパスを指定することも可）
npm run add                 # inbox/ を変換して docs/ と media.json に追加
npm run remove -- <id>      # 削除（複数指定可、URL の #<id> をそのまま渡しても可）
npm run preview             # http://localhost:8080 （PORT で変更可）
```

### 処理の流れ

```
main()
 ├─ inbox/ 直下（tag=null）と inbox/<tag>/（processed は除外）からメディアを集める
 ├─ fileHash(): 元ファイルの SHA-1 先頭8桁
 │    ├─ 登録済み かつ 新しいタグ → 既存の item に tags を追加するだけ
 │    └─ 登録済み                 → スキップ
 ├─ 写真 processPhoto()
 │    1. exifr で DateTimeOriginal / CreateDate を取得（なければ mtime）
 │    2. .heic/.heif は macOS の sips で JPEG に変換（sharp のビルドが HEIC を読めないため）
 │    3. trimBars(): EXIF の向きを画素に反映し、黒帯を切り取る（下記）
 │    4. WebP に書き出し（sharp は既定で EXIF/XMP/IPTC/ICC を削除）+ makeThumb()
 │    5. assertImageClean(): 出力にメタデータが残っていれば例外で失敗させる
 ├─ 動画 processVideo()
 │    1. probe(): `ffmpeg -i` の stderr から作成日時と長さを読む
 │       （com.apple.quicktime.creationdate を優先。値が ";" 区切りで複数並ぶ場合に対応）
 │    2. 本編: libx264 CRF26 / yuv420p / 音声なし(-an、VIDEO_AUDIO=false) / -map_metadata -1 / +faststart
 │    3. お試し版: 本編の 1.5秒地点から6秒を 640px・CRF30・音声なしで書き出す（*-preview.mp4）
 │    4. 両方を再度 probe し、位置情報か音声が残っていれば、作ったファイルを全部消して失敗させる
 │    5. お試し版の開始地点のフレームから、静止画（photos/*-poster.webp、長辺960px）とサムネイルを作る
 ├─ 出力が LIMIT_MB を超えたら出力を消して失敗させる（GitHub の 100MB 制限）
 ├─ media.json に追加 → saveDb() で日付の新しい順にソート
 └─ 元ファイルを inbox/processed/[<tag>/] に移動（失敗したものは inbox に残る）
```

### 主な定数

| 定数 | 値 | 意味 |
|---|---|---|
| `PHOTO_MAX` | 2048 | 写真の長辺(px)。拡大はしない |
| `THUMB_SIZE` | 500 | サムネイルの一辺。`sharp.strategy.attention` で被写体を中心に切り抜く |
| `VIDEO_MAX` | 1280 | 動画の長辺(px)。縦動画にも対応 |
| `VIDEO_CRF` | 26 | x264 の画質。下げると高画質・大容量 |
| `VIDEO_AUDIO` | false | false のとき音声をすべて削除する |
| `PREVIEW_SEC` / `PREVIEW_MAX` | 6 / 640 | ページ上でループ再生するお試し版の長さ(秒) / 長辺(px) |
| `POSTER_MAX` | 960 | 再生前に表示する静止画の長辺(px) |
| `WARN_MB` / `LIMIT_MB` | 50 / 100 | GitHub の警告サイズ / 拒否サイズ |

### 黒帯の切り取り（`trimBars`）

LINE の保存画像やスクリーンショットに付く黒帯を取り除きます。帯に「ⓘ」などの小さなアイコンがあっても切り取れます。

- 判定対象はグレースケールにした各行（左右の判定では各列）。**平均輝度が 24 未満**、かつ**輝度 60 を超える画素が 6% 未満**なら「帯」とみなす
- 上下を先に決め、その範囲内で左右を決める
- 幅や高さの 1% 未満しかない帯は写真の一部とみなして無視する
- 切り取った後の面積が元の **40% 未満**になる場合は切り取らない（削りすぎ防止）

### ID とファイル名

`YYYYMMDD-HHmmss-<hash8>`（例: `20261216-155221-d989f0a6`）。撮影日時はローカル時刻です。
`date` を後から手で直しても ID は変わりません。ID は URL の `#<id>` にも使われます。

### キャプションの自動設定

`captionFromName()` は、カメラが自動で付けた名前（`IMG_`, `DSC`, `PXL_`, `S__`（LINE）, 数字や UUID だけの名前など）は無視し、それ以外のファイル名をキャプションにします。

---

## 5. データモデル（`docs/media.json`）

```jsonc
{
  "site": { ... },   // サイトの文章・プロフィール（下表）
  "items": [ ... ]   // 写真・動画（新しい順）
}
```

### `site`

| キー | 型 | 用途 |
|---|---|---|
| `title` / `description` | string | `<title>` と meta description |
| `name` / `nameEn` | string | 文中の名前（ポテ）/ ロゴ（Pote） |
| `since` | number | 右下の「© YYYY–YY」の始まりの年 |
| `intro` | string | ヒーロー左上の文。`\n` で改行（CSS は `white-space: pre-line`） |
| `statement` | string | About の大きな文章（1文字ずつ span にして、スクロールで色を付ける） |
| `birthday` / `adopted` | `YYYY-MM-DD` | 年齢・日数の計算用（ブラウザが毎回計算） |
| `birthdayLabel` / `adoptedLabel` | string | 表示用の文字 |
| `extraStats` | `{label, value, unit?, note?}[]` | About の数字に追加する項目（例: ほっぺの容量 ∞） |
| `food` | `{headline, likes[], dislikes[], note}` | Food セクション |
| `traits` | `{kicker, title, body, tag?}[]` | 性格。`tag` があればその写真（最大2枚）を横に表示 |
| `movie` | `{kicker, headline, body}` | Movie セクション（動画が1本もなければ非表示） |
| `sleep` | `{tag, wakeTag?, headline, body, wakeLabel?}` | Sleep セクション。`wakeTag` の写真は最後に `wakeLabel` 付きで表示 |
| `en` | `Partial<site>` | 英語版の上書き（§6 の i18n） |

### `items[]`

| キー | 型 | 説明 |
|---|---|---|
| `id` | string | §4 の ID |
| `type` | `"photo"` \| `"video"` | |
| `src` / `thumb` | string | `docs/` からの相対パス |
| `width` / `height` | number | 出力後の寸法（性格の写真の縦横比などに使う） |
| `duration` | number? | 動画の秒数 |
| `preview` / `poster` | string? | 動画のお試し版（6秒・音声なし） / 再生前の静止画 |
| `date` | string | `YYYY-MM-DDTHH:mm:ss`（ローカル時刻、タイムゾーンなし） |
| `caption` | string | 空文字なら表示しない |
| `hash` | string | 重複判定用 |
| `tags` | string[]? | inbox のフォルダ名から付く |
| `featured` | boolean? | true の写真だけをヒーローに使う（なければタグなしの写真から毎回ランダムに7枚） |

`media.json` は手で編集してかまいません。JSON の構文が壊れると、スクリプトもサイトも読み込みに失敗します。

---

## 6. フロントエンド

### ページ構成（`index.html`）

```
header.topbar      ロゴ / ナビ / 言語切り替え（mix-blend-mode: difference。ヒーローより下では背景を付けた .solid）
section#top        ヒーロー: 紹介文、カードの山 (#stack)、巨大ロゴ (#wordmark)、年と時計
section#about      紹介文 (#statement) + 数字 (#stats)
section#movie      動画（PC: 縦横比を保って行の高さをそろえる。スマホ: 3:4 カードが左へ流れ続ける横スライド）
section#food       好き / 嫌い
section#traits     性格（JS で article.trait を生成）
section#sleep      横スクロール (#sleep-strip) + ←→ ボタン
section#album      月ごとのグリッド + 絞り込み
dialog#viewer      拡大表示
```

HTML はほぼ空の箱だけで、中身はすべて `app.js` が `media.json` から作ります。

### `app.js` の主な関数

| 区分 | 関数 | 役割 |
|---|---|---|
| 起動 | `init()` | media.json の取得 → `applyLang()` → `buildStack()` → 登場アニメーション |
| 言語 | `detectLang()` | `?lang=` → localStorage → `navigator.language` の順に判定 |
| | `mergeLocale(base, over)` | `site` に `site.en` を重ねる（§i18n） |
| | `applyLang()` | 文章のある部分をすべて作り直す（カードの山はそのまま残す） |
| ヒーロー | `buildWordmark()` | ロゴを1文字ずつマスク付きの span にする |
| | `buildStack()` / `layoutStack()` / `shuffleCardPose()` | カードを生成し、重なり順・傾き・位置を決める |
| | `dealStack()` | 先頭3枚の画像の `decode()` を待って（最大1.5秒）から、下のカードから順に配る |
| | `cycleStack()` / `startAutoCycle()` | 一番上のカードを飛ばして一番下に戻す（3秒ごと。画面外やタブが非表示のときは止める） |
| | `tickClock()` | 19〜5時を「活動時間」として表示（ハムスターは夜行性） |
| About | `buildAbout()` | 紹介文の分割と数字（生後・人間換算・日数・extraStats）の生成 |
| | `humanAge(months)` | `HUMAN_AGE_TABLE` を区間ごとに直線補間（36ヶ月以降は1ヶ月あたり +1.5歳） |
| | `countUp()` | 数字が画面に入ったら 0 から増えていく演出（ease-out） |
| 動画 | `buildMovie()` / `movieObserver` | お試し版を `preload="none"` で置き、画面に50%以上入ったものだけ `muted` でループ再生する（外れたら停止）。タップで本編を拡大表示 |
| 動画スライド（スマホ） | `startMovieAuto()` / `updateMovieCount()` | 同じ並びの複製（`.clone`、PCでは非表示）を後ろにつなげ、rAF で `MOVIE_SPEED` px/秒ずつ左へ流す。1周ぶん進んだら継ぎ目なく先頭へ戻す。触ったら `MOVIE_IDLE_MS` だけ止める。`prefers-reduced-motion` では流さない |
| 各セクション | `buildFood()` / `buildTraits()` / `buildSleep()` / `setupStripNav()` | タグで写真を絞り込んで描画 |
| アルバム | `render()` / `tile()` / `updateCounts()` | 月ごとにまとめた一覧。写真と動画の両方があるときだけ絞り込みを表示 |
| 拡大表示 | `open(list, index)` / `step()` / `openFromHash()` | 開いた一覧（アルバム / Sleep / 性格）の中で前後に移動。`#id` を URL に反映 |
| スクロール | `onScroll()` | requestAnimationFrame で間引き。視差効果・上部バー・紹介文の色付け |
| | `revealObserver` / `observeReveals()` | IntersectionObserver で `.reveal` / `.tile` に `.in` を付ける |
| 道具 | `el(tag, props, children)` | DOM 生成（`dataset` は個別に代入。`innerHTML` は使わない） |

### i18n（日本語 / 英語）

- **決まり文句**は `app.js` の辞書 `T.ja` / `T.en` にあります（単位は関数にして、英語の単数形・複数形に対応）
- **コンテンツ**は `site.en` に書いた項目だけが上書きされます
  - オブジェクトは再帰的にマージ
  - **オブジェクトの配列**（`traits` など）は**同じ順番どうし**でマージするので、`tag` などは日本語版のものが残る
  - 文字列の配列（`likes` など）はそのまま置き換え
- 静的な文言は HTML の `data-i18n="キー"` / `data-i18n-aria="キー"` で辞書と対応させます
- `<html lang>` を切り替え、CSS の `html[lang="en"]` で見出しを欧文の書体にします
- 言語を増やす場合: `T` にキーを追加 → `site.<lang>` を用意 → `detectLang` / `applyLang` / トグルの切り替えを複数言語に対応させる

### CSS の構成

- デザイントークンは `:root` に定義（`--bg`, `--fg`, `--muted`, `--pad`, `--ease`, `--wm-size` など）
- カードは**位置の変数と演出の変数を分けて**います: `--x/--y/--r`（JS が決める山の中での位置）と `--ax/--ay/--ar`（`.pre`（配る前）/ `.leaving`（飛んでいく）のときに CSS が足す値）。inline style がクラスの指定を上書きしてしまう問題を避けるためです
- スマホのヒーローは `--free`（紹介文とロゴの間の空き）からカードの大きさと位置を計算します
- ブレークポイント: `max-width: 720px`（スマホ）、`max-height: 520px and landscape`（スマホ横向き）、`max-height: 700px`（背の低い PC）
- `prefers-reduced-motion: reduce` のときはアニメーションを止めます（JS 側も `reduceMotion` で配る・飛ばすの演出とカウントアップを省きます）
- 日本語の折り返しには `word-break: auto-phrase` を使っています（Chrome / Edge のみ有効。Safari では通常の折り返しになる）

---

## 7. デプロイ

| 項目 | 設定 |
|---|---|
| ホスティング | GitHub Pages（Deploy from a branch: `main` / `/docs`、build_type: legacy） |
| 反映 | push から 1〜2分（`pages-build-deployment` ワークフローが自動で動く） |
| Jekyll | `docs/.nojekyll` で無効化 |
| 検索エンジン | `<meta name="robots" content="noindex, nofollow, noimageindex">`。プロジェクトサイトでは `robots.txt` が効かないため meta で指定する |
| OGP | `og:image` は絶対 URL（`https://daiki1029.github.io/pote/og.jpg`）。**ドメインを変えたら書き換える** |
| 外部リソース | Google Fonts（Inter Tight 500–900 / Noto Sans JP 400–900）のみ |

確認は `npm run preview` を使います。`file://` で開くと `fetch('media.json')` が失敗するため、必ずサーバー経由で開いてください。

---

## 8. 開発時の確認

- **見た目**: `npm run preview` を実行し、ブラウザの開発者ツールでスマホ表示（375×667 / 390×844 / 横向き 844×390）を確認する
- **メタデータの検査**（公開前）:
  ```sh
  node --input-type=module -e "
  import sharp from 'sharp'; import fs from 'node:fs';
  for (const d of ['docs/media/photos','docs/media/thumbs'])
    for (const f of fs.readdirSync(d).filter(f=>!f.startsWith('.'))) {
      const m = await sharp(d+'/'+f).metadata();
      if (m.exif||m.xmp||m.iptc) console.log('NG', d+'/'+f);
    }"
  ```
- **コミット前**: `git status` で `docs/` / `scripts/` / ドキュメント以外が入っていないことを確認する（元写真のフォルダが新しくできたら、まず `.gitignore` に追加する）

---

## 9. セキュリティ・プライバシー

| 項目 | 状態 |
|---|---|
| 位置情報 | 変換時に削除し、出力を検査する（写真: EXIF/XMP/IPTC、動画: location 系メタデータ） |
| 元ファイル | `inbox/` と元写真のフォルダは `.gitignore` 済み |
| 書き込み権限 | オーナーのみ。Wiki / Issues / Projects は無効化済み。デプロイキー・Webhook なし |
| サイトへの入力 | フォーム・アップロード・API なし。DOM はすべて `textContent` で組み立てる（XSS を防ぐ） |
| コミットのメール | このリポジトリのローカル設定で GitHub の noreply アドレスを使う |
| 公開範囲 | **リポジトリは Public**。変換済みの写真とコードは誰でも閲覧・fork できる |

リポジトリを非公開にしたい場合、無料の GitHub Pages は Public リポジトリが必須です。**Cloudflare Pages**（Private リポジトリと連携可、`docs/` をそのまま公開できる）へ移行してください。移行時は OGP の絶対 URL を更新し、新しい URL で表示を確認してからリポジトリを Private にします。招待した人だけに見せたい場合は Cloudflare Access（50人まで無料）を追加します。

---

## 10. 拡張ガイド

| やりたいこと | 方法 |
|---|---|
| 性格を増やす | `site.traits` に追加（必要なら `tag` も）→ `inbox/<tag>/` に写真 → `npm run add`。`site.en.traits` にも同じ順番で追加する |
| 新しいセクションを作る | `index.html` に `section` を追加 → `app.js` に `buildXxx()` を作り `applyLang()` から呼ぶ → 文章は `site.xxx` と `site.en.xxx` に置く |
| ヒーローの写真を固定する | 対象の item に `"featured": true` を付ける |
| 動画を増やす | `brew install ffmpeg` → `inbox/` に入れる。容量が増えたら Cloudflare R2 に置き、`src` を外部 URL にする（`preview.mjs` は外部 URL には関与しない） |
| 変換の品質を変える | `add-media.mjs` の定数を変える。既存の写真に反映するには、その写真を一度 `remove` してから入れ直す |
| ドメインを変える | `index.html` の `og:url` / `og:image` を書き換える |

---

## 11. 既知の制約

- HEIC の変換は macOS の `sips` に頼っているため、macOS 以外では HEIC を扱えない
- LINE 経由の画像には撮影日時が残っていないので、日付はファイルの更新日時になる（`cp` すると今日の日付になるので `cp -p` を使う）
- 人間換算の年齢は、独自の換算表による**目安**
- `word-break: auto-phrase` は Safari が未対応。崩れやすい見出しは `media.json` の `\n` で改行位置を固定している
- サイト全体の目安は 1GB 以内、1ファイルは 100MB 未満（GitHub の制限）。2026-12 時点で約 7MB
