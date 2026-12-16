const $ = (sel) => document.querySelector(sel);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 言語（日本語 / English） ----------

const T = {
  ja: {
    awake: (n) => `${n}の活動時間`,
    asleep: (n) => `${n}はおやすみ中`,
    ageLabel: '生後', monthsUnit: () => 'ヶ月', daysUnit: () => '日',
    born: (l) => `${l}生まれ`,
    human: '人間でいうと', approx: '約', yrs: '歳', humanNote: '成長スピードから換算した目安',
    withUs: 'うちに来て', sinceDate: (l) => `${l}から`,
    ageNote: '※人間でいうと…は、ハムスターの成長の早さ（生後2ヶ月ほどで大人、寿命は2〜3年）をもとにした目安です。',
    photo: '写真', video: '動画', sleeping: (n) => `寝ている${n}`,
    likes: '好き', dislikes: '嫌い',
    empty: 'まだ写真がありません',
    loadError: '読み込みに失敗しました。時間をおいて再読み込みしてください。',
    nextCard: '次の写真へ', close: '閉じる', prev: '前へ', next: '次へ',
    switchTo: 'EN', switchLabel: 'Switch to English',
  },
  en: {
    awake: (n) => `${n} is awake`,
    asleep: (n) => `${n} is asleep`,
    ageLabel: 'Age', monthsUnit: (v) => (v === 1 ? 'month' : 'months'), daysUnit: (v) => (v === 1 ? 'day' : 'days'),
    born: (l) => `Born ${l}`,
    human: 'In human years', approx: '~', yrs: 'yrs', humanNote: 'Estimated from growth rate',
    withUs: 'With us for', sinceDate: (l) => `Since ${l}`,
    ageNote: '*Human-year equivalents are estimates based on how fast hamsters grow (adult at about 2 months, lifespan of 2–3 years).',
    photo: 'Photo', video: 'Video', sleeping: (n) => `${n}, sleeping`,
    likes: 'Likes', dislikes: 'Dislikes',
    empty: 'No photos yet',
    loadError: 'Could not load. Please try reloading in a moment.',
    nextCard: 'Next photo', close: 'Close', prev: 'Previous', next: 'Next',
    switchTo: 'JA', switchLabel: '日本語に切り替え',
  },
};

function detectLang() {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'ja' || q === 'en') return q;
  try {
    const saved = localStorage.getItem('lang');
    if (saved === 'ja' || saved === 'en') return saved;
  } catch {}
  return (navigator.language || 'ja').toLowerCase().startsWith('ja') ? 'ja' : 'en';
}

// site の上に site.en を重ねる（配列のオブジェクトは同じ順番どうしで重ねる。tag などは日本語版のものを引き継ぐ）
function mergeLocale(base, over) {
  if (over === undefined) return base;
  if (Array.isArray(base) && Array.isArray(over)) {
    if (base.some((v) => v && typeof v === 'object')) {
      return over.map((v, i) => (base[i] && typeof base[i] === 'object' ? mergeLocale(base[i], v) : v));
    }
    return over;
  }
  if (base && typeof base === 'object' && over && typeof over === 'object' && !Array.isArray(over)) {
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = mergeLocale(base[k], v);
    return out;
  }
  return over;
}

const state = {
  lang: detectLang(),
  baseSite: {},
  site: {},
  items: [],     // すべて（新しい順）
  visible: [],   // フィルター後
  filter: 'all',
  viewList: [],  // 拡大表示中の一覧
  index: -1,     // 拡大表示中のインデックス
};

// ---------- 小さな道具 ----------

