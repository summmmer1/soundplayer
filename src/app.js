{
// ================= 保存（IndexedDB） =================
const DB = (() => {
  let dbp = null;
  function open() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('tag-player', 2);
      r.onupgradeneeded = (ev) => {
        const d = r.result;
        if (ev.oldVersion < 1) {
          d.createObjectStore('files', { keyPath: 'id' });
          d.createObjectStore('positions', { keyPath: 'fileId' });
          const t = d.createObjectStore('tags', { keyPath: 'id', autoIncrement: true });
          t.createIndex('fileId', 'fileId');
        }
        // v2: 音声の中身を 8MB ずつの ArrayBuffer で保存する（キー: ファイルID|連番）
        if (ev.oldVersion < 2) d.createObjectStore('data');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function run(store, mode, fn) {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store);
      let out; const r = fn(s);
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  }
  return {
    get: (st, k) => run(st, 'readonly', (s) => s.get(k)),
    put: (st, v, k) => run(st, 'readwrite', (s) => (k === undefined ? s.put(v) : s.put(v, k))),
    keys: (st, p) => run(st, 'readonly', (s) => s.getAllKeys(IDBKeyRange.bound(p, p + '\uffff'))),
    range: (st, p) => run(st, 'readonly', (s) => s.getAll(IDBKeyRange.bound(p, p + '\uffff'))),
    delRange: (st, p) => run(st, 'readwrite', (s) => s.delete(IDBKeyRange.bound(p, p + '\uffff'))),
    del: (st, k) => run(st, 'readwrite', (s) => s.delete(k)),
    all: (st) => run(st, 'readonly', (s) => s.getAll()),
    tagsOf: (id) => run('tags', 'readonly', (s) => s.index('fileId').getAll(id)),
  };
})();

// ================= 小物 =================
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(t) {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
const store = {
  get(k, d) { try { const v = localStorage.getItem('tp.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('tp.' + k, JSON.stringify(v)); } catch (e) {} },
};
function toast(msg) {
  const el = $('toast'); el.textContent = msg; el.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2600);
}
try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}

function mimeOf(f) {
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  return { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac' }[ext] || f.type || 'audio/mpeg';
}

// ================= ライブラリ =================
// ---- 音声の中身の保存 ----
// iPhoneでは、ファイル選択で受け取った File をそのまま保存すると一時ファイルへの参照だけが残り、
// 翌日には読めなくなることがある。そこで中身を 8MB ずつ ArrayBuffer として保存する。
const PIECE = 8 * 1048576;
// これより大きいファイルは端末内に保存しない（iPhoneのメモリと保存容量に収まらないため）。
// 代わりに、開くたびにファイルを選んでもらい、タグと再生位置は名前と大きさで結び付ける
const STORE_LIMIT = 150 * 1048576;
const sessionFiles = new Map(); // このアプリを開いている間だけ使う、選んだファイル本体
const mb = (n) => (n / 1048576).toFixed(0) + 'MB';
const pieceKey = (id, i) => id + '|' + String(i).padStart(5, '0');
async function saveData(id, blob, onProgress) {
  const n = Math.ceil(blob.size / PIECE);
  await DB.delRange('data', id + '|');
  for (let i = 0; i < n; i++) {
    const buf = await blob.slice(i * PIECE, Math.min(blob.size, (i + 1) * PIECE)).arrayBuffer();
    await DB.put('data', buf, pieceKey(id, i));
    if (onProgress) onProgress((i + 1) / n);
  }
  // 書き込めたか確認（中身は読み戻さず、件数だけ数える。大きいファイルでメモリを使い切らないため）
  const keys = await DB.keys('data', id + '|');
  if (keys.length !== n) throw new Error('保存した音声の件数が一致しません');
  return n;
}
async function loadData(rec) {
  const type = mimeOf(rec);
  if (rec.pieces) {
    const parts = await DB.range('data', rec.id + '|');
    const total = parts.reduce((a, b) => a + b.byteLength, 0);
    if (parts.length !== rec.pieces || total !== rec.size) return null;
    return new Blob(parts, { type });
  }
  // 古い形式（File をそのまま保存）からの移行。読めればこの機会に新形式で保存し直す
  if (rec.blob && rec.size <= STORE_LIMIT) {
    try {
      const buf = await rec.blob.arrayBuffer();
      if (buf.byteLength !== rec.size) return null;
      const b = new Blob([buf], { type });
      try { rec.pieces = await saveData(rec.id, b); delete rec.blob; await DB.put('files', rec); } catch (e) {}
      return b;
    } catch (e) { return null; }
  }
  return null;
}

async function addFiles(list) {
  let last = null;
  const files = await DB.all('files');
  for (const f of list) {
    // 同じファイルを選び直したときは音声だけ入れ替える（タグと再生位置はそのまま）。
    // iPhoneは選び直すと更新日時が変わることがあるので、名前と大きさが同じなら同じファイルとみなす
    const old = files.find((r) => r.id === [f.name, f.size, f.lastModified].join('|')) || files.find((r) => r.name === f.name && r.size === f.size);
    const rec = old ? { ...old, type: f.type } : { id: [f.name, f.size, f.lastModified].join('|'), name: f.name, size: f.size, type: f.type, added: Date.now(), duration: 0 };
    delete rec.blob;
    sessionFiles.set(rec.id, f);
    if (f.size <= STORE_LIMIT) {
      try { rec.pieces = await saveData(rec.id, f, (p) => toast('保存中… ' + Math.round(p * 100) + '%')); rec.external = false; }
      catch (e) { console.error(e); await DB.delRange('data', rec.id + '|').catch(() => {}); rec.pieces = 0; rec.external = true; }
    } else {
      await DB.delRange('data', rec.id + '|').catch(() => {});
      rec.pieces = 0; rec.external = true;
    }
    try { await DB.put('files', rec); } catch (e) { toast('保存できませんでした: ' + e.message); continue; }
    if (rec.external) toast(`${mb(f.size)}と大きいので、音声は保存せずに再生します（タグと再生位置は保存されます）`);
    last = rec;
  }
  await renderLibrary();
  if (last && list.length === 1) openPlayer(last.id);
}

async function renderLibrary() {
  const [files, poss, tags] = await Promise.all([DB.all('files'), DB.all('positions'), DB.all('tags')]);
  files.sort((a, b) => (b.opened || b.added) - (a.opened || a.added));
  const posMap = Object.fromEntries(poss.map((p) => [p.fileId, p.t]));
  $('lib-list').innerHTML = files.length ? files.map((f) => {
    const pos = posMap[f.id] || 0, dur = f.duration || 0, n = tags.filter((t) => t.fileId === f.id).length;
    return `<li><button class="item" data-open="${esc(f.id)}">
      <span class="iname">${esc(f.name)}</span>
      <span class="imeta"><span class="nw">${pos > 1 ? '続きから ' + fmt(pos) : '未再生'}${dur ? ' / ' + fmt(dur) : ''}</span>${n ? `<span class="badge">タグ ${n}</span>` : ''}${f.external && !sessionFiles.has(f.id) ? '<span class="badge">開くときにファイルを選択</span>' : ''}</span>
      <span class="ibar"><i style="width:${dur ? Math.min(100, pos / dur * 100) : 0}%"></i></span>
    </button></li>`;
  }).join('') : '<li class="empty">まだ音声がありません。「音声を追加」からMP3やWAVを選んでください。</li>';
  try {
    const est = await navigator.storage.estimate();
    $('storage').textContent = `使用中 ${(est.usage / 1048576).toFixed(0)}MB / 上限の目安 ${(est.quota / 1073741824).toFixed(1)}GB`;
  } catch (e) { $('storage').textContent = ''; }
}

// ================= プレイヤー =================
const audio = $('audio');
let cur = null; // { file, tags, url }
let pendingSeek = null, lastSave = 0, editing = null, rate = store.get('rate', 1);

const curTime = () => (pendingSeek !== null ? pendingSeek : audio.currentTime || 0);
const curDur = () => (cur ? (isFinite(audio.duration) && audio.duration > 0 ? audio.duration : cur.file.duration) : 0);

async function openPlayer(id) {
  await closePlayer();
  const file = await DB.get('files', id);
  if (!file) return;
  file.opened = Date.now(); DB.put('files', file);
  const pos = await DB.get('positions', id);
  // iPhoneのSafariは、保存領域(IndexedDB)の音声をそのまま再生すると、最初だけ鳴って続きが読めず無音になることがある。
  // そこで開くたびにメモリへ読み込み、形式(MIME)も明示してから再生する。
  let playable = null;
  const sf = sessionFiles.get(id);
  if (sf) playable = sf.slice(0, sf.size, mimeOf(file));   // 選んだばかりのファイルはそのまま再生（メモリに読み込まない）
  else if (file.pieces || file.blob) { toast('読み込み中…'); try { playable = await loadData(file); } catch (e) { playable = null; } }
  cur = { file, tags: await DB.tagsOf(id), url: playable ? URL.createObjectURL(playable) : '' };
  $('lib').hidden = true; $('player').hidden = false;
  $('p-name').textContent = file.name;
  editing = null; inlineEdit = null; renderForm(); $('audio-msg').hidden = true; fineDragging = false;
  $('relink').hidden = !!playable;
  if (!playable) {
    $('relink-msg').textContent = file.external
      ? `大きいファイル（${mb(file.size)}）なので、音声は保存していません。iPhoneの中の「${file.name}」を選ぶと、続きから再生できます。`
      : `保存してある音声が読めなくなっていました。iPhoneの中の「${file.name}」を選び直すと、タグはそのままで続きから再生できます。`;
  }
  pendingSeek = pos ? pos.t : 0;
  if (cur.url) audio.src = cur.url;
  audio.playbackRate = audio.defaultPlaybackRate = rate;
  audio.load();
  updateMedia(); renderTags(); renderTime(); renderPlay();
  window.scrollTo(0, 0);
}

async function closePlayer() {
  if (!cur) return;
  savePos(); audio.pause();
  URL.revokeObjectURL(cur.url);
  audio.removeAttribute('src'); audio.load();
  cur = null; pendingSeek = null;
}

audio.addEventListener('loadedmetadata', () => {
  if (pendingSeek !== null) { try { audio.currentTime = pendingSeek; } catch (e) {} pendingSeek = null; }
  audio.playbackRate = rate;
  if (cur && isFinite(audio.duration) && Math.abs((cur.file.duration || 0) - audio.duration) > 1) { cur.file.duration = audio.duration; DB.put('files', cur.file); }
  renderTime(); renderMarkers();
});
audio.addEventListener('error', () => {
  if (!cur || !audio.getAttribute('src')) return;
  const code = audio.error ? audio.error.code : 0;
  const why = { 1: '中断されました', 2: '読み込み中に通信エラー', 3: 'デコードできません', 4: '形式に対応していないか、保存した音声が読めません' }[code] || '原因不明';
  showAudioProblem(`音声を読み込めませんでした（${why}・コード${code}）。一覧に戻り「音声を追加」で同じファイルを選び直すと、タグはそのままで直ります。`);
});
function showAudioProblem(msg) { const el = $('audio-msg'); el.textContent = msg; el.hidden = false; }
audio.addEventListener('playing', () => { $('audio-msg').hidden = true; });
audio.addEventListener('timeupdate', () => { renderTime(); if (Date.now() - lastSave > 3000) savePos(); });
audio.addEventListener('play', () => { renderPlay(); updatePosState(); });
audio.addEventListener('pause', () => { renderPlay(); savePos(); });
audio.addEventListener('seeked', () => { savePos(); updatePosState(); });
audio.addEventListener('ended', () => { renderPlay(); savePos(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) savePos(); });
window.addEventListener('pagehide', savePos);

function savePos() {
  if (!cur) return;
  lastSave = Date.now();
  DB.put('positions', { fileId: cur.file.id, t: curTime(), updated: Date.now() }).catch(() => {});
}
function play() {
  const p = audio.play();
  if (p && p.catch) p.catch((e) => {
    if (e.name === 'AbortError') return;
    showAudioProblem(e.name === 'NotAllowedError' ? '再生を始められませんでした。もう一度▶を押してください。' : `再生できませんでした（${e.name}: ${e.message || ''}）。一覧に戻り「音声を追加」で同じファイルを選び直してください。`);
  });
}
function seek(t) {
  const d = curDur();
  t = Math.max(0, d ? Math.min(d, t) : t);
  if (audio.readyState >= 1) audio.currentTime = t; else pendingSeek = t;
  renderTime(); savePos();
}

// ロック画面の操作
function updateMedia() {
  if (!('mediaSession' in navigator) || !cur) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: cur.file.name.replace(/\.[^.]+$/, ''), artist: 'タグプレイヤー' });
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', () => play());
    ms.setActionHandler('pause', () => audio.pause());
    ms.setActionHandler('seekbackward', (d) => seek(curTime() - (d.seekOffset || 15)));
    ms.setActionHandler('seekforward', (d) => seek(curTime() + (d.seekOffset || 15)));
    try { ms.setActionHandler('seekto', (d) => seek(d.seekTime)); } catch (e) {}
    try { ms.setActionHandler('previoustrack', null); ms.setActionHandler('nexttrack', null); } catch (e) {}
  } catch (e) {}
}
function updatePosState() {
  try {
    const d = curDur();
    if (navigator.mediaSession && navigator.mediaSession.setPositionState && d > 0)
      navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.min(d, curTime()) });
  } catch (e) {}
}

