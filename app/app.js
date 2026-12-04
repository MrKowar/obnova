/* Обнова — заметки с идеями обновлений + ИИ, который делает из них ТЗ, код и макеты.
   Один и тот же код работает на ПК (через локальный сервер) и на Android (Capacitor). */
'use strict';

// ================= константы =================
const KINDS = { feature: '✨ Функция', improve: '⚡ Улучшение', design: '🎨 Дизайн', bug: '🐞 Баг' };
const STATUSES = { idea: '💡 Идея', planned: '📌 В планах', progress: '🔨 В работе', done: '✅ Готово' };
const PRIOS = { 1: '↓ Низкий', 2: '• Средний', 3: '🔥 Высокий' };
const DEFAULT_SETTINGS = {
  id: 'settings', type: 'settings',
  baseUrl: 'https://api.freepay.space/v1', apiKey: '', model: 'gpt-4o-mini',
  sendImages: true, rules: '', updatedAt: 0,
};

const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const onServer = !isNative && /^https?:$/.test(location.protocol);
const $ = (s, el = document) => el.querySelector(s);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ================= хранилище (IndexedDB) =================
let idb;
function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('obnova', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('records', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function idbAll() {
  return new Promise((res, rej) => {
    const q = idb.transaction('records').objectStore('records').getAll();
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
  });
}
function idbPut(rec) {
  try { idb.transaction('records', 'readwrite').objectStore('records').put(rec); } catch (e) { console.error(e); }
}

// ================= состояние =================
const S = { recs: new Map() };
const V = { page: 'project', pid: 'inbox', tab: 'ideas', status: 'active', q: '', sel: new Set(), docId: null, docEdit: false };
const sync = { state: 'idle', msg: '', last: 0, busy: false, timer: null };

const all = (type) => [...S.recs.values()].filter((r) => r.type === type && !r.deleted);
const get = (id) => { const r = S.recs.get(id); return r && !r.deleted ? r : null; };
const settings = () => ({ ...DEFAULT_SETTINGS, ...(S.recs.get('settings') || {}) });
const projects = () => all('project').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

function save(rec, { quiet = false } = {}) {
  rec.updatedAt = Date.now();
  rec.dirty = 1;
  S.recs.set(rec.id, rec);
  idbPut(rec);
  scheduleSync();
  if (!quiet) render();
}
function remove(rec) {
  rec.deleted = true;
  if (rec.type === 'idea') { rec.images = []; rec.chat = []; }
  save(rec);
}

// ================= синхронизация =================
function syncBase() {
  if (onServer) return location.origin;
  return (localStorage.syncUrl || '').replace(/\/+$/, '');
}
function normalizeAddr(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  try {
    const u = new URL(s);
    if (!u.port) u.port = '5577';
    return u.origin;
  } catch { return s; }
}
function scheduleSync(delay = 1200) {
  clearTimeout(sync.timer);
  sync.timer = setTimeout(doSync, delay);
}
async function doSync() {
  const base = syncBase();
  if (!base) { setSync('off', 'Не подключено к ПК'); return; }
  if (sync.busy) { scheduleSync(1500); return; }
  sync.busy = true;
  setSync('busy', 'Синхронизация…');
  try {
    const lastRev = Number(localStorage.lastRev) || 0;
    const changes = [...S.recs.values()].filter((r) => r.dirty).map(({ dirty, ...r }) => r);
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 25000);
    const res = await fetch(base + '/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-obnova-token': localStorage.syncToken || '' },
      body: JSON.stringify({ lastRev, changes, serverId: localStorage.serverId || '' }),
      signal: ctrl.signal,
    });
    clearTimeout(to);
    if (res.status === 401) throw new Error('Неверный код доступа');
    if (!res.ok) throw new Error('Ошибка сервера ' + res.status);
    const j = await res.json();
    for (const c of changes) {
      const cur = S.recs.get(c.id);
      if (cur && cur.updatedAt === c.updatedAt) { cur.dirty = 0; idbPut(cur); }
    }
    let changed = false;
    if (localStorage.serverId && localStorage.serverId !== j.serverId) {
      // подключились к другому ПК/базе — отправим всё своё туда
      for (const r of S.recs.values()) { r.dirty = 1; idbPut(r); }
      scheduleSync(300);
    }
    for (const r of j.records || []) {
      const cur = S.recs.get(r.id);
      if (cur && cur.dirty && (cur.updatedAt || 0) > (r.updatedAt || 0)) continue;
      if (cur && cur.updatedAt === r.updatedAt && !cur.dirty) continue;
      r.dirty = 0;
      S.recs.set(r.id, r);
      idbPut(r);
      changed = true;
    }
    localStorage.lastRev = j.rev;
    localStorage.serverId = j.serverId;
    sync.last = Date.now();
    setSync('ok', 'Синхронизировано');
    if (changed) { render(); }
  } catch (e) {
    setSync('err', e.name === 'AbortError' ? 'ПК не отвечает' : (/fetch|network|Failed/i.test(e.message) ? 'ПК недоступен' : e.message));
  } finally {
    sync.busy = false;
  }
}
function setSync(state, msg) {
  sync.state = state; sync.msg = msg;
  const el = $('#syncInd');
  if (el) el.innerHTML = syncIndHtml();
  const st = $('#syncStatus');
  if (st) st.innerHTML = syncStatusHtml();
}
function syncIndHtml() {
  const cls = { ok: 'ok', busy: 'busy', err: 'err' }[sync.state] || '';
  const txt = { ok: 'синхр.', busy: '…', err: 'офлайн', off: onServer ? '' : 'офлайн', idle: '' }[sync.state] || '';
  return `<span class="dot ${cls}"></span>${txt}`;
}
function syncStatusHtml() {
  const cls = { ok: 'ok', busy: 'busy', err: 'err' }[sync.state] || '';
  const when = sync.last ? ' · ' + new Date(sync.last).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
  return `<span class="dot ${cls}"></span> ${esc(sync.msg || '—')}${sync.state === 'ok' ? when : ''}`;
}

// ================= ИИ =================
async function aiRequest(path, body) {
  const st = settings();
  if (!st.apiKey) throw new Error('Добавьте API-ключ в «Настройках»');
  const base = st.baseUrl.replace(/\/+$/, '');
  let res;
  if (onServer) {
    res = await fetch('/api/ai', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: base, apiKey: st.apiKey, path, body }),
    });
  } else {
    res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + st.apiKey },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  const txt = await res.text();
  let j;
  try { j = JSON.parse(txt); } catch { throw new Error(`Ответ API не JSON (HTTP ${res.status}): ${txt.slice(0, 300)}`); }
  if (!res.ok || j.error) {
    const m = j.error?.message || (typeof j.error === 'string' ? j.error : '') || `HTTP ${res.status}`;
    throw new Error(m);
  }
  return j;
}
async function aiChat(messages, { temperature = 0.4 } = {}) {
  const st = settings();
  if (!st.model) throw new Error('Укажите модель в «Настройках»');
  const j = await aiRequest('/chat/completions', { model: st.model, messages, temperature });
  const c = j.choices?.[0]?.message?.content;
  const text = Array.isArray(c) ? c.map((p) => p.text || '').join('') : c;
  if (!text) throw new Error('ИИ вернул пустой ответ');
  return text;
}

async function api(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}

// Изучает папку проекта и составляет «паспорт» приложения
async function buildPassport(pid, onStep = () => {}) {
  const p = get(pid);
  onStep('Читаю файлы проекта…');
  const scan = await api('/api/project/scan', { dir: p.dir });
  if (!scan.count) throw new Error('В папке не нашлось файлов с кодом');
  onStep(`Найдено файлов: ${scan.count}. ИИ изучает код и дизайн…`);
  const text = `Приложение: ${p.name}\nПапка: ${scan.name}\nФайлов с кодом: ${scan.count}\n${p.desc ? 'Описание от владельца: ' + p.desc + '\n' : ''}` +
    `\nСтруктура проекта:\n${scan.tree.slice(0, 25000)}\n\nПохожие на экраны файлы:\n${scan.screens.slice(0, 150).join('\n') || '-'}\n\nКлючевые файлы:\n` +
    scan.keyFiles.map((f) => `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``).join('\n\n');
  const passport = await aiChat([{ role: 'system', content: PROMPTS.passport }, { role: 'user', content: text }], { temperature: 0.2 });
  const fresh = get(pid);
  Object.assign(fresh, { passport, tree: scan.tree.slice(0, 60000), passportAt: Date.now(), fileCount: scan.count });
  save(fresh, { quiet: true });
  return fresh;
}

// Подбирает и читает файлы проекта, нужные для этих идей (только на ПК)
async function relevantCode(p, ideasText, onStep) {
  if (!onServer || !p?.dir || !p.tree) return '';
  try {
    onStep('Выбираю нужные файлы проекта…');
    const ans = await aiChat([{ role: 'system', content: PROMPTS.pickFiles },
      { role: 'user', content: `Идеи:\n${ideasText.slice(0, 8000)}\n\nФайлы проекта:\n${p.tree.slice(0, 40000)}` }], { temperature: 0 });
    const m = ans.match(/\[[\s\S]*\]/);
    const tree = p.tree.split('\n');
    const known = new Set(tree);
    const fix = (x) => {
      x = String(x).trim().replace(/\\/g, '/').replace(/^\.?\//, '');
      if (known.has(x)) return x;
      return tree.find((t) => x.endsWith('/' + t) || t.endsWith('/' + x)) || tree.find((t) => t.split('/').pop() === x.split('/').pop()) || null;
    };
    const paths = [...new Set((m ? JSON.parse(m[0]) : []).map(fix).filter(Boolean))].slice(0, 8);
    if (!paths.length) return '';
    onStep(`Читаю файлы: ${paths.map((x) => x.split('/').pop()).join(', ')}`);
    const { files } = await api('/api/project/files', { dir: p.dir, paths });
    return files.length ? '\n\nТекущий код нужных файлов проекта:\n' + files.map((f) => `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``).join('\n\n') : '';
  } catch (e) {
    console.warn(e);
    return '';
  }
}