function el(tag, props = {}, children = []) {
  const { dataset, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(node.dataset, dataset);
  for (const c of [].concat(children)) if (c != null) node.append(c);
  return node;
}
function parseDate(iso) {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? { y: +m[1], mo: +m[2], d: +m[3], h: m[4], mi: m[5] } : null;
}
const formatDate = (iso) => {
  const p = parseDate(iso);
  return p ? `${p.y}.${String(p.mo).padStart(2, '0')}.${String(p.d).padStart(2, '0')}  ${p.h}:${p.mi}` : '';
};
const monthKey = (iso) => {
  const p = parseDate(iso);
  return p ? `${p.y}.${String(p.mo).padStart(2, '0')}` : 'Undated';
};
const formatDuration = (sec) =>
  sec == null ? '' : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const rand = (min, max) => min + Math.random() * (max - min);
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// ========== 1. ヒーロー ==========

// --- 巨大ロゴ: 1文字ずつ下からせり上がる ---
function buildWordmark(text) {
  const wm = $('#wordmark');
  wm.setAttribute('aria-label', text);
  wm.replaceChildren(
    ...[...text].map((ch, i) => {
      const c = el('span', { className: 'char', textContent: ch });
      c.style.transitionDelay = `${0.15 + i * 0.07}s`;
      return el('span', { className: 'mask', ariaHidden: 'true' }, c);
    })
  );
}

// --- 写真カードの山 ---
const stack = {
  cards: [],   // [0] が一番上
  timer: null,
  busy: false,
  visible: true,
};

function layoutStack() {
  const n = stack.cards.length;
  stack.cards.forEach((card, depth) => {
    card.style.zIndex = String(n - depth);
    card.style.setProperty('--r', `${card._rot}deg`);
    card.style.setProperty('--x', `${card._dx}px`);
    card.style.setProperty('--y', `${card._dy}px`);
    card.style.setProperty('--s', String(1 - Math.min(depth, 4) * 0.015));
  });
}

function shuffleCardPose(card, isTop) {
  // 上のカードはほぼまっすぐ、下のカードほど大きく傾ける
  card._rot = isTop ? rand(-4, 4) : rand(-11, 11);
  card._dx = isTop ? 0 : rand(-14, 14);
  card._dy = isTop ? 0 : rand(-10, 10);
}

function buildStack(photos) {
  const root = $('#stack');
  const sources = photos.length
    ? photos.slice(0, 7)
    : ['#f1e4d3', '#e9d2b4', '#f6efe6', '#dcc3a3'].map((bg) => ({ placeholder: bg }));

  stack.cards = sources.map((p, i) => {
    const card = el('div', { className: 'card' });
    if (p.placeholder) {
      card.classList.add('placeholder');
      card.style.background = p.placeholder;
      card.textContent = i === 0 ? '🐹' : '';
    } else {
      card.append(el('img', {
        src: p.src, alt: p.caption || '', decoding: 'async',
        loading: 'eager', draggable: false,
      }));
    }
    shuffleCardPose(card, i === 0);
    if (!reduceMotion) card.classList.add('pre');
    return card;
  });
  root.replaceChildren(...[...stack.cards].reverse()); // DOM順は下→上
  layoutStack();
}

// 下のカードから順に、テーブルに配るように落とす
async function dealStack() {
  // 上の数枚の写真が読み込まれるまで待つ（最大1.5秒）
  const imgs = stack.cards.slice(0, 3).map((c) => c.querySelector('img')).filter(Boolean);
  await Promise.race([Promise.allSettled(imgs.map((img) => img.decode())), wait(1500)]);
  if (reduceMotion) return;
  const fromBottom = [...stack.cards].reverse();
  for (const card of fromBottom) {
    card.getBoundingClientRect(); // 初期位置を確定させる
    card.classList.remove('pre');
    await wait(110);
  }
  await wait(700);
}

// 一番上のカードを飛ばして、山の一番下に戻す
async function cycleStack() {
  if (stack.busy || stack.cards.length < 2) return;
  stack.busy = true;
  const top = stack.cards.shift();
  top.classList.add('leaving');
  stack.cards.push(top);
  shuffleCardPose(stack.cards[0], true);
  layoutStack();
  top.style.zIndex = String(stack.cards.length + 1); // 飛んでいく間は一番手前に

  await wait(reduceMotion ? 0 : 750);

  // 見えない状態のまま一番下へ移動してから、ふわっと戻す
  top.style.transition = 'none';
  top.classList.remove('leaving');
  shuffleCardPose(top, false);
  layoutStack();
  top.style.opacity = '0';
  top.getBoundingClientRect();
  top.style.transition = '';
  top.style.opacity = '';
  stack.busy = false;
}

function startAutoCycle() {
  if (reduceMotion || stack.cards.length < 2) return;
  clearInterval(stack.timer);
  stack.timer = setInterval(() => {
    if (stack.visible && !document.hidden) cycleStack();
  }, 3000);
}

$('#stack').addEventListener('click', () => {
  cycleStack();
  startAutoCycle(); // 手でめくったらタイマーをリセット
});
$('#stack').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    $('#stack').click();
  }
});