// ---------- 表示 ----------
function renderTime() {
  if (!cur) return;
  const t = curTime(), d = curDur();
  $('t-cur').textContent = fmt(t);
  $('t-dur').textContent = d ? fmt(d) : '--:--';
  const sk = $('seek');
  if (document.activeElement !== sk) { sk.max = Math.max(1, Math.floor(d)); sk.value = Math.floor(t); }
  sk.style.setProperty('--p', (d ? t / d * 100 : 0) + '%');
  renderFine(t, d);
  $('tag-add-t').textContent = fmt(t);
  let active = -1;
  cur.tags.forEach((c, i) => { if (c.t <= t + 0.5 && (active < 0 || c.t >= cur.tags[active].t)) active = i; });
  document.querySelectorAll('#tag-list li').forEach((li) => li.classList.toggle('now', +li.dataset.i === active));
}
// 細かく調整するバー: 真ん中が今の位置、左右が前後5分。指を離した位置へ移動し、また真ん中に戻る
let fineDragging = false, fineBase = 0;
function renderFine(t, d) {
  const f = $('fine');
  if (!fineDragging) { fineBase = t; f.value = 0; }
  const off = +f.value, target = Math.max(0, Math.min(d || Infinity, fineBase + off));
  $('fine-now').textContent = fineDragging ? (off >= 0 ? '+' : '−') + fmt(Math.abs(off)) + ' → ' + fmt(target) : '';
  $('fine-a').textContent = fmt(Math.max(0, fineBase - 300));
  $('fine-b').textContent = fmt(d ? Math.min(d, fineBase + 300) : fineBase + 300);
}
function parseTime(str) {
  const p = String(str).trim().replace(/[：.]/g, ':').split(':').filter((v) => v !== '').map(Number);
  if (!p.length || p.some((v) => isNaN(v) || v < 0)) return null;
  return p.reduce((a, v) => a * 60 + v, 0);
}
function renderPlay() {
  const playing = !audio.paused;
  $('b-play').setAttribute('aria-label', playing ? '一時停止' : '再生');
  $('b-play').innerHTML = playing
    ? '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.9l10-6.5a1 1 0 0 0 0-1.7l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>';
}
function renderMarkers() {
  const d = curDur();
  $('marks').innerHTML = d ? cur.tags.map((c) => `<i style="left:${Math.min(100, c.t / d * 100)}%"></i>`).join('') : '';
}

