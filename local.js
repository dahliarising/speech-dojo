// 광고 없는 섀도잉 — 폰에 넣어 둔 소리 묶음(영상 하나 = m4a 하나)을 IndexedDB에 두고 틀어 준다.
// 소리 파일은 저작권 있는 원본이라 사이트에는 없다. 맥에서 만든 묶음을 사용자가 폰으로 옮겨 설정에서 불러온다.
import { until, audioMode } from './voice.js';

const DB = 'sd-audio';
const STORE = 'files';
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let el = null;

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('저장소를 못 엶'));
  });
}

async function run(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error ?? new Error('저장 실패'));
      t.onabort = () => reject(t.error ?? new Error('저장 취소됨(폰 저장 공간 부족일 수 있음)'));
    });
  } finally {
    db.close();
  }
}

/** 고른 m4a 파일들을 저장한다. 파일 이름 = 영상 id. @returns {Promise<number>} 저장한 개수 */
export async function saveAudio(files, onProgress) {
  await navigator.storage?.persist?.().catch(() => false);   // 사파리가 오래 안 쓴 저장소를 지우지 않게 부탁
  let n = 0;
  for (const f of files) {
    if (!/\.m4a$/i.test(f.name)) continue;
    const id = f.name.replace(/\.m4a$/i, '');
    // 사파리는 File을 그대로 IndexedDB에 넣으면 실패할 때가 있어 바이트로 옮겨 담는다
    const blob = new Blob([await f.arrayBuffer()], { type: 'audio/mp4' });
    await run('readwrite', (s) => s.put(blob, id));
    onProgress?.(++n);
  }
  return n;
}

/** @returns {Promise<string[]>} 저장돼 있는 영상 id들 */
export const audioIds = () => run('readonly', (s) => s.getAllKeys()).catch(() => []);

/** @returns {Promise<Blob|null>} */
export const getAudio = (id) => run('readonly', (s) => s.get(id)).then((b) => b ?? null).catch(() => null);

export const clearAudio = () => run('readwrite', (s) => s.clear());

/** 시작 버튼을 누른 그 순간에 불러야 한다 — 폰은 탭 안에서 한 번 재생한 소리 요소만 나중에도 틀어 준다 */
export function unlockAudio() {
  el ??= new Audio();
  el.src = SILENT_WAV;
  el.play().catch(() => {});
}

/** yt.js의 mountPlayer와 같은 모양. s·e는 소리 묶음 파일 기준 초. */
export function mountLocalPlayer(blob) {
  el ??= new Audio();
  const url = URL.createObjectURL(blob);
  let ready = false;
  el.onloadedmetadata = () => { ready = true; };
  el.src = url;
  el.load();
  return {
    started: async () => until(() => ready, 10000),
    pause: () => el.pause(),
    async playSegment(s, e) {
      audioMode('playback');
      el.volume = 1;
      el.currentTime = s;
      try { await el.play(); } catch { return false; }
      const r = await until(() => el.currentTime >= e || el.ended, (e - s + 4) * 1000);
      el.pause();
      if (r === 'skip') return true;
      // 재생 위치가 거의 안 움직였으면 실제로는 소리가 안 난 것 — 실패로 알린다
      return el.currentTime - s > Math.min(0.5, (e - s) / 2);
    },
    destroy() {
      el.pause();
      el.onloadedmetadata = null;
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
    },
  };
}
