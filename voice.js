// 귀와 입으로만 돌아가는 진행부 — 읽어 주기(TTS)·받아쓰기(STT)·삑 소리·기다리기.
// 폰 브라우저 기능만 쓴다. 아이폰은 사파리 탭에서만 받아쓰기가 된다(홈 화면 앱·크롬은 미확인/미지원).
import { syllables, isSkipWord } from './core.js';
import { rmsDb, detectPitch, FRAME_SEC } from './prosody.js';

export class Aborted extends Error {
  constructor() { super('중단'); this.name = 'Aborted'; }
}

const TICK_MS = 200;
const state = { aborted: false, stopCurrent: null, skipCurrent: null, repeat: false, audio: null };

export function resetAbort() { state.aborted = false; state.repeat = false; }

/**
 * 아이폰 사파리 소리 경로. 마이크를 한 번 쓰면 이후 소리가 수화기(귀에 대는 쪽)로 작게 나가는 일이 있어(추정, 11/30 "손석희 안 나온다"),
 * 틀 때는 'playback', 들을 때는 'play-and-record'로 바꿔 준다. 지원 안 하는 브라우저에서는 아무 일도 안 한다.
 */
export function audioMode(kind) {
  try { if (navigator.audioSession) navigator.audioSession.type = kind; } catch { /* 지원 안 함 */ }
}

/** 지금 하던 것(읽기·듣기·대기)을 끊고 이후 단계도 전부 Aborted로 끝낸다 */
export function abortAll() {
  state.aborted = true;
  window.speechSynthesis?.cancel();
  state.stopCurrent?.();
}

const guard = () => { if (state.aborted) throw new Aborted(); };

/** 지금 차례(읽기·대기·듣기·원본 재생) 하나만 끝내고 다음으로 넘어간다. 훈련은 계속된다. */
export function skipStep() {
  state.skipCurrent?.();
}

/** 지금 차례를 끝내고 같은 차례를 다시 한다(섀도잉은 구절을 다시 들려준다). 훈련 쪽이 consumeRepeat()로 확인한다. */
export function repeatStep() {
  state.repeat = true;
  state.skipCurrent?.();
}

export function consumeRepeat() {
  const r = state.repeat;
  state.repeat = false;
  return r;
}

/** 사용자가 누른 그 순간에 불러야 한다 — 폰은 탭 안에서 시작한 소리만 이후에도 내 준다 */
export function prime() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (Ctx) {
    state.audio ??= new Ctx();
    state.audio.resume().catch(() => {});
  }
  if (window.speechSynthesis) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  }
}

/** 조건이 참이 될 때까지. 시간 초과면 false, 건너뛰기면 'skip'. 중단되면 Aborted. */
export function until(cond, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const end = (fn, v) => { clearInterval(id); if (state.skipCurrent === skip) state.skipCurrent = null; fn(v); };
    const skip = () => end(resolve, 'skip');
    state.skipCurrent = skip;
    const id = setInterval(() => {
      if (state.aborted) end(reject, new Aborted());
      else if (cond()) end(resolve, true);
      else if (performance.now() - t0 >= timeoutMs) end(resolve, false);
    }, 50);
  });
}

/** n초 기다리며 남은 초를 알려 준다 */
export async function wait(sec, onTick) {
  guard();
  const t0 = performance.now();
  onTick?.(sec);
  await until(() => {
    onTick?.(Math.max(0, Math.ceil(sec - (performance.now() - t0) / 1000)));
    return false;
  }, sec * 1000);
  onTick?.(null);
}

const koVoice = () => (window.speechSynthesis?.getVoices() ?? []).find((v) => v.lang?.startsWith('ko'));

/** 한국어로 읽어 준다. 끝나면 resolve. */
export function speak(text) {
  return new Promise((resolve, reject) => {
    if (state.aborted) return reject(new Aborted());
    const synth = window.speechSynthesis;
    if (!synth || !text) return resolve();
    audioMode('playback');
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'ko-KR';
    const v = koVoice();
    if (v) u.voice = v;
    let settled = false;
    const done = (fn, arg) => { if (settled) return; settled = true; clearTimeout(safety); state.stopCurrent = null; state.skipCurrent = null; fn(arg); };
    // 사파리는 가끔 onend를 안 준다 → 글자 수에 비례한 시간이 지나면 넘어간다
    const safety = setTimeout(() => done(resolve), 4000 + text.length * 260);
    u.onend = () => done(resolve);
    u.onerror = () => (state.aborted ? done(reject, new Aborted()) : done(resolve));
    state.stopCurrent = () => done(reject, new Aborted());
    state.skipCurrent = () => { synth.cancel(); done(resolve); };
    synth.speak(u);
  });
}

