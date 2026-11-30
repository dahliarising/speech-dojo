// 입장(비번) → 홈 → 훈련 → 기록·설정. 기록과 키는 이 폰의 localStorage에만 둔다.
import { decryptJson, encryptJson } from './crypto.js';
import { streakDays, localDate, numbersLine } from './core.js';
import { Aborted, abortAll, resetAbort, speak, prime, skipStep } from './voice.js';
import { createCoach } from './coach.js';
import { saveAudio, audioIds, clearAudio, unlockAudio } from './local.js';
import { runShadow, runImpromptu, runPressure, runTalk, runCourse } from './drills.js';

const HISTORY_MAX = 300;
const KEYS = { history: 'sd_hist', shadow: 'sd_shadow_pos', shadowMap: 'sd_shadow_map', speaker: 'sd_speaker', agenda: 'sd_agenda', apiKey: 'sd_key', pin: 'sd_pin', meter: 'sd_meter' };
const RUN = { shadow: runShadow, impromptu: runImpromptu, pressure: runPressure, talk: runTalk, course: runCourse };
const MODE_NAME = { shadow: '섀도잉', impromptu: '한마디', pressure: '압박 리허설', talk: '대화' };

const $ = (id) => document.getElementById(id);
const app = { data: null, pin: '', apiKey: '' };

const readJson = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const store = {
  history: () => readJson(KEYS.history, []),
  add: (entry) => localStorage.setItem(KEYS.history, JSON.stringify([...store.history(), entry].slice(-HISTORY_MAX))),
  /** 고른 화자(없거나 목록에서 빠졌으면 첫 사람) */
  speaker: (speakers) => speakers.find((s) => s.name === localStorage.getItem(KEYS.speaker)) ?? speakers[0],
  setSpeaker: (name) => localStorage.setItem(KEYS.speaker, name),
  /** 화자별 섀도잉 진도. 화자를 고르기 전 판(진도 하나짜리)의 값은 첫 화자의 진도로 이어받는다. */
  shadowPos: (name) => readJson(KEYS.shadowMap, {})[name]
    ?? (name === app.data.shadow.speakers[0].name ? readJson(KEYS.shadow, null) : null)
    ?? { video: 0, part: 0 },
  setShadowPos: (name, pos) => localStorage.setItem(KEYS.shadowMap, JSON.stringify({ ...readJson(KEYS.shadowMap, {}), [name]: pos })),
  agenda: () => localStorage.getItem(KEYS.agenda) ?? '',
  meterOn: () => localStorage.getItem(KEYS.meter) !== 'off',
  setMeter: (on) => localStorage.setItem(KEYS.meter, on ? 'on' : 'off'),
};

function show(view) {
  for (const el of document.querySelectorAll('.view')) el.hidden = el.id !== view;
  if (view === 'home') renderHome();
  if (view === 'history') renderHistory();
  if (view === 'speakers') renderSpeakers();
  if (view === 'settings') renderSettings();
  window.scrollTo(0, 0);
}

const setMsg = (el, text) => { el.textContent = text; el.hidden = !text; };