const PROMPTS = {
  spec: `Ты — опытный ведущий разработчик и UX/UI-дизайнер. Пользователь записывает идеи обновлений для своего приложения. Преврати их в понятный и полный документ, по которому можно сразу делать обновление — самому или с помощью ИИ-кодера (Claude Code, Cursor и т.п.).
Пиши по-русски, в Markdown, строго по структуре:
# <Короткое название обновления>
## Кратко — 2–4 предложения: что меняется и зачем.
## Что нужно сделать — по каждой идее: суть, как должно работать, критерии готовности чек-листом.
## Дизайн и UX — какие экраны и элементы меняются, расположение, тексты, цвета, состояния (пусто / загрузка / ошибка), анимации. Если приложены картинки — опирайся на них.
## Технический план — какие файлы, компоненты, модели данных затронуть, по шагам.
## Код — готовые фрагменты на стеке проекта в блоках \`\`\`язык. Рабочий код, без заглушек там, где можно написать по-настоящему.
## Проверка — как протестировать.
## Промпт для ИИ-кодера — один блок \`\`\`text с готовым заданием, которое можно целиком вставить в Claude Code / Cursor.
Если приложены паспорт и код проекта — указывай конкретные файлы, пиши изменения совместимые с существующим кодом (полные функции/компоненты или понятные правки) и строго соблюдай дизайн-систему проекта.
Если стек не указан — предположи разумный и прямо скажи об этом. Не выдумывай функций, которых нет в идеях. Если что-то неясно — добавь в конце раздел «Вопросы».`,
  design: `Ты — сильный UI/UX-дизайнер и фронтенд-разработчик. По идеям пользователя сделай макет экрана (или нескольких экранов) обновления его приложения.
Ответ в Markdown:
# Макет: <название>
3–6 пунктов: что на экране и почему так.
Затем РОВНО ОДИН блок \`\`\`html — полностью самодостаточная HTML-страница: inline CSS, при необходимости немного JS, без внешних ссылок, шрифтов и картинок из интернета (иконки — эмодзи или inline SVG). Макет адаптивный; по умолчанию выглядит как мобильный экран шириной ~390px по центру страницы. Реалистичный контент на русском, аккуратные отступы, современный вид. Если по описанию или картинкам понятен стиль приложения — повторяй его. Если экранов несколько — покажи их рядом или переключателем.
После блока — раздел «## Как перенести в приложение»: какие компоненты сделать на стеке проекта, с кодом основных частей.`,
  rewrite: `Перепиши заметку пользователя об идее обновления приложения так, чтобы она стала понятной и конкретной: что сделать, зачем, как это должно работать для пользователя. Сохрани весь смысл, ничего не выдумывай. Коротко, списками. Без вступлений и заключений. Ответ — только сам текст заметки.`,
  passport: `Ты — опытный разработчик и дизайнер. Тебе дали структуру и ключевые файлы существующего приложения. Составь его «паспорт» — точное описание, по которому другой ИИ сможет писать для этого приложения код и макеты в том же стиле.
Пиши по-русски, в Markdown, только факты из файлов (если чего-то не видно — так и напиши):
# Паспорт: <название>
## Что это за приложение — назначение, главные функции.
## Стек и архитектура — язык, фреймворки, библиотеки с версиями, архитектура (MVVM и т.п.), навигация, хранение данных, сеть.
## Структура проекта — ключевые папки и файлы с назначением.
## Экраны — список: файл → что на экране.
## Дизайн-система — цвета (HEX и где используются), тёмная/светлая тема, шрифты и размеры текста, скругления, отступы, тени, стиль кнопок/карточек/полей, иконки.
## Данные — модели, базы, API.
## Правила кода — стиль, именование, паттерны, которые надо соблюдать при доработках.`,
  pickFiles: `Ты помогаешь доработать существующее приложение. Тебе дан список файлов проекта и идеи обновления. Выбери до 8 файлов, которые нужно прочитать, чтобы точно написать изменения (экраны, компоненты, тема/цвета, модели, навигация). Ответ — ТОЛЬКО JSON-массив путей из списка, без пояснений.`,
  chat: `Ты — помощник-разработчик и дизайнер. Ты обсуждаешь с пользователем идею обновления его приложения: задаёшь уточняющие вопросы, предлагаешь варианты интерфейса и реализации, предупреждаешь о подводных камнях. Отвечай по-русски, коротко и по делу.`,
};

function projectContext(pid) {
  const p = get(pid);
  const st = settings();
  const lines = [];
  if (p) {
    lines.push(`Приложение: ${p.name}`);
    if (p.stack) lines.push(`Стек / технологии: ${p.stack}`);
    if (p.desc) lines.push(`Описание приложения: ${p.desc}`);
    if (p.notes) lines.push(`Заметки для ИИ: ${p.notes}`);
  }
  if (st.rules) lines.push(`Общие правила пользователя: ${st.rules}`);
  let out = lines.length ? '\n\nКонтекст:\n' + lines.join('\n') : '';
  if (p?.passport) out += '\n\nПаспорт приложения (составлен по его коду):\n' + p.passport.slice(0, 14000);
  return out;
}
function ideaText(it, n) {
  const parts = [`### Идея ${n}: ${it.title || firstLine(it.body) || 'Без названия'}`,
    `Тип: ${KINDS[it.kind] || '-'} · Приоритет: ${PRIOS[it.prio] || '-'} · Статус: ${STATUSES[it.status] || '-'}`];
  if (it.body) parts.push(it.body.trim());
  if (it.chat?.length) {
    parts.push('Обсуждение этой идеи с ИИ (последнее):');
    for (const m of it.chat.slice(-6)) parts.push(`${m.role === 'user' ? 'Пользователь' : 'ИИ'}: ${m.content.slice(0, 1500)}`);
  }
  if (it.images?.length) parts.push(`(Приложено картинок: ${it.images.length})`);
  return parts.join('\n');
}
function userContent(text, images) {
  const st = settings();
  if (!st.sendImages || !images.length) return text;
  return [{ type: 'text', text }, ...images.slice(0, 6).map((url) => ({ type: 'image_url', image_url: { url } }))];
}
const firstLine = (s) => String(s || '').trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 90);