// --- ポテの時計（ハムスターは夜行性） ---
function tickClock() {
  const now = new Date();
  const h = now.getHours();
  const awake = h >= 19 || h < 5;
  $('#clock').textContent = `${String(h).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const t = T[state.lang];
  $('#status').textContent = awake ? t.awake(state.site.name ?? '') : t.asleep(state.site.name ?? '');
  $('#status-dot').classList.toggle('awake', awake);
}

// ========== 2. About（紹介文 + 年齢） ==========

const parseYmd = (str) => {
  const m = str?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};
const daysBetween = (a, b) =>
  Math.floor((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
function fullMonths(from, to) {
  let m = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
  if (to.getDate() < from.getDate()) m--;
  return Math.max(0, m);
}

// ハムスターの月齢 → 人間の年齢（目安）。
// 生後1〜2ヶ月で大人になり、寿命は2〜3年ほど、という成長の速さをもとにした換算表。
const HUMAN_AGE_TABLE = [[0, 0], [1, 10], [2, 16], [3, 20], [6, 28], [12, 40], [18, 55], [24, 70], [30, 80], [36, 90]];
function humanAge(months) {
  const t = HUMAN_AGE_TABLE;
  if (months >= t[t.length - 1][0]) return t[t.length - 1][1] + (months - t[t.length - 1][0]) * 1.5;
  for (let i = 1; i < t.length; i++) {
    const [m0, a0] = t[i - 1];
    const [m1, a1] = t[i];
    if (months <= m1) return a0 + ((months - m0) / (m1 - m0)) * (a1 - a0);
  }
  return 0;
}

function buildAbout(site) {
  const statement = $('#statement');
  const text = site.statement ?? '';
  // スクロールに合わせて1文字ずつ色が付くように分解
  statement.setAttribute('aria-label', text);
  statement.replaceChildren(...[...text].map((ch) => el('span', { className: 'ch', textContent: ch, ariaHidden: 'true' })));

  const today = new Date();
  const birth = parseYmd(site.birthday);
  const adopted = parseYmd(site.adopted);
  const stats = [];
  if (birth) {
    const days = daysBetween(birth, today);
    const months = fullMonths(birth, today);
    const t = T[state.lang];
    stats.push(months >= 1
      ? { label: t.ageLabel, value: months, unit: t.monthsUnit(months), note: t.born(site.birthdayLabel ?? '') }
      : { label: t.ageLabel, value: days, unit: t.daysUnit(days), note: t.born(site.birthdayLabel ?? '') });
    stats.push({ label: t.human, prefix: t.approx, value: Math.round(humanAge(days / 30.44)), unit: t.yrs, note: t.humanNote });
  }
  if (adopted) {
    const d = daysBetween(adopted, today);
    stats.push({ label: T[state.lang].withUs, value: d, unit: T[state.lang].daysUnit(d), note: T[state.lang].sinceDate(site.adoptedLabel ?? '') });
  }
  stats.push(...(site.extraStats ?? []));

  $('#stats').replaceChildren(...stats.map((st) =>
    el('div', { className: 'stat reveal' }, [
      el('p', { className: 'stat-label', textContent: st.label }),
      el('p', { className: 'stat-num' }, [
        st.prefix ? el('small', { className: 'pre', textContent: st.prefix }) : null,
        el('span', { className: 'num', textContent: String(st.value), dataset: { to: String(st.value) } }),
        st.unit ? el('small', { textContent: st.unit }) : null,
      ]),
      st.note ? el('p', { className: 'stat-note', textContent: st.note }) : null,
    ])
  ));
  $('#age-note').textContent = birth ? T[state.lang].ageNote : '';
}

// 数字をカウントアップ
function countUp(node) {
  const to = Number(node.dataset.to);
  if (!Number.isFinite(to) || reduceMotion) return;
  const start = performance.now();
  const dur = 1200;
  const frame = (now) => {
    const p = Math.min(1, (now - start) / dur);
    node.textContent = String(Math.round(to * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(frame);
  };
  node.textContent = '0';
  requestAnimationFrame(frame);
}

// ========== 動画 ==========

// 画面に入ったお試し版だけを再生し、外れたら止める（通信量とCPUの節約）
const movieObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = e.target;
    if (e.isIntersecting && e.intersectionRatio >= 0.5) v.play().catch(() => {});
    else v.pause();
  }
}, { threshold: [0, 0.5] });

function buildMovie(movie) {
  const videos = state.items.filter((i) => i.type === 'video');
  $('#movie').hidden = !movie || !videos.length;
  if ($('#movie').hidden) return;
  $('#movie-kicker').textContent = movie.kicker ?? 'Movie';
  $('#movie-headline').textContent = movie.headline ?? '';
  $('#movie-body').textContent = movie.body ?? '';

  // 古い順に並べる（成長の記録として）
  const list = [...videos].reverse();
  const grid = $('#movie-grid');
  grid.querySelectorAll('video').forEach((v) => movieObserver.unobserve(v));
  const makeCard = (item, i, clone = false) => {
    const ratio = item.width / item.height;
    const media = !reduceMotion && item.preview
      ? el('video', { src: item.preview, poster: item.poster ?? '', muted: true, loop: true, playsInline: true, preload: 'none', disablePictureInPicture: true })
      : el('img', { src: item.poster ?? item.thumb, alt: item.caption || '', loading: 'lazy', decoding: 'async' });
    if (media.tagName === 'VIDEO') {
      media.defaultMuted = true; // iOS で自動再生させるには muted 属性が必要
      media.setAttribute('muted', '');
      movieObserver.observe(media);
    }
    const btn = el('button', {
      type: 'button',
      className: `movie-card reveal${ratio > 1 ? ' wide' : ''}`,
      ariaLabel: [T[state.lang].video, item.caption, formatDuration(item.duration)].filter(Boolean).join(' '),
    }, [
      media,
      el('span', { className: 'movie-badge', textContent: `▶ ${formatDuration(item.duration)}` }),
    ]);
    // 縦横比に合わせて横幅を伸び縮みさせ、行の高さをそろえる
    btn.style.setProperty('--ar', ratio.toFixed(4));
    btn.style.setProperty('--d', `${(i % 4) * 0.08}s`);
    btn.addEventListener('click', () => open(list, i));
    if (clone) {
      // ループ用の複製（スマホのみ表示）。読み上げ・Tab 移動からは外す
      btn.classList.add('clone');
      btn.setAttribute('aria-hidden', 'true');
      btn.tabIndex = -1;
    }
    return btn;
  };
  const cards = list.map((item, i) => makeCard(item, i));
  // 途切れずに回り続けるよう、同じ並びをもう1周ぶん後ろにつなげる
  const clones = reduceMotion ? [] : list.map((item, i) => makeCard(item, i, true));
  grid.replaceChildren(...cards, ...clones);
  movieAuto.pos = grid.scrollLeft = 0;
  updateMovieCount();
}

// スマホのスライド表示で「何本目か」を出す（PCのグリッド表示では CSS で非表示）
function updateMovieCount() {
  const grid = $('#movie-grid');
  const n = grid.querySelectorAll('.movie-card:not(.clone)').length;
  const first = grid.firstElementChild;
  if (!n || !first) return;
  const step = first.offsetWidth + parseFloat(getComputedStyle(grid).columnGap || '0');
  const i = Math.round(grid.scrollLeft / (step || 1)) % n;
  $('#movie-count').textContent = `${i + 1} / ${n}`;
}
$('#movie-grid').addEventListener('scroll', () => requestAnimationFrame(updateMovieCount), { passive: true });

// スマホのスライドを、左へゆっくり流し続ける（メリーゴーランドのように一周したら先頭へ戻る）
// PCのグリッド表示では横スクロールがないので何もしない
const movieAuto = { visible: false, pausedUntil: 0, pos: 0, last: 0 };
const MOVIE_SPEED = 24;       // 流れる速さ（px/秒）
const MOVIE_IDLE_MS = 3000;   // 指で触ったあと、再び流れ始めるまでの時間
function startMovieAuto() {
  if (reduceMotion) return;
  const grid = $('#movie-grid');
  const frame = (now) => {
    requestAnimationFrame(frame);
    const dt = Math.min(now - (movieAuto.last || now), 100) / 1000;
    movieAuto.last = now;
    const clone = grid.querySelector('.clone');
    if (!clone || grid.scrollWidth <= grid.clientWidth + 4) return;           // スライド表示でない
    if (!movieAuto.visible || document.hidden || viewer.open) return;          // 見えていない・拡大表示中
    const loop = clone.offsetLeft - grid.firstElementChild.offsetLeft;        // 1周ぶんの長さ
    if (Date.now() < movieAuto.pausedUntil) {                                 // 操作中は指に任せる
      movieAuto.pos = grid.scrollLeft;
      return;
    }
    movieAuto.pos += MOVIE_SPEED * dt;
    if (movieAuto.pos >= loop) movieAuto.pos -= loop;                         // 複製に入ったら継ぎ目なく先頭へ
    grid.scrollLeft = movieAuto.pos;
  };
  requestAnimationFrame(frame);
}
for (const ev of ['touchstart', 'touchmove', 'pointerdown', 'wheel']) {
  $('#movie-grid').addEventListener(ev, () => (movieAuto.pausedUntil = Date.now() + MOVIE_IDLE_MS), { passive: true });
}
new IntersectionObserver(([e]) => (movieAuto.visible = e.isIntersecting), { threshold: 0.4 }).observe($('#movie-grid'));

// ========== 3. 食べ物 ==========

function buildFood(food) {
  if (!food) return ($('#food').hidden = true);
  $('#food-headline').textContent = food.headline ?? '';
  for (const key of ['likes', 'dislikes']) {
    const list = food[key] ?? [];
    $(`#${key}`).replaceChildren(...list.map((name) => el('li', { textContent: name })));
    $(`#${key}-count`).textContent = list.length || '';
  }
  $('#food-note').textContent = food.note ?? '';
}