/** 삑. 시작 신호·남은 시간 신호. */
export async function beep(freq = 880, ms = 180) {
  guard();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  state.audio ??= new Ctx();
  const ctx = state.audio;
  if (ctx.state === 'suspended') await ctx.resume();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = freq;
  gain.gain.value = 0.25;
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + ms / 1000);
  await new Promise((r) => setTimeout(r, ms + 60));
}

/** 받아쓰기와 나란히 마이크 파형을 받아 성량·높이를 프레임마다 잰다 */
async function startMeter() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const Ctx = window.AudioContext || window.webkitAudioContext;
  state.audio ??= new Ctx();
  const ctx = state.audio;
  if (ctx.state === 'suspended') await ctx.resume();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const frames = [];
  const id = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    frames.push({ db: rmsDb(buf), f0: detectPitch(buf, ctx.sampleRate) });
  }, FRAME_SEC * 1000);
  return {
    frames,
    stop() {
      clearInterval(id);
      source.disconnect();
      for (const t of stream.getTracks()) t.stop();
    },
  };
}

/**
 * 받아쓰기로 듣는다.
 * @param {{maxSec: number, silenceEndSec?: number, minSec?: number, warnAtSec?: number,
 *          meter?: boolean, onText?: (t: string) => void, onTick?: (left: number|null) => void}} o
 *   meter: 성량·억양도 같이 잰다(마이크를 한 번 더 연다 — 폰에서 받아쓰기와 부딪치면 frames가 비거나 글이 안 온다)
 *   silenceEndSec: 말하다가 이만큼 조용하면 끝난 것으로 본다(minSec 이후에만)
 * @returns {Promise<{text: string, events: {t: number, len: number}[], durationMs: number, frames: {db: number, f0: number}[]}>}
 */
export function listen(o) {
  return new Promise((resolve, reject) => {
    if (state.aborted) return reject(new Aborted());
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return reject(new Error('이 브라우저는 받아쓰기가 안 됩니다. 아이폰 사파리로 열어 주세요.'));
    const t0 = performance.now();
    const events = [];
    let finals = '', interim = '', rec = null, settled = false, warned = false, meter = null;
    const text = () => `${finals} ${interim}`.replace(/\s+/g, ' ').trim();
    const cleanup = () => {
      settled = true;
      clearInterval(timer);
      state.stopCurrent = null;
      state.skipCurrent = null;
      o.onTick?.(null);
      meter?.stop();
      if (rec) { rec.onend = null; rec.onresult = null; rec.onerror = null; try { rec.stop(); } catch { /* 이미 멈춤 */ } }
    };
    const finish = () => { if (settled) return; cleanup(); resolve({ text: text(), events, durationMs: performance.now() - t0, frames: meter?.frames ?? [] }); };
    const fail = (err) => { if (settled) return; cleanup(); reject(err); };

    const start = () => {
      audioMode('play-and-record');
      rec = new SR();
      rec.lang = 'ko-KR';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finals = `${finals} ${r[0].transcript}`; else interim += r[0].transcript;
        }
        const len = syllables(text());
        if (!events.length || len > events.at(-1).len) events.push({ t: performance.now() - t0, len });
        o.onText?.(text());
        if (isSkipWord(text())) finish();       // "다음"이라고 하면 바로 넘어간다
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          fail(new Error('마이크·받아쓰기 권한이 꺼져 있어요. 사파리 설정에서 마이크를 허용해 주세요.'));
        }
      };
      // 받아쓰기는 조용하거나 1분쯤 지나면 스스로 끝난다 → 시간이 남았으면 다시 건다
      rec.onend = () => {
        if (settled) return;
        finals = text();
        interim = '';
        try { start(); } catch { finish(); }
      };
      rec.start();
    };

    const timer = setInterval(() => {
      const el = (performance.now() - t0) / 1000;
      if (state.aborted) return fail(new Aborted());
      o.onTick?.(Math.max(0, Math.ceil(o.maxSec - el)));
      if (o.warnAtSec && !warned && el >= o.warnAtSec) { warned = true; beep(660, 90).catch(() => {}); }
      if (el >= o.maxSec) return finish();
      const last = events.at(-1);
      if (o.silenceEndSec && last && el >= (o.minSec ?? 0) && el - last.t / 1000 >= o.silenceEndSec) finish();
    }, TICK_MS);
    state.stopCurrent = () => fail(new Aborted());
    state.skipCurrent = () => finish();
    // 측정기는 못 켜도 훈련은 계속한다(수치만 빠진다)
    if (o.meter && navigator.mediaDevices?.getUserMedia) {
      startMeter().then((m) => (settled ? m.stop() : (meter = m))).catch(() => {});
    }
    try { start(); } catch (err) { fail(err instanceof Error ? err : new Error(String(err))); }
  });
}