// ================= markdown =================
function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => '<code>' + codes[i] + '</code>');
}
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
function md(src) {
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  let out = '';
  let i = 0;
  const special = (l) => /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || /^\s*>/.test(l) || LIST_RE.test(l) || /^\s*\|.*\|\s*$/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    const fence = l.match(/^\s*```\s*([\w+#.-]*)/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out += codeBlock(buf.join('\n'), fence[1]);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const n = Math.min(h[1].length, 4); out += `<h${n}>${inline(esc(h[2]))}</h${n}>`; i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out += '<hr>'; i++; continue; }
    if (/^\s*>/.test(l)) {
      const b = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) b.push(lines[i++].replace(/^\s*>\s?/, ''));
      out += '<blockquote>' + md(b.join('\n')) + '</blockquote>';
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(esc(c.trim())));
      out += '<table><thead><tr>' + cells(rows[0]).map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' +
        rows.slice(2).map((r) => '<tr>' + cells(r).map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
      continue;
    }
    if (LIST_RE.test(l)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_RE);
        if (m) { items.push({ ind: m[1].length, ordered: /\d/.test(m[2]), text: m[3] }); i++; continue; }
        if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1].text += ' ' + lines[i].trim(); i++; continue; }
        if (!lines[i].trim() && LIST_RE.test(lines[i + 1] || '')) { i++; continue; }
        break;
      }
      out += renderList(items);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !special(lines[i])) para.push(inline(esc(lines[i++])));
    if (!para.length) { para.push(inline(esc(lines[i++]))); }
    out += '<p>' + para.join('<br>') + '</p>';
  }
  return out;
}
function renderList(items) {
  let html = '';
  const stack = [];
  for (const it of items) {
    while (stack.length && it.ind < stack[stack.length - 1].ind) html += '</li></' + stack.pop().tag + '>';
    const top = stack[stack.length - 1];
    if (!top || it.ind > top.ind) { const tag = it.ordered ? 'ol' : 'ul'; stack.push({ ind: it.ind, tag }); html += `<${tag}><li>`; }
    else html += '</li><li>';
    html += inline(esc(it.text)).replace(/^\[ \]\s*/, '☐ ').replace(/^\[[xX]\]\s*/, '☑ ');
  }
  while (stack.length) html += '</li></' + stack.pop().tag + '>';
  return html;
}
function codeBlock(code, lang) {
  return `<div class="code"><div class="code-h"><span>${esc(lang || 'код')}</span><button class="btn sm ghost" data-act="copyCode">Копировать</button></div><pre><code>${esc(code)}</code></pre></div>`;
}
function extractHtml(text) {
  const blocks = [...String(text || '').matchAll(/```html\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  if (!blocks.length) return '';
  return blocks.sort((a, b) => b.length - a.length)[0];
}

// ================= автообновление (Android, релизы GitHub) =================
const UPDATE_REPO = 'MrKowar/obnova';
const upd = { info: null, current: '' };
function verCmp(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
async function checkUpdate(manual) {
  if (!isNative) return;
  if (!manual && Date.now() - (Number(localStorage.updChecked) || 0) < 3 * 3600e3) return;
  try {
    if (!upd.current) upd.current = (await window.Capacitor.Plugins.App.getInfo()).version;
    const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('GitHub ответил ' + r.status);
    const j = await r.json();
    localStorage.updChecked = Date.now();
    const apk = (j.assets || []).find((a) => a.name.toLowerCase().endsWith('.apk'));
    if (apk && verCmp(j.tag_name, upd.current) > 0) {
      upd.info = { version: j.tag_name.replace(/^v/i, ''), notes: j.body || '', url: apk.browser_download_url, size: apk.size };
      render();
      if (manual) showUpdate();
    } else {
      upd.info = null;
      if (manual) toast('У вас последняя версия ' + upd.current);
    }
  } catch (e) {
    if (manual) toast('Не удалось проверить обновления: ' + e.message);
  }
}
function showUpdate() {
  const u = upd.info;
  if (!u) return;
  showModal(`<div class="dlg-h"><h2>⬆️ Новая версия ${esc(u.version)}</h2><button class="x" data-act="closeModal">✕</button></div>
    <p class="hint" style="margin-top:0">Сейчас установлена ${esc(upd.current)}. Размер: ${(u.size / 1048576).toFixed(1)} МБ. Все ваши идеи и настройки сохранятся.</p>
    ${u.notes ? `<div class="md">${md(u.notes)}</div>` : ''}
    <div id="updBox" style="margin-top:14px"><button class="btn pri" data-act="installUpdate">Скачать и установить</button></div>`);
}
async function installUpdate() {
  const box = $('#updBox');
  const U = window.Capacitor?.Plugins?.Updater;
  if (!U) { toast('Обновление доступно только в приложении'); return; }
  try {
    const { allowed } = await U.canInstall();
    if (!allowed) {
      box.innerHTML = `<div class="err-box" style="background:none">Android просит разрешить установку из «Обновы». Включите переключатель на открывшемся экране, вернитесь сюда и нажмите кнопку ещё раз.</div>
        <button class="btn pri" style="margin-top:10px" data-act="installUpdate">Скачать и установить</button>`;
      await U.openInstallSettings();
      return;
    }
    box.innerHTML = loadingHtml('Скачиваю обновление… <span id="updPct"></span>');
    const l = await U.addListener('progress', (p) => { const el = $('#updPct'); if (el) el.textContent = p.percent + '%'; });
    await U.install({ url: upd.info.url });
    l.remove();
    box.innerHTML = '<p>Открыт установщик Android — нажмите «Обновить».</p>';
  } catch (e) {
    box.innerHTML = `<div class="err-box">❌ ${esc(e.message)}</div><button class="btn pri" style="margin-top:10px" data-act="installUpdate">Попробовать ещё раз</button>`;
  }
}

// ================= утилиты =================
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast('Скопировано');
}
function downloadText(name, text, mime = 'text/markdown') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime + ';charset=utf-8' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function shareText(title, text) {
  const Share = window.Capacitor?.Plugins?.Share;
  if (Share) { try { await Share.share({ title, text, dialogTitle: 'Отправить документ' }); return; } catch (e) { if (!/cancel/i.test(e.message || '')) toast(e.message); return; } }
  if (navigator.share) { try { await navigator.share({ title, text }); } catch {} return; }
  copyText(text);
}
const safeName = (s) => String(s || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80);
function fmtDate(t) {
  return new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function fileToDataUrl(file, max = 1400) {
  return new Promise((res, rej) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Не удалось открыть картинку')); };
    img.src = url;
  });
}
const sortIdeas = (a, b) => (b.prio || 2) - (a.prio || 2) || (b.updatedAt || 0) - (a.updatedAt || 0);

// ================= отрисовка =================
function render() { renderSide(); renderMain(); }

function renderSide() {
  const ideas = all('idea');
  const active = (pid) => ideas.filter((i) => (pid === 'all' || (i.projectId || 'inbox') === pid) && i.status !== 'done').length;
  const navItem = (pid, ico, name) => `<button class="nav-i ${V.page === 'project' && V.pid === pid && !V.q ? 'on' : ''}" data-act="goProject" data-id="${pid}">
      <span class="ico">${ico}</span><span>${esc(name)}</span><span class="cnt">${active(pid) || ''}</span></button>`;
  $('#side').innerHTML = `
    <div class="brand"><img src="icon.svg" alt="">Обнова<button class="sync" id="syncInd" data-act="syncNow" title="Синхронизировать">${syncIndHtml()}</button></div>
    ${upd.info ? `<button class="btn pri" style="width:100%;margin-bottom:10px;justify-content:center" data-act="showUpdate">⬆️ Обновить до ${esc(upd.info.version)}</button>` : ''}
    <input class="search" id="search" placeholder="🔎 Поиск по идеям и документам" value="${esc(V.q)}">
    ${navItem('inbox', '📥', 'Входящие')}
    ${navItem('all', '🗂', 'Все идеи')}
    <div class="nav-h">Мои приложения <button data-act="newProject" title="Добавить приложение">+</button></div>
    ${projects().map((p) => navItem(p.id, esc(p.emoji || '📱'), p.name)).join('') ||
      '<div class="hint" style="padding:4px 10px">Добавьте своё первое приложение кнопкой «+»</div>'}
    <div class="side-foot">
      <button class="nav-i ${V.page === 'settings' ? 'on' : ''}" data-act="goSettings"><span class="ico">⚙️</span><span>Настройки</span></button>
    </div>`;
}

function renderMain() {
  const main = $('#main');
  const scroll = main.scrollTop;
  let html;
  if (V.q) html = viewSearch();
  else if (V.page === 'settings') html = viewSettings();
  else if (V.page === 'doc') html = viewDoc();
  else html = viewProject();
  main.innerHTML = html;
  main.scrollTop = scroll;
  $('#fab').style.display = V.sel.size || V.page === 'settings' || V.page === 'doc' ? 'none' : '';
  if (V.page === 'settings' && !V.q) afterSettings();
}

function topBar(title, extra = '') {
  return `<div class="top"><button class="burger" data-act="openSide">☰</button><h1>${title}</h1><span class="spacer"></span>${extra}</div>`;
}

function ideaCard(it, showProject) {
  const title = it.title || firstLine(it.body) || 'Без названия';
  const preview = it.title ? it.body : String(it.body || '').trim().split('\n').slice(1).join(' ');
  const p = showProject && it.projectId ? get(it.projectId) : null;
  return `<div class="card ${V.sel.has(it.id) ? 'sel' : ''} ${it.status === 'done' ? 'done' : ''}" data-act="openIdea" data-id="${it.id}">
    <button class="pick" data-act="pick" data-id="${it.id}" title="Выбрать">${V.sel.has(it.id) ? '✓' : ''}</button>
    <h3>${esc(title)}</h3>
    ${preview ? `<p>${esc(preview.slice(0, 300))}</p>` : ''}
    ${it.images?.length ? `<div class="thumbs">${it.images.slice(0, 4).map((s) => `<img src="${s}" alt="">`).join('')}</div>` : ''}
    <div class="meta">
      <span class="tag ${it.kind}">${KINDS[it.kind] || KINDS.feature}</span>
      ${it.status && it.status !== 'idea' ? `<span class="tag s-${it.status}">${STATUSES[it.status]}</span>` : ''}
      ${it.prio == 3 ? '<span class="tag p3">🔥 Важно</span>' : ''}
      ${it.chat?.length ? `<span class="tag">💬 ${it.chat.length}</span>` : ''}
      ${p ? `<span class="tag">${esc(p.emoji || '📱')} ${esc(p.name)}</span>` : ''}
    </div>
  </div>`;
}

function filteredIdeas() {
  return all('idea').filter((i) => {
    if (V.pid !== 'all' && (i.projectId || 'inbox') !== V.pid) return false;
    if (V.status === 'active') return i.status !== 'done';
    if (V.status === 'any') return true;
    return (i.status || 'idea') === V.status;
  }).sort(sortIdeas);
}

function viewProject() {
  const p = get(V.pid);
  if (!p && !['inbox', 'all'].includes(V.pid)) V.pid = 'inbox';
  const name = p ? `${esc(p.emoji || '📱')} ${esc(p.name)}` : V.pid === 'all' ? '🗂 Все идеи' : '📥 Входящие';
  const sub = p ? [p.stack, p.desc].filter(Boolean).map(esc).join(' · ') || '<span>Добавьте стек и описание — ИИ будет точнее</span>'
    : V.pid === 'all' ? 'Идеи из всех приложений' : 'Быстрые идеи без приложения. Потом можно перенести в нужное.';
  const docs = all('doc').filter((d) => V.pid === 'all' || (d.projectId || 'inbox') === V.pid);
  const ideasCount = all('idea').filter((i) => V.pid === 'all' || (i.projectId || 'inbox') === V.pid).length;
  let body;
  if (V.tab === 'passport' && p) {
    body = p.passport ? `<div class="row" style="margin-bottom:12px">
        ${onServer && p.dir ? '<button class="btn pri sm" data-act="rescan">🔄 Обновить по коду</button>' : ''}
        <button class="btn sm" data-act="togglePassEdit">${V.passEdit ? '✔ Готово' : '✏️ Править'}</button>
        <span class="hint">${p.dir ? '📁 ' + esc(p.dir) + ' · ' : ''}${p.fileCount ? 'файлов: ' + p.fileCount + ' · ' : ''}${p.passportAt ? 'изучено ' + fmtDate(p.passportAt) : ''}</span></div>
        ${V.passEdit ? `<textarea class="inp" data-in="passport" style="min-height:60vh;font-family:ui-monospace,Consolas,monospace;font-size:13px">${esc(p.passport)}</textarea>` : `<div class="md">${md(p.passport)}</div>`}`
      : `<div class="empty"><div class="big">🧬</div>Паспорта пока нет.<br>Подключите папку с кодом приложения — ИИ изучит стек, экраны и дизайн,<br>и все ТЗ, код и макеты будут под ваше приложение.<br><br>
        ${onServer ? `<button class="btn pri" data-act="editProject" data-id="${p.id}">📁 Подключить папку</button>` : 'Подключить папку можно в программе на ПК — паспорт сам придёт на телефон.'}</div>`;
  } else if (V.tab === 'docs') {
    body = docs.length ? docs.sort((a, b) => b.createdAt - a.createdAt).map(docItem).join('')
      : `<div class="empty"><div class="big">📄</div>Здесь появятся документы: ТЗ, код и макеты.<br>Выберите идеи (кружок слева на карточке) и нажмите «ТЗ + код».</div>`;
  } else {
    const ideas = filteredIdeas();
    const chip = (k, t) => `<button class="chip ${V.status === k ? 'on' : ''}" data-act="filter" data-k="${k}">${t}</button>`;
    body = `<div class="chips">${chip('active', 'Активные')}${Object.entries(STATUSES).map(([k, t]) => chip(k, t)).join('')}${chip('any', 'Все')}
      ${ideas.length ? `<span class="spacer"></span><button class="chip" data-act="selectAll">Выбрать все</button>` : ''}</div>
      ${ideas.length ? `<div class="list">${ideas.map((i) => ideaCard(i, V.pid === 'all')).join('')}</div>`
      : `<div class="empty"><div class="big">💡</div>Пока пусто.<br>Нажмите <b>+</b>, чтобы записать идею.</div>`}`;
  }
  return topBar(name, p ? `<button class="btn sm" data-act="editProject" data-id="${p.id}">⚙️ О приложении</button>` : '') +
    `<p class="sub">${sub}</p>
    <div class="tabs"><button class="tab ${V.tab === 'ideas' ? 'on' : ''}" data-act="tab" data-k="ideas">Идеи · ${ideasCount}</button>
    <button class="tab ${V.tab === 'docs' ? 'on' : ''}" data-act="tab" data-k="docs">Документы · ${docs.length}</button>
    ${p ? `<button class="tab ${V.tab === 'passport' ? 'on' : ''}" data-act="tab" data-k="passport">🧬 Паспорт${p.passport ? '' : ' · нет'}</button>` : ''}</div>
    ${body}${selBar()}`;
}

function selBar() {
  if (!V.sel.size) return '';
  return `<div id="selbar"><span class="n">Выбрано: ${V.sel.size}</span>
    <button class="btn pri sm" data-act="genSel" data-mode="spec">📄 ТЗ + код</button>
    <button class="btn sm" data-act="genSel" data-mode="design">🎨 Макет</button>
    <button class="btn sm" data-act="statusSel" data-k="planned">📌 В планы</button>
    <button class="btn sm" data-act="statusSel" data-k="done">✅ Готово</button>
    <button class="btn sm ghost" data-act="clearSel">✕</button></div>`;
}

function docItem(d) {
  const p = d.projectId ? get(d.projectId) : null;
  const ico = d.mode === 'design' ? '🎨' : '📄';
  return `<div class="doc-i" data-act="openDoc" data-id="${d.id}"><span style="font-size:22px">${ico}</span>
    <div style="min-width:0"><div class="t">${esc(d.title)}</div><div class="d">${fmtDate(d.createdAt)}${p ? ' · ' + esc(p.name) : ''}${d.ideaIds?.length ? ' · идей: ' + d.ideaIds.length : ''}</div></div></div>`;
}

function viewSearch() {
  const q = V.q.toLowerCase();
  const ideas = all('idea').filter((i) => `${i.title} ${i.body}`.toLowerCase().includes(q)).sort(sortIdeas);
  const docs = all('doc').filter((d) => `${d.title} ${d.content}`.toLowerCase().includes(q));
  return topBar(`🔎 «${esc(V.q)}»`, '<button class="btn sm" data-act="clearSearch">Сбросить</button>') +
    `<p class="sub">Найдено идей: ${ideas.length}, документов: ${docs.length}</p>
    ${ideas.length ? `<div class="list">${ideas.map((i) => ideaCard(i, true)).join('')}</div>` : ''}
    ${docs.length ? `<h3 style="margin:22px 0 10px">Документы</h3>${docs.map(docItem).join('')}` : ''}
    ${!ideas.length && !docs.length ? '<div class="empty"><div class="big">🤷</div>Ничего не найдено</div>' : ''}${selBar()}`;
}

function viewDoc() {
  const d = get(V.docId);
  if (!d) { V.page = 'project'; return viewProject(); }
  const html = extractHtml(d.content);
  return `<div class="top"><button class="burger" data-act="openSide">☰</button>
      <button class="btn sm ghost" data-act="backFromDoc">← Назад</button><span class="spacer"></span></div>
    <input class="title-inp" data-in="docTitle" value="${esc(d.title)}">
    <p class="sub">${fmtDate(d.createdAt)}${d.ideaIds?.length ? ' · по идеям: ' + d.ideaIds.map((id) => get(id)).filter(Boolean).map((i) => esc(i.title || firstLine(i.body))).join(', ') : ''}</p>
    <div class="row" style="margin-bottom:16px">
      ${html ? '<button class="btn pri" data-act="previewDoc">👁 Открыть макет</button>' : ''}
      <button class="btn" data-act="copyDoc">📋 Копировать</button>
      ${isNative ? '<button class="btn" data-act="shareDoc">📤 Поделиться</button>' : '<button class="btn" data-act="downloadDoc">⬇️ Скачать .md</button>'}
      ${onServer && get(d.projectId)?.dir ? '<button class="btn" data-act="saveDocProject" title="Сохранить в docs/obnova внутри папки приложения">📁 В проект</button>' : ''}
      ${onServer ? '<button class="btn" data-act="saveDocFolder" title="Сохранить в папку Документы рядом с программой">💾 В папку</button>' : ''}
      ${html && !isNative ? '<button class="btn" data-act="downloadHtml">⬇️ Макет .html</button>' : ''}
      <button class="btn" data-act="toggleDocEdit">${V.docEdit ? '✔ Готово' : '✏️ Править'}</button>
      ${d.history?.length ? '<button class="btn" data-act="undoDoc">↩ Прошлая версия</button>' : ''}
      <button class="btn danger ghost" data-act="deleteDoc">🗑</button>
    </div>
    ${V.docEdit ? `<textarea class="inp" data-in="docContent" style="min-height:60vh;font-family:ui-monospace,Consolas,monospace;font-size:13px">${esc(d.content)}</textarea>`
      : `<div class="md">${md(d.content)}</div>`}
    <div class="panel" style="margin-top:24px">
      <h2>🤖 Доработать с ИИ</h2>
      <textarea class="inp" id="refineIn" placeholder="Что изменить? Например: «сделай кнопку снизу и в фиолетовых тонах», «перепиши код на Kotlin Compose», «добавь тёмную тему»"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn pri" data-act="refineDoc">Переделать документ</button><span class="hint">Старая версия сохранится — её можно вернуть.</span></div>
      <div id="refineOut"></div>
    </div>`;
}

function viewSettings() {
  const st = settings();
  return topBar('⚙️ Настройки') + `
  <div class="panel"><h2>🤖 ИИ (OpenAI-совместимый API)</h2>
    <label class="f"><span>Адрес API (Base URL)</span><input class="inp" data-in="set:baseUrl" value="${esc(st.baseUrl)}" placeholder="https://api.freepay.space/v1"></label>
    <label class="f"><span>API-ключ</span>
      <div class="row" style="flex-wrap:nowrap"><input class="inp" id="keyInp" type="password" data-in="set:apiKey" value="${esc(st.apiKey)}" placeholder="sk-..." autocomplete="off">
      <button class="btn" data-act="toggleKey">👁</button></div>
      <div class="hint">Ключ хранится только у вас (на ПК и телефоне). Сменили ключ — просто вставьте новый сюда.</div></label>
    <label class="f"><span>Модель</span>
      <div class="row" style="flex-wrap:nowrap"><input class="inp" data-in="set:model" list="models" value="${esc(st.model)}" placeholder="например gpt-4o-mini">
      <button class="btn" data-act="loadModels">Список</button></div><datalist id="models"></datalist>
      <div class="hint" id="modelsHint">Нажмите «Список», чтобы загрузить доступные модели.</div></label>
    <label class="f"><span>Мои правила для ИИ (необязательно)</span>
      <textarea class="inp" data-in="set:rules" placeholder="Например: пиши код на Kotlin + Jetpack Compose, комментарии на русском, стиль Material 3">${esc(st.rules)}</textarea></label>
    <label class="row" style="margin-bottom:14px;cursor:pointer"><input type="checkbox" data-in="set:sendImages" ${st.sendImages ? 'checked' : ''}> Отправлять картинки ИИ (нужна модель с поддержкой изображений)</label>
    <div class="row"><button class="btn pri" data-act="testAi">Проверить ИИ</button><span id="aiTest" class="hint"></span></div>
  </div>

  <div class="panel"><h2>🔄 Синхронизация ПК ⇄ телефон</h2>
    ${onServer ? `<div id="pairing" class="hint">Загрузка…</div>` : `
      <label class="f"><span>Адрес ПК</span><input class="inp" id="syncUrl" value="${esc(localStorage.syncUrl || '')}" placeholder="192.168.1.5:5577" inputmode="url"></label>
      <label class="f"><span>Код доступа</span><input class="inp" id="syncToken" value="${esc(localStorage.syncToken || '')}" placeholder="ABC123" autocapitalize="characters"></label>
      <div class="row"><button class="btn pri" data-act="saveSync">Подключить</button></div>
      <div class="hint" style="margin-top:8px">Адрес и код показаны на ПК в «Настройках». Телефон и ПК должны быть в одной Wi-Fi сети, а программа на ПК — запущена. Без связи всё работает офлайн и синхронизируется позже.</div>`}
    <div class="row" style="margin-top:12px"><span id="syncStatus" class="hint">${syncStatusHtml()}</span><span class="spacer"></span><button class="btn sm" data-act="syncNow">Синхронизировать сейчас</button></div>
  </div>

  <div class="panel"><h2>🎨 Вид</h2>
    <div class="seg"><button class="${document.documentElement.classList.contains('light') ? '' : 'on'}" data-act="theme" data-k="dark">Тёмная</button><button class="${document.documentElement.classList.contains('light') ? 'on' : ''}" data-act="theme" data-k="light">Светлая</button></div>
  </div>

  <div class="panel"><h2>⬆️ Обновления</h2>
    ${isNative ? `<div class="row"><span>Версия: <b id="verLbl">${esc(upd.current || '…')}</b></span><span class="spacer"></span>
      <button class="btn sm" data-act="checkUpdate">Проверить обновления</button></div>
      <div class="hint" style="margin-top:8px">Приложение само проверяет новые версии на GitHub и предлагает обновиться.</div>`
      : `<div class="hint">Новая версия для телефона выпускается командой <code>tools\\release.ps1</code> — телефоны получат её автоматически.<br>Репозиторий: <a href="https://github.com/${UPDATE_REPO}" target="_blank">github.com/${UPDATE_REPO}</a></div>`}
  </div>

  <div class="panel"><h2>💾 Резервная копия</h2>
    <div class="row"><button class="btn" data-act="exportAll">Сохранить всё в файл</button>
    <label class="btn">Загрузить из файла<input type="file" accept=".json,application/json" id="importFile" hidden></label></div>
    <div class="hint" style="margin-top:8px">${onServer ? 'Основная база лежит в папке data рядом с программой.' : ''}</div>
  </div>`;
}

async function afterSettings() {
  const el = $('#pairing');
  if (!el || el.dataset.done) return;
  el.dataset.done = 1;
  try {
    const j = await (await fetch('/api/pairing')).json();
    el.innerHTML = `<p style="margin:0 0 10px">В приложении на телефоне откройте ⚙️ Настройки → Синхронизация и введите:</p>
      <div style="margin-bottom:8px">Адрес ПК: ${j.ips.length ? j.ips.map((ip) => `<span class="bigcode">${ip}:${j.port}</span>`).join(' ') : '<b>нет подключения к сети</b>'}</div>
      <div>Код доступа: <span class="bigcode">${esc(j.token)}</span></div>
      <p style="margin:10px 0 0">При первом запуске Windows может спросить про брандмауэр — разрешите доступ в <b>частных сетях</b>.</p>`;
  } catch (e) { el.textContent = 'Не удалось получить адрес: ' + e.message; }
}

// ================= модальные окна =================
let modalClose = null;
function showModal(html, onClose, wide) {
  if (modalClose) { const f = modalClose; modalClose = null; f(); }
  $('#modal').innerHTML = `<div class="ov" data-act="ovClick"><div class="dlg ${wide ? 'wide' : ''}">${html}</div></div>`;
  modalClose = onClose || null;
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  const f = modalClose;
  modalClose = null;
  $('#modal').innerHTML = '';
  document.body.style.overflow = '';
  if (f) f();
}

// ---------- редактор идеи ----------
let ED = null; // { rec, saved, timer }
function openIdea(id, fresh) {
  const rec = fresh || get(id);
  if (!rec) return;
  ED = { rec, saved: !fresh, timer: null };
  const opt = (obj, val) => Object.entries(obj).map(([k, t]) => `<option value="${k}" ${String(val) === k ? 'selected' : ''}>${t}</option>`).join('');
  showModal(`
    <div class="dlg-h">
      <select class="inp" data-in="ed:projectId" style="width:auto;max-width:60%;padding:6px 10px;font-size:14px">
        <option value="">📥 Входящие</option>${projects().map((p) => `<option value="${p.id}" ${rec.projectId === p.id ? 'selected' : ''}>${esc(p.emoji || '📱')} ${esc(p.name)}</option>`).join('')}
      </select><span class="spacer" style="flex:1"></span>
      <button class="x" data-act="deleteIdea" title="Удалить">🗑</button><button class="x" data-act="closeModal" title="Закрыть">✕</button>
    </div>
    <input class="title-inp" data-in="ed:title" placeholder="Название идеи" value="${esc(rec.title)}">
    <div class="ed-meta">
      <select data-in="ed:kind">${opt(KINDS, rec.kind)}</select>
      <select data-in="ed:status">${opt(STATUSES, rec.status)}</select>
      <select data-in="ed:prio">${opt(PRIOS, rec.prio)}</select>
    </div>
    <textarea class="body-inp" id="edBody" data-in="ed:body" placeholder="Опишите, что хотите добавить или изменить…&#10;Можно вставить скриншот (Ctrl+V) или прикрепить картинку.">${esc(rec.body)}</textarea>
    <div class="imgs" id="edImgs">${imgsHtml(rec)}</div>
    <label class="btn sm">📎 Картинка / скриншот<input type="file" accept="image/*" multiple id="edFile" hidden></label>
    <div class="ai-box">
      <h4>ИИ-помощник</h4>
      <div class="row">
        <button class="btn sm" data-act="aiRewrite">✍️ Сделать понятнее</button>
        <button class="btn sm pri" data-act="aiIdeaDoc" data-mode="spec">📄 ТЗ + код</button>
        <button class="btn sm" data-act="aiIdeaDoc" data-mode="design">🎨 Макет дизайна</button>
      </div>
      <div id="aiOut"></div>
      <h4 style="margin-top:18px">💬 Обсудить идею с ИИ</h4>
      <div class="chat" id="edChat">${chatHtml(rec)}</div>
      <div class="chat-in"><textarea class="inp" id="chatIn" placeholder="Спросите или уточните… (Ctrl+Enter — отправить)"></textarea><button class="btn pri" data-act="chatSend">➤</button></div>
    </div>`, () => { flushEditor(); ED = null; render(); });
  autosize($('#edBody'));
  if (fresh) setTimeout(() => $('.title-inp')?.focus(), 50);
}
function imgsHtml(rec) {
  return (rec.images || []).map((s, i) => `<div class="im"><img src="${s}" data-act="zoomImg" alt=""><button class="rm" data-act="rmImg" data-i="${i}">✕</button></div>`).join('');
}
function chatHtml(rec) {
  return (rec.chat || []).map((m) => m.role === 'user' ? `<div class="msg user">${esc(m.content)}</div>` : `<div class="msg assistant"><div class="md">${md(m.content)}</div></div>`).join('');
}
function edChanged(immediate) {
  ED.saved = true;
  clearTimeout(ED.timer);
  if (immediate) { save(ED.rec, { quiet: true }); renderMain(); renderSide(); return; }
  ED.timer = setTimeout(() => { save(ED.rec, { quiet: true }); renderMain(); }, 400);
}
function flushEditor() {
  if (!ED) return;
  clearTimeout(ED.timer);
  const r = ED.rec;
  const empty = !r.title?.trim() && !r.body?.trim() && !r.images?.length && !r.chat?.length;
  if (ED.saved) {
    if (empty) { r.deleted = true; }
    save(r, { quiet: true });
  }
}
function autosize(t) { if (!t) return; t.style.height = 'auto'; t.style.height = Math.max(160, t.scrollHeight + 4) + 'px'; }
async function addImages(files) {
  if (!ED) return;
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    try {
      ED.rec.images = [...(ED.rec.images || []), await fileToDataUrl(f)];
    } catch (e) { toast(e.message); }
  }
  $('#edImgs').innerHTML = imgsHtml(ED.rec);
  edChanged(true);
}