// ========== 4. 性格 ==========

function buildTraits(traits = []) {
  $('#traits').hidden = !traits.length;
  $('#traits').replaceChildren(...traits.map((t) => {
    // "tag" が指定されていれば、そのタグの写真を横に添える
    const photos = t.tag ? state.items.filter((i) => (i.tags ?? []).includes(t.tag)) : [];
    const text = el('div', { className: 'trait-text' }, [
      el('p', { className: 'kicker reveal', textContent: t.kicker ?? '' }),
      el('h2', { className: 'headline reveal', textContent: t.title ?? '' }),
      el('p', { className: 'lead reveal', textContent: t.body ?? '' }),
    ]);
    const figure = photos.length
      ? el('div', { className: 'trait-photos' }, photos.slice(0, 2).map((item, i) => {
          const landscape = item.width > item.height;
          const btn = el('button', { type: 'button', className: `trait-photo reveal${landscape ? ' landscape' : ''}`, ariaLabel: item.caption || t.kicker || T[state.lang].photo },
            el('img', { src: item.src, alt: item.caption || '', loading: 'lazy', decoding: 'async' }));
          btn.style.aspectRatio = `${item.width} / ${item.height}`;
          btn.style.setProperty('--d', `${0.15 + i * 0.1}s`);
          btn.addEventListener('click', () => open(photos, i));
          return btn;
        }))
      : null;
    return el('article', { className: `trait${figure ? ' has-photo' : ''}` }, [text, figure]);
  }));
}