// ---------- タグ ----------
function renderTags() {
  if (!cur) return;
  cur.tags.sort((a, b) => a.t - b.t);
  $('tag-count').textContent = cur.tags.length;
  $('tag-list').innerHTML = cur.tags.length ? cur.tags.map((c, i) => inlineEdit && inlineEdit.id === c.id ? `<li data-i="${i}" class="editing">
    <div class="iedit">
      <div class="ftime"><span class="num">${fmt(inlineEdit.t)}</span>
        <button class="chip" data-inudge="-5">−5秒</button><button class="chip" data-inudge="5">+5秒</button><button class="chip" data-inow="1">今の位置</button></div>
      <input class="ititle" type="text" value="${esc(inlineEdit.title)}" enterkeyhint="done" autocomplete="off" aria-label="タイトル">
      <div class="row"><button class="btn pink" data-isave="1">保存</button><button class="btn ghost" data-icancel="1">やめる</button></div>
    </div>
  </li>` : `<li data-i="${i}">
    <button class="tjump" data-jump="${i}" aria-label="${esc(fmt(c.t))}から再生"><span class="ttime">${fmt(c.t)}</span><span class="ttitle">${esc(c.title)}</span></button>
    <span class="tact"><button class="link" data-edit="${i}">編集</button><button class="link danger" data-del="${i}">削除</button></span>
  </li>`).join('') : '<li class="empty">一時停止して「タグを付ける」を押すと、その位置にタイトルを付けられます。タグを押すとそこから再生します。</li>';
  renderMarkers(); renderTime();
}
let inlineEdit = null;
function keepTitle() { const inp = $('tag-list').querySelector('.ititle'); if (inp && inlineEdit) inlineEdit.title = inp.value; }
async function saveInline() {
  keepTitle();
  const title = inlineEdit.title.trim();
  if (!title) { toast('タイトルを入力してください'); return; }
  await DB.put('tags', { id: inlineEdit.id, fileId: cur.file.id, t: inlineEdit.t, title, created: inlineEdit.created || Date.now() });
  cur.tags = await DB.tagsOf(cur.file.id);
  inlineEdit = null; renderTags();
}
function openForm(tag) {
  if (!tag && !audio.paused) audio.pause();
  editing = tag ? { ...tag } : { t: curTime(), title: '' };
  renderForm();
  setTimeout(() => $('tag-title').focus(), 30);
}
function renderForm() {
  $('tag-form').hidden = !editing;
  $('b-tag').hidden = !!editing;
  if (!editing) return;
  $('tag-ftime').textContent = fmt(editing.t);
  if ($('tag-title').value !== editing.title) $('tag-title').value = editing.title;
}
async function saveTag() {
  const title = $('tag-title').value.trim();
  if (!title) { toast('タイトルを入力してください'); $('tag-title').focus(); return; }
  const rec = { fileId: cur.file.id, t: editing.t, title, created: editing.created || Date.now() };
  if (editing.id) rec.id = editing.id;
  await DB.put('tags', rec);
  cur.tags = await DB.tagsOf(cur.file.id);
  editing = null; $('tag-title').value = '';
  renderForm(); renderTags();
}
const exportText = () => cur.file.name + '\n' + cur.tags.map((c) => fmt(c.t) + '  ' + c.title).join('\n');