// ---------- проект ----------
function editProject(id) {
  const p = id ? get(id) : { id: uid(), type: 'project', name: '', emoji: '📱', stack: '', desc: '', notes: '', createdAt: Date.now() };
  const isNew = !id;
  showModal(`<div class="dlg-h"><h2>${isNew ? 'Новое приложение' : 'О приложении'}</h2><button class="x" data-act="closeModal">✕</button></div>
    <div class="row" style="flex-wrap:nowrap;align-items:flex-end;gap:10px">
      <label class="f" style="width:74px"><span>Иконка</span><input class="inp" id="pEmoji" value="${esc(p.emoji)}" maxlength="4" style="text-align:center;font-size:20px"></label>
      <label class="f" style="flex:1"><span>Название</span><input class="inp" id="pName" value="${esc(p.name)}" placeholder="Например: SmartWallet"></label>
    </div>
    ${onServer ? `<label class="f"><span>📁 Папка с кодом приложения</span>
      <div class="row" style="flex-wrap:nowrap"><input class="inp" id="pDir" value="${esc(p.dir || '')}" placeholder="D:\\Проекты\\МоёПриложение">
      <button class="btn" data-act="pickDir">Выбрать…</button></div>
      <div class="hint">ИИ изучит код: стек, экраны, цвета, шрифты — и составит «паспорт». Файлы с паролями и ключами (.env, keystore, google-services.json) не читаются.</div></label>`
      : p.dir ? `<p class="hint">📁 Папка на ПК: ${esc(p.dir)}</p>` : ''}
    <label class="f"><span>Стек / технологии</span><input class="inp" id="pStack" value="${esc(p.stack)}" placeholder="Kotlin + Jetpack Compose, Room, Firebase…"></label>
    <label class="f"><span>Что это за приложение</span><textarea class="inp" id="pDesc" placeholder="Коротко: для кого, что умеет, какие главные экраны">${esc(p.desc)}</textarea></label>
    <label class="f"><span>Заметки для ИИ (стиль, цвета, правила кода)</span><textarea class="inp" id="pNotes" placeholder="Например: основной цвет #6C4BFF, тёмная тема, шрифт Inter, архитектура MVVM">${esc(p.notes)}</textarea>
      <div class="hint">Чем подробнее — тем точнее ТЗ, код и макеты.</div></label>
    <div class="row"><button class="btn pri" data-act="saveProject" data-id="${p.id}" data-new="${isNew ? 1 : ''}">Сохранить</button>
    ${isNew ? '' : `<span class="spacer"></span><button class="btn danger ghost" data-act="deleteProject" data-id="${p.id}">Удалить приложение</button>`}</div>`);
  setTimeout(() => $('#pName')?.focus(), 50);
}