// ========== 5. どこでも寝る ==========

function buildSleep(sleep) {
  if (!sleep) return ($('#sleep').hidden = true);
  $('#sleep-headline').textContent = sleep.headline ?? '';
  $('#sleep-body').textContent = sleep.body ?? '';
  const hasTag = (tag) => (i) => (i.tags ?? []).includes(tag);
  // 寝顔（古い順に眺める）→ 最後に寝起き
  const sleeping = state.items.filter(hasTag(sleep.tag ?? 'sleep')).reverse();
  const waking = sleep.wakeTag ? state.items.filter(hasTag(sleep.wakeTag)) : [];
  const items = [...sleeping, ...waking];
  const strip = $('#sleep-strip');
  if (!items.length) {
    // 写真がまだないときの仮表示
    strip.replaceChildren(...[0, 1, 2].map(() =>
      el('div', { className: 'sleep-card placeholder reveal' }, el('span', { textContent: '💤' }))
    ));
    return;
  }
  strip.replaceChildren(...items.map((item, i) => {
    const isWake = waking.includes(item);
    const caption = item.caption || (isWake ? sleep.wakeLabel ?? '' : '');
    const btn = el('button', {
      type: 'button',
      className: `sleep-card reveal${isWake ? ' wake' : ''}`,
      ariaLabel: caption || T[state.lang].sleeping(state.site.name ?? ''),
    }, [
      el('img', { src: item.src, alt: caption, loading: 'lazy', decoding: 'async' }),
      caption ? el('span', { className: 'sleep-caption', textContent: caption }) : null,
    ]);
    btn.style.setProperty('--d', `${(i % 4) * 0.08}s`);
    btn.addEventListener('click', () => open(items, i));
    return btn;
  }));
}