// ファイルを選び直して再生（大きいファイル・読めなくなったファイル用）
$('relink-input').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !cur) return;
  if (f.size !== cur.file.size) { toast(`大きさが違います（選んだファイル ${mb(f.size)} / 元のファイル ${mb(cur.file.size)}）。同じファイルを選んでください`); return; }
  sessionFiles.set(cur.file.id, f);
  if (f.size <= STORE_LIMIT) { try { cur.file.pieces = await saveData(cur.file.id, f); cur.file.external = false; delete cur.file.blob; await DB.put('files', cur.file); } catch (err) {} }
  openPlayer(cur.file.id);
});

// ================= 操作 =================
$('f-input').addEventListener('change', (e) => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) addFiles(fs); });
$('lib-list').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) openPlayer(b.dataset.open); });
$('b-back').addEventListener('click', async () => { await closePlayer(); $('player').hidden = true; $('lib').hidden = false; renderLibrary(); });
$('b-play').addEventListener('click', () => (audio.paused ? play() : audio.pause()));
document.querySelectorAll('[data-skip]').forEach((b) => b.addEventListener('click', () => seek(curTime() + +b.dataset.skip)));
$('seek').addEventListener('input', (e) => { $('t-cur').textContent = fmt(+e.target.value); });
$('seek').addEventListener('change', (e) => { seek(+e.target.value); e.target.blur(); });
const fineStart = () => { if (!fineDragging) { fineDragging = true; fineBase = curTime(); } };
$('fine').addEventListener('pointerdown', fineStart);
$('fine').addEventListener('touchstart', fineStart, { passive: true });
const fineEnd = () => setTimeout(() => { if (fineDragging && +$('fine').value === 0) { fineDragging = false; renderTime(); } }, 50);
['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach((ev) => $('fine').addEventListener(ev, fineEnd));
$('fine').addEventListener('input', () => { fineStart(); $('t-cur').textContent = fmt(Math.max(0, fineBase + +$('fine').value)); renderFine(fineBase, curDur()); });
$('fine').addEventListener('change', (e) => { const t = fineBase + +e.target.value; fineDragging = false; seek(t); e.target.blur(); });
// 時間を直接入力して移動
$('t-cur').addEventListener('click', () => { $('jump-form').hidden = false; $('jump-input').value = fmt(curTime()); $('jump-input').focus(); $('jump-input').select(); });
$('jump-cancel').addEventListener('click', () => { $('jump-form').hidden = true; });
$('jump-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = parseTime($('jump-input').value);
  if (t === null) { toast('1:23:45 や 12:30 の形で入力してください'); return; }
  if (curDur() && t > curDur()) { toast('音声の長さ（' + fmt(curDur()) + '）を超えています'); return; }
  seek(t); $('jump-form').hidden = true; $('jump-input').blur();
});
$('rate').value = String(rate);
$('rate').addEventListener('change', (e) => { rate = +e.target.value; store.set('rate', rate); audio.playbackRate = audio.defaultPlaybackRate = rate; updatePosState(); });
$('b-tag').addEventListener('click', () => openForm(null));
$('tag-title').addEventListener('input', (e) => { if (editing) editing.title = e.target.value; });
$('tag-title').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveTag(); } });
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => { editing.t = Math.max(0, editing.t + +b.dataset.nudge); renderForm(); }));
$('tag-save').addEventListener('click', saveTag);
$('tag-cancel').addEventListener('click', () => { editing = null; renderForm(); });
$('tag-list').addEventListener('keydown', (e) => { if (e.target.classList.contains('ititle') && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveInline(); } });
$('tag-list').addEventListener('click', async (e) => {
  const j = e.target.closest('[data-jump]'), ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
  if (j) { seek(cur.tags[+j.dataset.jump].t); play(); }
  if (ed) {
    // その行の中で編集する（画面はスクロールさせない）
    const c = cur.tags[+ed.dataset.edit];
    inlineEdit = { id: c.id, t: c.t, title: c.title, created: c.created };
    renderTags();
    const inp = $('tag-list').querySelector('.ititle');
    if (inp) { inp.focus({ preventScroll: true }); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
  if (e.target.closest('[data-inudge]')) { inlineEdit.t = Math.max(0, inlineEdit.t + +e.target.closest('[data-inudge]').dataset.inudge); keepTitle(); renderTags(); }
  if (e.target.closest('[data-inow]')) { inlineEdit.t = curTime(); keepTitle(); renderTags(); }
  if (e.target.closest('[data-icancel]')) { inlineEdit = null; renderTags(); }
  if (e.target.closest('[data-isave]')) saveInline();
  if (dl) {
    if (dl.dataset.sure) { await DB.del('tags', cur.tags[+dl.dataset.del].id); cur.tags = await DB.tagsOf(cur.file.id); renderTags(); }
    else { dl.dataset.sure = '1'; dl.textContent = 'もう一度押すと削除'; setTimeout(() => { if (dl.isConnected) { delete dl.dataset.sure; dl.textContent = '削除'; } }, 3000); }
  }
});
$('b-export').addEventListener('click', () => { $('ex-box').hidden = !$('ex-box').hidden; $('ex-text').value = exportText(); });
$('b-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(exportText()); toast('コピーしました'); }
  catch (e) { $('ex-text').select(); toast('テキストを選択しました。長押しでコピーしてください'); }
});
$('b-delfile').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'もう一度押すと、音声とタグを全部削除'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'このファイルを削除'; }, 4000); return; }
  const id = cur.file.id;
  await closePlayer();
  await DB.del('files', id); await DB.del('positions', id); await DB.delRange('data', id + '|');
  for (const t of await DB.tagsOf(id)) await DB.del('tags', t.id);
  b.textContent = 'このファイルを削除'; delete b.dataset.sure;
  $('player').hidden = true; $('lib').hidden = false; renderLibrary();
});

renderPlay();
renderLibrary().catch((e) => { $('lib-list').innerHTML = '<li class="empty">この環境では保存機能が使えません: ' + esc(e.message) + '</li>'; });
}