// ---------- генерация документов ----------
function loadingHtml(text) {
  return `<div class="loading"><div class="spin"></div><div>${text}<div class="hint">Обычно 20–90 секунд. Можно не закрывать окно.</div></div></div>`;
}
async function generateDoc(ids, mode) {
  const ideas = ids.map(get).filter(Boolean);
  if (!ideas.length) return;
  const pid = ideas[0].projectId || null;
  let cancelled = false;
  const label = mode === 'design' ? '🎨 Рисую макет' : '📄 Пишу ТЗ и код';
  showModal(`<div class="dlg-h"><h2>${label}</h2><button class="x" data-act="closeModal">✕</button></div><div id="genBox">${loadingHtml(`${label} по ${ideas.length} ${ideas.length === 1 ? 'идее' : 'идеям'}…`)}</div>`,
    () => { cancelled = true; });
  const ideasStr = ideas.map((it, n) => ideaText(it, n + 1)).join('\n\n');
  const images = ideas.flatMap((i) => i.images || []);
  const step = (t) => { const b = $('#genBox'); if (b && !cancelled) b.innerHTML = loadingHtml(t); };
  try {
    const code = await relevantCode(get(pid), ideasStr, step);
    step(`${label} по ${ideas.length} ${ideas.length === 1 ? 'идее' : 'идеям'}${code ? ' с учётом кода проекта' : ''}…`);
    const request = `Вот мои идеи для обновления:${projectContext(pid)}\n\n${ideasStr}${code}`;
    const content = await aiChat([{ role: 'system', content: PROMPTS[mode] }, { role: 'user', content: userContent(request, images) }]);
    const h = content.match(/^#\s+(.+)$/m);
    const doc = {
      id: uid(), type: 'doc', projectId: pid, mode, content, request, ideaIds: ideas.map((i) => i.id), history: [],
      title: (h ? h[1].trim() : (mode === 'design' ? 'Макет: ' : 'ТЗ: ') + (ideas[0].title || firstLine(ideas[0].body))).slice(0, 120),
      createdAt: Date.now(),
    };
    save(doc, { quiet: true });
    for (const it of ideas) if ((it.status || 'idea') === 'idea') { it.status = 'planned'; save(it, { quiet: true }); }
    V.sel.clear();
    if (cancelled) { toast('Документ готов — он во вкладке «Документы»'); render(); return; }
    ED = null; modalClose = null;
    closeModal();
    openDoc(doc.id);
  } catch (e) {
    const box = $('#genBox');
    if (box && !cancelled) box.innerHTML = `<div class="err-box">❌ ${esc(e.message)}</div><div class="row" style="margin-top:12px"><button class="btn" data-act="goSettingsClose">⚙️ Настройки ИИ</button></div>`;
    else toast('Ошибка ИИ: ' + e.message);
  }
}
function openDoc(id) {
  V.page = 'doc'; V.docId = id; V.docEdit = false; V.q = '';
  document.body.classList.remove('side-open');
  render();
  $('#main').scrollTop = 0;
}
function previewHtml(html) {
  showModal(`<div class="dlg-h"><h2>👁 Макет</h2>
    <div class="seg"><button data-act="pvW" data-w="390px" class="on">📱 Телефон</button><button data-act="pvW" data-w="768px">Планшет</button><button data-act="pvW" data-w="100%">🖥 ПК</button></div>
    <button class="x" data-act="closeModal">✕</button></div>
    <iframe class="preview-frame" id="pvFrame" sandbox="allow-scripts" style="width:390px;max-width:100%"></iframe>`, null, true);
  $('#pvFrame').srcdoc = html;
}

// ================= действия =================
const ACT = {
  openSide: () => document.body.classList.add('side-open'),
  closeSide: () => document.body.classList.remove('side-open'),
  ovClick: (el, e) => { if (e.target === el && !ED) closeModal(); else if (e.target === el && ED) closeModal(); },
  closeModal: () => closeModal(),
  goProject: (el) => { V.page = 'project'; V.pid = el.dataset.id; V.q = ''; V.sel.clear(); V.tab = 'ideas'; document.body.classList.remove('side-open'); render(); $('#main').scrollTop = 0; },
  goSettings: () => { V.page = 'settings'; V.q = ''; V.sel.clear(); document.body.classList.remove('side-open'); render(); },
  goSettingsClose: () => { closeModal(); ACT.goSettings(); },
  tab: (el) => { V.tab = el.dataset.k; V.sel.clear(); renderMain(); },
  filter: (el) => { V.status = el.dataset.k; renderMain(); },
  clearSearch: () => { V.q = ''; render(); },
  syncNow: () => doSync(),
  newProject: () => { document.body.classList.remove('side-open'); editProject(null); },
  editProject: (el) => editProject(el.dataset.id),
  saveProject: (el) => {
    const name = $('#pName').value.trim();
    if (!name) { toast('Введите название'); return; }
    const p = el.dataset.new ? { id: el.dataset.id, type: 'project', createdAt: Date.now() } : get(el.dataset.id);
    const oldDir = p.dir || '';
    Object.assign(p, { name, emoji: $('#pEmoji').value.trim() || '📱', stack: $('#pStack').value.trim(), desc: $('#pDesc').value.trim(), notes: $('#pNotes').value.trim() });
    if ($('#pDir')) p.dir = $('#pDir').value.trim().replace(/^"|"$/g, '');
    save(p, { quiet: true });
    closeModal();
    V.page = 'project'; V.pid = p.id; V.q = '';
    if (p.dir && (p.dir !== oldDir || !p.passport)) { V.tab = 'passport'; render(); ACT.rescan(); return; }
    render();
  },
  pickDir: async (el) => {
    el.disabled = true; el.textContent = 'Окно выбора…';
    try { const { dir } = await api('/api/project/pick-folder'); if (dir) $('#pDir').value = dir; }
    catch (e) { toast(e.message); }
    el.disabled = false; el.textContent = 'Выбрать…';
  },
  rescan: async () => {
    const pid = V.pid;
    let cancelled = false;
    showModal(`<div class="dlg-h"><h2>🧬 Изучаю приложение</h2><button class="x" data-act="closeModal">✕</button></div><div id="genBox">${loadingHtml('Начинаю…')}</div>`, () => { cancelled = true; });
    try {
      await buildPassport(pid, (t) => { const b = $('#genBox'); if (b && !cancelled) b.innerHTML = loadingHtml(t); });
      if (!cancelled) closeModal();
      V.tab = 'passport';
      render();
      toast('Паспорт приложения готов');
    } catch (e) {
      const b = $('#genBox');
      if (b && !cancelled) b.innerHTML = `<div class="err-box">❌ ${esc(e.message)}</div>`; else toast('Ошибка: ' + e.message);
    }
  },
  togglePassEdit: () => { V.passEdit = !V.passEdit; renderMain(); },
  deleteProject: (el) => {
    const p = get(el.dataset.id);
    const ideas = all('idea').filter((i) => i.projectId === p.id);
    if (!confirm(`Удалить «${p.name}»? Его идеи (${ideas.length}) переедут во «Входящие».`)) return;
    for (const i of ideas) { i.projectId = null; save(i, { quiet: true }); }
    for (const d of all('doc').filter((d) => d.projectId === p.id)) { d.projectId = null; save(d, { quiet: true }); }
    remove(p);
    closeModal();
    V.pid = 'inbox';
    render();
  },
  newIdea: () => {
    const rec = { id: uid(), type: 'idea', projectId: get(V.pid) ? V.pid : null, title: '', body: '', kind: 'feature', status: 'idea', prio: 2, images: [], chat: [], createdAt: Date.now() };
    openIdea(null, rec);
  },
  openIdea: (el) => {
    if (V.sel.size) { ACT.pick(el); return; }
    openIdea(el.dataset.id);
  },
  pick: (el) => {
    const id = el.dataset.id;
    V.sel.has(id) ? V.sel.delete(id) : V.sel.add(id);
    renderMain();
  },
  selectAll: () => { const ids = filteredIdeas().map((i) => i.id); const allOn = ids.every((id) => V.sel.has(id)); ids.forEach((id) => allOn ? V.sel.delete(id) : V.sel.add(id)); renderMain(); },
  clearSel: () => { V.sel.clear(); renderMain(); },
  statusSel: (el) => { for (const id of V.sel) { const i = get(id); if (i) { i.status = el.dataset.k; save(i, { quiet: true }); } } V.sel.clear(); render(); toast('Готово'); },
  genSel: (el) => generateDoc([...V.sel], el.dataset.mode),
  deleteIdea: () => {
    if (!ED) return;
    if (ED.saved && !confirm('Удалить эту идею?')) return;
    const r = ED.rec;
    const wasSaved = ED.saved;
    ED = null; modalClose = null;
    closeModal();
    if (wasSaved) remove(r);
    render();
  },
  rmImg: (el) => { ED.rec.images.splice(+el.dataset.i, 1); $('#edImgs').innerHTML = imgsHtml(ED.rec); edChanged(true); },
  zoomImg: (el) => {
    const d = document.createElement('div');
    d.className = 'ov'; d.style.zIndex = 80; d.style.alignItems = 'center';
    d.innerHTML = `<img src="${el.src}" style="max-width:96vw;max-height:92vh;border-radius:10px">`;
    d.onclick = () => d.remove();
    document.body.appendChild(d);
  },
  aiRewrite: async () => {
    const r = ED.rec;
    if (!r.body?.trim() && !r.title?.trim()) { toast('Сначала напишите идею'); return; }
    const out = $('#aiOut');
    out.innerHTML = loadingHtml('Переписываю понятнее…');
    try {
      const text = await aiChat([{ role: 'system', content: PROMPTS.rewrite + projectContext(r.projectId) },
        { role: 'user', content: `Название: ${r.title || '-'}\n\n${r.body || ''}` }], { temperature: 0.3 });
      if (!ED || ED.rec !== r) return;
      ED.suggestion = text;
      out.innerHTML = `<div class="panel" style="margin:12px 0 0;max-width:none"><div class="md">${md(text)}</div>
        <div class="row" style="margin-top:10px"><button class="btn pri sm" data-act="applyRewrite" data-how="replace">Заменить текст</button>
        <button class="btn sm" data-act="applyRewrite" data-how="append">Добавить ниже</button><button class="btn sm ghost" data-act="dismissAi">Отмена</button></div></div>`;
    } catch (e) { out.innerHTML = `<div class="err-box" style="margin-top:12px">❌ ${esc(e.message)}</div>`; }
  },
  applyRewrite: (el) => {
    const r = ED.rec;
    r.body = el.dataset.how === 'replace' ? ED.suggestion : `${r.body || ''}\n\n${ED.suggestion}`.trim();
    $('#edBody').value = r.body;
    autosize($('#edBody'));
    $('#aiOut').innerHTML = '';
    edChanged(true);
  },
  dismissAi: () => { $('#aiOut').innerHTML = ''; },
  aiIdeaDoc: (el) => {
    const r = ED.rec;
    if (!r.body?.trim() && !r.title?.trim()) { toast('Сначала напишите идею'); return; }
    flushEditor();
    ED.saved = true;
    S.recs.set(r.id, r);
    generateDoc([r.id], el.dataset.mode);
  },
  chatSend: async () => {
    const inp = $('#chatIn');
    const text = inp.value.trim();
    if (!text || !ED) return;
    const r = ED.rec;
    r.chat = [...(r.chat || []), { role: 'user', content: text }];
    inp.value = '';
    $('#edChat').innerHTML = chatHtml(r) + '<div class="msg assistant" id="typing"><div class="spin" style="width:16px;height:16px;border-width:2px"></div></div>';
    edChanged(true);
    try {
      const sys = PROMPTS.chat + projectContext(r.projectId) + `\n\nИдея, которую обсуждаем:\nНазвание: ${r.title || '-'}\n${r.body || ''}`;
      const hist = r.chat.slice(-20).map((m) => ({ role: m.role, content: m.content }));
      if (r.images?.length && settings().sendImages) hist[hist.length - 1].content = userContent(text, r.images);
      const ans = await aiChat([{ role: 'system', content: sys }, ...hist], { temperature: 0.6 });
      r.chat = [...r.chat, { role: 'assistant', content: ans }];
      edChanged(true);
    } catch (e) { toast('Ошибка ИИ: ' + e.message); }
    if (ED && ED.rec === r) $('#edChat').innerHTML = chatHtml(r);
  },
  openDoc: (el) => openDoc(el.dataset.id),
  backFromDoc: () => { const d = get(V.docId); V.page = 'project'; V.tab = 'docs'; if (d) V.pid = d.projectId || 'inbox'; render(); },
  copyDoc: () => copyText(get(V.docId).content),
  shareDoc: () => { const d = get(V.docId); shareText(d.title, d.content); },
  downloadDoc: () => { const d = get(V.docId); downloadText(safeName(d.title) + '.md', d.content); },
  downloadHtml: () => { const d = get(V.docId); downloadText(safeName(d.title) + '.html', extractHtml(d.content), 'text/html'); },
  saveDocFolder: async () => {
    const d = get(V.docId);
    try {
      const j = await (await fetch('/api/export-file', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: safeName(d.title), content: d.content }) })).json();
      if (j.error) throw new Error(j.error);
      toast('Сохранено: ' + j.file);
    } catch (e) { toast('Ошибка: ' + e.message); }
  },
  saveDocProject: async () => {
    const d = get(V.docId);
    const p = get(d.projectId);
    try {
      const j = await api('/api/project/write', { dir: p.dir, name: safeName(d.title) + '.md', content: d.content });
      const html = extractHtml(d.content);
      if (html) await api('/api/project/write', { dir: p.dir, name: safeName(d.title) + '.html', content: html });
      toast('Сохранено: ' + j.file);
    } catch (e) { toast('Ошибка: ' + e.message); }
  },
  showUpdate: () => { document.body.classList.remove('side-open'); showUpdate(); },
  installUpdate: () => installUpdate(),
  checkUpdate: () => checkUpdate(true),
  previewDoc: () => previewHtml(extractHtml(get(V.docId).content)),
  pvW: (el) => { el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el)); $('#pvFrame').style.width = el.dataset.w; },
  toggleDocEdit: () => { V.docEdit = !V.docEdit; renderMain(); },
  undoDoc: () => {
    const d = get(V.docId);
    const prev = d.history.pop();
    if (prev == null) return;
    d.content = prev;
    save(d);
    toast('Вернул прошлую версию');
  },
  deleteDoc: () => {
    const d = get(V.docId);
    if (!confirm('Удалить документ?')) return;
    remove(d);
    ACT.backFromDoc();
  },
  refineDoc: async () => {
    const d = get(V.docId);
    const ask = $('#refineIn').value.trim();
    if (!ask) { toast('Напишите, что изменить'); return; }
    const out = $('#refineOut');
    const btn = document.querySelector('[data-act="refineDoc"]');
    btn.disabled = true;
    out.innerHTML = loadingHtml('Переделываю документ…');
    try {
      const content = await aiChat([
        { role: 'system', content: PROMPTS[d.mode] || PROMPTS.spec },
        { role: 'user', content: d.request || 'Идеи для обновления' },
        { role: 'assistant', content: d.content },
        { role: 'user', content: `Внеси правки: ${ask}\n\nВерни документ ЦЕЛИКОМ в том же формате, с учётом правок.` },
      ]);
      d.history = [...(d.history || []), d.content].slice(-5);
      d.content = content;
      save(d, { quiet: true });
      if (V.page === 'doc' && V.docId === d.id) { renderMain(); toast('Документ обновлён'); }
    } catch (e) {
      out.innerHTML = `<div class="err-box" style="margin-top:12px">❌ ${esc(e.message)}</div>`;
      btn.disabled = false;
    }
  },
  copyCode: (el) => copyText(el.closest('.code').querySelector('code').textContent),
  toggleKey: () => { const k = $('#keyInp'); k.type = k.type === 'password' ? 'text' : 'password'; },
  loadModels: async () => {
    const hint = $('#modelsHint');
    hint.textContent = 'Загружаю…';
    try {
      const j = await aiRequest('/models');
      const ids = (j.data || j.models || []).map((m) => m.id || m.name || m).filter((x) => typeof x === 'string').sort();
      $('#models').innerHTML = ids.map((id) => `<option value="${esc(id)}">`).join('');
      hint.textContent = ids.length ? `Найдено моделей: ${ids.length}. Кликните в поле «Модель», чтобы выбрать.` : 'Список пуст — впишите название модели вручную.';
    } catch (e) { hint.textContent = '❌ ' + e.message; }
  },
  testAi: async () => {
    const el = $('#aiTest');
    el.textContent = 'Проверяю…';
    try {
      const a = await aiChat([{ role: 'user', content: 'Ответь одним словом: работает?' }], { temperature: 0 });
      el.textContent = '✅ ИИ ответил: ' + a.slice(0, 80);
    } catch (e) { el.textContent = '❌ ' + e.message; }
  },
  saveSync: async () => {
    const url = normalizeAddr($('#syncUrl').value);
    const token = $('#syncToken').value.trim().toUpperCase();
    localStorage.syncUrl = url;
    localStorage.syncToken = token;
    $('#syncUrl').value = url;
    setSync('busy', 'Проверяю связь…');
    try {
      const r = await fetch(url + '/api/ping', { headers: { 'x-obnova-token': token } });
      const j = await r.json();
      if (j.name !== 'obnova') throw new Error('Это не программа Обнова');
      if (!j.authed) throw new Error('Неверный код доступа');
      toast('Подключено к ПК ✅');
      doSync();
    } catch (e) {
      setSync('err', /fetch|network|Failed/i.test(e.message) ? 'ПК не найден по этому адресу' : e.message);
    }
  },
  theme: (el) => {
    localStorage.theme = el.dataset.k;
    document.documentElement.classList.toggle('light', el.dataset.k === 'light');
    renderMain();
  },
  exportAll: () => {
    const data = JSON.stringify({ app: 'obnova', exportedAt: Date.now(), records: [...S.recs.values()].filter((r) => !r.deleted && r.type !== 'settings') }, null, 1);
    const name = `obnova-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (isNative) shareText(name, data); else downloadText(name, data, 'application/json');
  },
};

// ================= события =================
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  if (el.dataset.act === 'ovClick' && e.target !== el) return;
  e.stopPropagation();
  fn(el, e);
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'search') { V.q = t.value.trim(); renderMain(); return; }
  const key = t.dataset.in;
  if (!key) return;
  if (key.startsWith('ed:') && ED) {
    const f = key.slice(3);
    ED.rec[f] = f === 'prio' ? Number(t.value) : f === 'projectId' ? (t.value || null) : t.value;
    if (f === 'body') autosize(t);
    edChanged(t.tagName === 'SELECT');
  } else if (key.startsWith('set:')) {
    const f = key.slice(4);
    const st = settings();
    st[f] = t.type === 'checkbox' ? t.checked : t.value.trim();
    clearTimeout(ACT._setT);
    ACT._setT = setTimeout(() => save(st, { quiet: true }), 400);
  } else if (key === 'passport') {
    const p = get(V.pid);
    if (!p) return;
    p.passport = t.value;
    clearTimeout(ACT._passT);
    ACT._passT = setTimeout(() => save(p, { quiet: true }), 500);
  } else if (key === 'docTitle' || key === 'docContent') {
    const d = get(V.docId);
    if (!d) return;
    d[key === 'docTitle' ? 'title' : 'content'] = t.value;
    clearTimeout(ACT._docT);
    ACT._docT = setTimeout(() => save(d, { quiet: true }), 500);
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'edFile') { addImages([...t.files]); t.value = ''; }
  if (t.id === 'importFile' && t.files[0]) {
    const f = t.files[0];
    f.text().then((txt) => {
      const j = JSON.parse(txt);
      let n = 0;
      for (const r of j.records || []) { if (r && r.id && r.type) { const cur = S.recs.get(r.id); if (!cur || (cur.updatedAt || 0) < (r.updatedAt || 0)) { save(r, { quiet: true }); n++; } } }
      render(); toast(`Загружено записей: ${n}`);
    }).catch((err) => toast('Ошибка файла: ' + err.message));
    t.value = '';
  }
});
document.addEventListener('paste', (e) => {
  if (!ED) return;
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); addImages(files); toast('Картинка добавлена'); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const zoom = [...document.querySelectorAll('body > .ov')].pop();
    if (zoom) { zoom.remove(); return; }
    if ($('#modal').innerHTML) closeModal();
    else if (V.sel.size) { V.sel.clear(); renderMain(); }
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'chatIn') ACT.chatSend();
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'refineIn') ACT.refineDoc();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n' && !$('#modal').innerHTML) { e.preventDefault(); ACT.newIdea(); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) { doSync(); checkUpdate(false); } });

// кнопка «назад» на Android
function setupBackButton() {
  const App = window.Capacitor?.Plugins?.App;
  if (!App) return;
  App.addListener('backButton', () => {
    const zoom = [...document.querySelectorAll('body > .ov')].pop();
    if (zoom) return zoom.remove();
    if ($('#modal').innerHTML) return closeModal();
    if (document.body.classList.contains('side-open')) return document.body.classList.remove('side-open');
    if (V.sel.size) { V.sel.clear(); return renderMain(); }
    if (V.q) { V.q = ''; return render(); }
    if (V.page === 'doc') return ACT.backFromDoc();
    if (V.page !== 'project' || V.pid !== 'inbox') { V.page = 'project'; V.pid = 'inbox'; V.tab = 'ideas'; return render(); }
    App.exitApp();
  });
}

// ================= старт =================
(async function start() {
  if (localStorage.theme === 'light') document.documentElement.classList.add('light');
  try {
    idb = await idbOpen();
    for (const r of await idbAll()) S.recs.set(r.id, r);
  } catch (e) {
    alert('Не удалось открыть хранилище: ' + e.message);
  }
  if (!all('project').length && !all('idea').length && !localStorage.welcomed) {
    localStorage.welcomed = 1;
  }
  render();
  setupBackButton();
  if (isNative) {
    try { upd.current = (await window.Capacitor.Plugins.App.getInfo()).version; } catch {}
    localStorage.updChecked = 0;
    checkUpdate(false);
  }
  if (syncBase()) doSync(); else setSync('off', onServer ? '' : 'Не подключено к ПК — откройте Настройки');
  setInterval(() => { if (!document.hidden && syncBase()) doSync(); }, 12000);
})();