// 横スクロールの矢印ボタン（マウス操作向け）
function setupStripNav() {
  const strip = $('#sleep-strip');
  const by = (d) => strip.scrollBy({ left: d * (strip.firstElementChild?.offsetWidth ?? 300) + d * 12, behavior: 'smooth' });
  $('#sleep-prev').addEventListener('click', () => by(-1));
  $('#sleep-next').addEventListener('click', () => by(1));
  const update = () => {
    $('#sleep-prev').disabled = strip.scrollLeft <= 4;
    $('#sleep-next').disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
  };
  strip.addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  update();
}

// ========== スクロール連動 ==========

let ticking = false;
let lastY = 0;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    const vh = innerHeight;
    const y = scrollY;

    // 上部バー: 下にスクロール中は隠し、上に戻すと出す
    $(".topbar").classList.toggle("hide", y > vh * 0.6 && y > lastY);
    $(".topbar").classList.toggle("solid", y > vh * 0.9);
    lastY = y;

    // ヒーロー: 写真の山はゆっくり上に、ロゴは少し下に沈む
    if (!reduceMotion && y < vh * 1.2) {
      const p = clamp01(y / vh);
      $('#stack-wrap').style.transform = `translate3d(0, ${-y * 0.25}px, 0) scale(${1 - p * 0.12}) rotate(${p * -4}deg)`;
      $('#wordmark').style.transform = `translate3d(0, ${y * 0.18}px, 0)`;
    }

    // 紹介文: 読み進めるほど文字が濃くなる
    const st = $('#statement');
    const chars = st.children;
    if (chars.length) {
      const r = st.getBoundingClientRect();
      const p = reduceMotion ? 1 : clamp01((vh * 0.85 - r.top) / (r.height + vh * 0.35));
      const lit = Math.round(p * chars.length);
      for (let i = 0; i < chars.length; i++) chars[i].classList.toggle('on', i < lit);
    }
  });
}
addEventListener('scroll', onScroll, { passive: true });
addEventListener('resize', onScroll);

// 画面外のときはカードを止める
new IntersectionObserver(([e]) => (stack.visible = e.isIntersecting)).observe($('#top'));