// ── 입장 ──────────────────────────────────────────────
async function unlock(pin) {
  const res = await fetch('data.enc.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error(`훈련 데이터를 못 받음 (${res.status})`);
  const box = await res.json();
  app.data = await decryptJson(box, pin);       // 비번이 틀리면 여기서 예외
  app.pin = pin;
  sessionStorage.setItem(KEYS.pin, pin);
  const keyBox = readJson(KEYS.apiKey, null);
  if (keyBox) app.apiKey = (await decryptJson(keyBox, pin).catch(() => ({ k: '' }))).k;
}

async function tryPin(pin) {
  const msg = $('pinMsg');
  msg.textContent = '여는 중…';
  try {
    await unlock(pin);
    msg.textContent = '';
    show('home');
  } catch (err) {
    // 복호화 실패(OperationError)만 "비번 틀림", 나머지는 원인을 그대로 보여 준다
    msg.textContent = err?.name === 'OperationError' ? '비번이 맞지 않아요.' : `열지 못했어요: ${err?.message ?? err}`;
    $('pin').value = '';
    sessionStorage.removeItem(KEYS.pin);
  }
}

// ── 홈 ────────────────────────────────────────────────
function renderHome() {
  const history = store.history();
  const n = streakDays(history, localDate());
  $('streak').textContent = n ? `연속 ${n}일` : '오늘 첫 훈련';
  const fix = history.filter((h) => h.fix).at(-1)?.fix;
  setMsg($('lastFix'), fix ? `지난번 고칠 것 — ${fix}` : '');
  $('keyNote').hidden = Boolean(app.apiKey);
  const who = store.speaker(app.data.shadow.speakers);
  $('shadowWho').textContent = `${who.name} 따라 말하기 · 3분`;
}

// ── 화자 선택 ─────────────────────────────────────────
const partsDone = (sp, pos) => sp.videos.slice(0, pos.video).reduce((a, v) => a + v.parts.length, 0) + pos.part;
const partsTotal = (sp) => sp.videos.reduce((a, v) => a + v.parts.length, 0);

function renderSpeakers() {
  const { speakers } = app.data.shadow;
  const current = store.speaker(speakers).name;
  $('speakerList').replaceChildren(...speakers.map((sp, i) => {
    const b = el('button', `mode c${(i % 4) + 1}${sp.name === current ? ' picked' : ''}`);
    b.append(el('b', '', `${sp.name === current ? '▶ ' : ''}${sp.name}`),
      el('span', '', `${sp.role} · ${partsDone(sp, store.shadowPos(sp.name))}/${partsTotal(sp)} 분량`));
    b.addEventListener('click', () => { store.setSpeaker(sp.name); show('home'); });
    return b;
  }));
}

// ── 훈련 ──────────────────────────────────────────────
const ui = {
  stage({ kind, status, big, sub = '' }) {
    $('session').dataset.kind = kind;
    $('status').textContent = status;
    $('big').textContent = big;
    $('sub').textContent = sub;
  },
  count: (n) => { $('count').textContent = n === null || n === undefined ? '' : String(n); },
  live: (text) => { $('live').textContent = text; },
  error: (text) => setMsg($('sessionError'), text),
};

async function start(kind) {
  prime();                                   // 탭 안에서 소리를 풀어 둔다(폰은 첫 소리가 탭에서 나와야 한다)
  unlockAudio();
  resetAbort();
  setMsg($('homeError'), '');
  ui.stage({ kind: 'think', status: '준비', big: '' });
  ui.count(null); ui.live(''); ui.error('');
  show('session');
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  const ctx = {
    data: app.data, ui, store, playerBox: $('player'),
    coach: app.apiKey ? createCoach(app.apiKey, app.data.goal) : null,
  };
  let failure = '';
  try {
    await RUN[kind](ctx);
    ui.stage({ kind: 'coach', status: 'STAGE CLEAR', big: '수고했어요' });
    await speak('훈련 끝. 수고했어요.');
  } catch (err) {
    if (!(err instanceof Aborted)) failure = err instanceof Error ? err.message : String(err);
  } finally {
    abortAll();
    await lock?.release().catch(() => {});
  }
  show('home');
  setMsg($('homeError'), failure);
}

// ── 기록 ──────────────────────────────────────────────
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

function entryNode(h) {
  const box = el('article', 'entry');
  box.append(el('h2', '', `${h.d} · ${MODE_NAME[h.mode] ?? h.mode} — ${h.topic}`));
  if (h.mode === 'shadow') {
    box.append(el('p', '', `${h.hit}/${h.total} 구절 따라 말함${h.speedRatio ? ` · 원본 대비 ${h.speedRatio}배 길이` : ''}`));
    if (h.span !== undefined) box.append(el('p', '', `억양 폭 ${h.origSpan ? `원본 ${h.origSpan} · ` : ''}나 ${h.span}반음`));
  } else {
    box.append(el('p', '', numbersLine({ pace: h.pace, blocks: h.blocks, silent: !h.pace }, { total: h.fillers ?? 0 })));
    if (h.span !== undefined) box.append(el('p', '', `억양 폭 ${h.span}반음 · 구절 끝 크기 ${h.endDrop}dB`));
    if (h.good) box.append(el('p', '', `잘한 것: ${h.good}`));
    if (h.improved) box.append(el('p', '', `나아진 것: ${h.improved}`));
    if (h.fix) box.append(el('p', 'fix', `고칠 것: ${h.fix}`));
  }
  const said = h.transcripts?.map((t, i) => `${i + 1}차: ${t}`)
    ?? h.turns?.map((t) => `${t.who}: ${t.text}`)
    ?? h.lines?.map((l) => `${l.ref}\n → ${l.said || '(안 들림)'}`);
  if (said?.length) {
    const d = el('details');
    d.append(el('summary', '', '내가 한 말 보기'), el('p', 'said', said.join('\n\n')));
    box.append(d);
  }
  return box;
}

function renderHistory() {
  const rows = store.history().slice(-60).reverse();
  $('historyList').replaceChildren(...(rows.length ? rows.map(entryNode) : [el('p', 'msg', '아직 기록이 없어요.')]));
}

// ── 설정 ──────────────────────────────────────────────
function renderSettings() {
  $('apiKey').value = '';
  $('keyMsg').textContent = app.apiKey ? '키가 저장돼 있어요.' : '저장된 키가 없어요.';
  $('agenda').value = store.agenda();
  $('agendaMsg').textContent = '';
  $('meter').checked = store.meterOn();
  renderAudio();
}

// ── 광고 없는 섀도잉: 소리 묶음 ───────────────────────
const allVideoIds = () => app.data.shadow.speakers.flatMap((sp) => sp.videos.map((v) => v.id));

async function renderAudio(note = '') {
  const have = new Set(await audioIds());
  const all = allVideoIds();
  const n = all.filter((id) => have.has(id)).length;
  $('audioMsg').textContent = note || (n ? `폰에 ${n}/${all.length}편이 들어 있어요. 이 화자들은 광고 없이 재생됩니다.` : '아직 없어요. 지금은 유튜브 영상으로 재생합니다(광고가 나올 수 있음).');
}

async function loadAudio(e) {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  try {
    const n = await saveAudio(files, (k) => { $('audioMsg').textContent = `저장 중… ${k}/${files.length}`; });
    await renderAudio(n ? '' : 'm4a 파일이 없어요. 압축을 푼 폴더 안의 파일들을 골라 주세요.');
  } catch (err) {
    await renderAudio(`저장하지 못했어요: ${err?.message ?? err}`);
  }
}

async function saveKey() {
  const value = $('apiKey').value.trim();
  if (!value.startsWith('sk-ant-')) { $('keyMsg').textContent = 'sk-ant- 로 시작하는 키를 넣어 주세요.'; return; }
  localStorage.setItem(KEYS.apiKey, JSON.stringify(await encryptJson({ k: value }, app.pin)));
  app.apiKey = value;
  renderSettings();
}

function deleteKey() {
  localStorage.removeItem(KEYS.apiKey);
  app.apiKey = '';
  renderSettings();
}

// ── 연결 ──────────────────────────────────────────────
$('pin').addEventListener('input', (e) => {
  const pin = e.target.value.replace(/\D/g, '');
  e.target.value = pin;
  if (pin.length === 4) tryPin(pin);
});
for (const b of document.querySelectorAll('[data-run]')) b.addEventListener('click', () => start(b.dataset.run));
for (const b of document.querySelectorAll('[data-show]')) b.addEventListener('click', () => show(b.dataset.show));
$('stop').addEventListener('click', abortAll);
$('skip').addEventListener('click', skipStep);
$('meter').addEventListener('change', (e) => store.setMeter(e.target.checked));
$('audioFiles').addEventListener('change', loadAudio);
$('clearAudio').addEventListener('click', async () => { await clearAudio().catch(() => {}); renderAudio(); });
$('saveKey').addEventListener('click', saveKey);
$('deleteKey').addEventListener('click', deleteKey);
$('saveAgenda').addEventListener('click', () => {
  localStorage.setItem(KEYS.agenda, $('agenda').value.trim());
  $('agendaMsg').textContent = '저장했어요.';
});

// 같은 탭에서 새로 고치면 비번을 다시 묻지 않는다
const remembered = sessionStorage.getItem(KEYS.pin);
if (remembered) tryPin(remembered); else $('pin').focus();