// 画面に入ったらふわっと表示（写真・見出し・数字）
const revealObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    e.target.classList.add('in');
    e.target.querySelectorAll('.num').forEach(countUp);
    revealObserver.unobserve(e.target);
  }
}, { rootMargin: '0px 0px -8% 0px' });
const observeReveals = (root = document) =>
  root.querySelectorAll('.reveal:not(.in), .tile:not(.in)').forEach((n) => revealObserver.observe(n));

// ========== 3. アルバム ==========

function render() {
  state.visible = state.filter === 'all' ? state.items : state.items.filter((i) => i.type === state.filter);

  const groups = new Map();
  state.visible.forEach((item, index) => {
    const key = monthKey(item.date);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ item, index });
  });

  const sections = [...groups].map(([month, entries]) =>
    el('section', { className: 'month' }, [
      el('div', { className: 'month-label' }, [
        el('h3', { className: 'month-title', textContent: month }),
        el('p', { className: 'month-count', textContent: `${entries.length} items` }),
      ]),
      el('div', { className: 'grid' }, entries.map(({ item, index }, i) => tile(item, index, i))),
    ])
  );

  $('#gallery').replaceChildren(...sections);
  $('#empty').hidden = state.visible.length > 0;
  observeReveals($('#gallery'));
}

function tile(item, index, i) {
  const label = [item.type === 'video' ? T[state.lang].video : T[state.lang].photo, item.caption, formatDate(item.date)].filter(Boolean).join(' ');
  const btn = el('button', { type: 'button', className: 'tile', ariaLabel: label }, [
    el('img', { src: item.thumb, alt: item.caption || '', loading: 'lazy', decoding: 'async', width: 500, height: 500 }),
    item.type === 'video' ? el('span', { className: 'badge', textContent: `▶ ${formatDuration(item.duration)}`.trim() }) : null,
  ]);
  btn.style.setProperty('--d', `${(i % 6) * 0.05}s`);
  btn.addEventListener('click', () => open(state.visible, index));
  return btn;
}

function updateCounts() {
  const count = { all: state.items.length, photo: 0, video: 0 };
  for (const i of state.items) count[i.type]++;
  $('#total').textContent = count.all ? `(${count.all})` : '';
  document.querySelectorAll('[data-filter]').forEach((b) => {
    b.querySelector('.count')?.remove();
    if (count[b.dataset.filter]) b.append(el('span', { className: 'count', textContent: count[b.dataset.filter] }));
  });
  $('.filters').hidden = count.video === 0 || count.photo === 0;
}

document.querySelectorAll('[data-filter]').forEach((btn) =>
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    render();
  })
);

// ========== 拡大表示 ==========

const viewer = $('#viewer');
const stage = $('#viewer-stage');

function open(list, index) {
  const item = list[index];
  if (!item) return;
  state.viewList = list;
  state.index = index;

  const media =
    item.type === 'video'
      ? el('video', { src: item.src, poster: item.poster ?? '', controls: true, playsInline: true, autoplay: true, muted: true, preload: 'metadata' })
      : el('img', { src: item.src, alt: item.caption || '', width: item.width, height: item.height });
  stage.replaceChildren(media);

  $('#viewer-caption').textContent = item.caption || '';
  $('#viewer-date').textContent = formatDate(item.date);
  $('#viewer-prev').disabled = index <= 0;
  $('#viewer-next').disabled = index >= list.length - 1;

  history.replaceState(null, '', `#${item.id}`);
  if (!viewer.open) viewer.showModal();

  for (const n of [list[index - 1], list[index + 1]]) {
    if (n?.type === 'photo') new Image().src = n.src;
  }
}

const step = (d) => {
  const next = state.index + d;
  if (next >= 0 && next < state.viewList.length) open(state.viewList, next);
};

$('#viewer-prev').addEventListener('click', () => step(-1));
$('#viewer-next').addEventListener('click', () => step(1));
$('#viewer-close').addEventListener('click', () => viewer.close());

viewer.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLVideoElement && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});
viewer.addEventListener('click', (e) => {
  if (e.target === viewer || e.target === stage || e.target.closest('.viewer-info')) viewer.close();
});
viewer.addEventListener('close', () => {
  stage.replaceChildren();
  state.index = -1;
  history.replaceState(null, '', location.pathname + location.search);
});

let touchStart = null;
stage.addEventListener('touchstart', (e) => {
  if (e.touches.length === 1) touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });
stage.addEventListener('touchend', (e) => {
  if (!touchStart || e.changedTouches.length !== 1) return;
  const dx = e.changedTouches[0].clientX - touchStart.x;
  const dy = e.changedTouches[0].clientY - touchStart.y;
  touchStart = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
});

// URL の #id から直接開く（特定の写真をリンクで共有できる）
function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) return false;
  const index = state.visible.findIndex((i) => i.id === id);
  if (index < 0) return false;
  open(state.visible, index);
  return true;
}

// ========== 起動 ==========

function applySite(site) {
  const nameEn = site.nameEn || 'Pote';
  const name = site.name || nameEn;
  document.title = site.title || nameEn;
  if (site.description) document.querySelector('meta[name="description"]').content = site.description;
  document.querySelectorAll('[data-bind="nameEn"]').forEach((n) => (n.textContent = nameEn));
  document.querySelectorAll('[data-bind="name"]').forEach((n) => (n.textContent = name));
  buildWordmark(nameEn);

  const intro = $('#hero-intro');
  intro.replaceChildren(el('strong', { textContent: nameEn }), ` — ${site.intro ?? ''}`);

  const year = new Date().getFullYear();
  const since = Number(site.since) || year;
  $('#since').textContent = since < year ? `${since}–${String(year).slice(-2)}` : String(year);
  buildAbout(site);
}

// 言語に合わせて、文章のある部分をすべて作り直す（写真の山はそのまま）
function applyLang() {
  const lang = state.lang;
  const t = T[lang];
  const { en, ...base } = state.baseSite;
  state.site = lang === 'en' ? mergeLocale(base, en) : base;

  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach((n) => (n.textContent = t[n.dataset.i18n]));
  document.querySelectorAll('[data-i18n-aria]').forEach((n) => n.setAttribute('aria-label', t[n.dataset.i18nAria]));
  const toggle = $('#lang-toggle');
  toggle.textContent = t.switchTo;
  toggle.setAttribute('aria-label', t.switchLabel);
  if (state.loadFailed) $('#empty').textContent = t.loadError;

  applySite(state.site);
  tickClock();
  buildMovie(state.site.movie);
  buildFood(state.site.food);
  buildTraits(state.site.traits);
  buildSleep(state.site.sleep);
  updateCounts();
  render();
  observeReveals();
  $('#sleep-strip').dispatchEvent(new Event('scroll'));
}

$('#lang-toggle').addEventListener('click', () => {
  state.lang = state.lang === 'ja' ? 'en' : 'ja';
  try { localStorage.setItem('lang', state.lang); } catch {}
  const url = new URL(location.href);
  url.searchParams.set('lang', state.lang);
  history.replaceState(null, '', url);
  applyLang();
  onScroll();
});

async function init() {
  $('#year').textContent = new Date().getFullYear();
  try {
    const res = await fetch('media.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    state.baseSite = data.site ?? {};
    state.items = (data.items ?? []).slice().sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  } catch (err) {
    console.error(err);
    state.loadFailed = true;
  }

  applyLang();
  setInterval(tickClock, 30_000);

  // ヒーローの写真: "featured": true のもの。なければタグなしの写真から毎回ランダムに
  const photos = state.items.filter((i) => i.type === 'photo');
  const featured = photos.filter((i) => i.featured);
  const everyday = photos.filter((i) => !(i.tags ?? []).length);
  buildStack(featured.length ? featured : shuffle(everyday.length ? everyday : photos));
  setupStripNav();
  startMovieAuto();
  onScroll();
  const openedFromLink = openFromHash();

  // 登場アニメーション: ロゴ → カードを配る → 紹介文
  requestAnimationFrame(() => $('#wordmark').classList.add('in'));
  await wait(reduceMotion || openedFromLink ? 0 : 350);
  await dealStack();
  $('#hero-intro').classList.add('in');
  startAutoCycle();
}

init();
