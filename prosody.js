// 성량·억양 — 마이크 파형에서 직접 잰다(순수 함수, 테스트 대상).
// 억양 폭은 voice-library/tools/prosody.py와 같은 정의: 목소리 높이의 5~95% 폭(반음). 자연스러운 말은 7~15.
// 폰 마이크·차 소음에 따라 달라지는 추정치다. 문턱값은 실제 녹음으로 조정한다.

export const FRAME_SEC = 0.05;        // 한 프레임 간격
const TARGET_RATE = 12000;            // 높이 찾기는 이 근처 샘플레이트로 줄여서 한다
const F_MIN = 70, F_MAX = 400;        // 사람 말소리 높이 범위(Hz)
const CLARITY_MIN = 0.6;              // 주기성이 이보다 약하면 목소리가 아닌 것으로
const VOICE_OVER_FLOOR_DB = 6;        // 바닥 소음보다 이만큼 크면 말소리
const MIN_VOICED_SEC = 1;
const RUN_GAP_SEC = 0.3;              // 이보다 짧은 끊김은 같은 구절
const RUN_MIN_SEC = 1.2;
const OCTAVE_GUARD_ST = 9;          // 중앙값에서 이보다 먼 높이는 옥타브를 잘못 잡은 것으로 보고 뺀다(한 옥타브 = 12반음)              // 이보다 짧은 구절은 끝 힘을 안 본다
export const SPAN_FLAT = 7;           // 억양 폭이 이보다 좁으면 단조로움
export const SPAN_WIDE = 15;          // 이보다 넓으면 과장
export const END_DROP_WEAK = -8;      // 끝이 이만큼(dB) 작아지면 "끝이 흐려짐". 자연스러운 내림은 -3~-6 정도(추정)

const r1 = (x) => Math.round(x * 10) / 10;
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const percentile = (sorted, p) => {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};

/** @param {Float32Array} samples @returns {number} dBFS */
export function rmsDb(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return 20 * Math.log10(Math.sqrt(sum / (samples.length || 1)) + 1e-9);
}

/**
 * 자기상관으로 목소리 높이를 찾는다.
 * @param {Float32Array} samples @param {number} sampleRate
 * @returns {number} Hz, 목소리가 아니면 0
 */
export function detectPitch(samples, sampleRate) {
  const step = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const rate = sampleRate / step;
  const n = Math.floor(samples.length / step);
  const x = new Float32Array(n);
  let avg = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < step; k++) s += samples[i * step + k];
    x[i] = s / step;
    avg += x[i];
  }
  avg /= n || 1;
  let energy = 0;
  for (let i = 0; i < n; i++) { x[i] -= avg; energy += x[i] * x[i]; }
  if (energy / (n || 1) < 1e-7) return 0;                      // 사실상 무음

  const minLag = Math.floor(rate / F_MAX), maxLag = Math.min(Math.ceil(rate / F_MIN), n - 2);
  const corr = new Float32Array(maxLag + 2);
  let best = 0;
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i + lag < n; i++) { ab += x[i] * x[i + lag]; aa += x[i] * x[i]; bb += x[i + lag] * x[i + lag]; }
    corr[lag] = aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
    if (lag <= maxLag && corr[lag] > best) best = corr[lag];
  }
  if (best < CLARITY_MIN) return 0;
  // 한 옥타브 아래로 잘못 잡지 않게: 가장 높은 봉우리의 90%를 넘는 첫 봉우리를 고른다
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (corr[lag] >= best * 0.9 && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1]) {
      const a = corr[lag - 1], b = corr[lag], c = corr[lag + 1];
      const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;   // 봉우리 위치 보정
      return rate / (lag + shift);
    }
  }
  return 0;
}

/**
 * 프레임 열 → 성량·억양 통계.
 * @param {{db: number, f0: number}[]} frames FRAME_SEC 간격
 */
export function prosodyStats(frames) {
  const none = { available: false, pitchSpanSt: 0, f0Median: 0, loudSdDb: 0, endDropDb: 0, voicedSec: 0 };
  if (frames.length < 20) return none;
  const floor = percentile(frames.map((f) => f.db).sort((a, b) => a - b), 0.1);
  const loud = (f) => f.db > floor + VOICE_OVER_FLOOR_DB;
  const voiced = frames.filter((f) => f.f0 > 0 && loud(f));
  const voicedSec = voiced.length * FRAME_SEC;
  if (voicedSec < MIN_VOICED_SEC) return { ...none, voicedSec: r1(voicedSec) };

  const allHz = voiced.map((f) => f.f0).sort((a, b) => a - b);
  const median = percentile(allHz, 0.5);
  const hz = allHz.filter((f) => Math.abs(12 * Math.log2(f / median)) <= OCTAVE_GUARD_ST);
  const span = 12 * Math.log2(percentile(hz, 0.95) / percentile(hz, 0.05));
  const dbs = voiced.map((f) => f.db);
  const dbMean = mean(dbs);
  const loudSd = Math.sqrt(mean(dbs.map((d) => (d - dbMean) ** 2)));

  // 구절(끊김 없이 이어 말한 덩어리)마다 앞 75%와 끝 25%의 크기를 견준다
  const runs = [];
  let cur = [], gap = 0;
  for (const f of frames) {
    if (loud(f)) { cur.push(f.db); gap = 0; }
    else if (cur.length && ++gap * FRAME_SEC >= RUN_GAP_SEC) { runs.push(cur); cur = []; gap = 0; }
  }
  if (cur.length) runs.push(cur);
  const drops = runs.filter((r) => r.length * FRAME_SEC >= RUN_MIN_SEC).map((r) => {
    const cut = Math.floor(r.length * 0.75);
    return mean(r.slice(cut)) - mean(r.slice(0, cut));
  });

  return {
    available: true,
    pitchSpanSt: r1(span),
    f0Median: Math.round(median),
    loudSdDb: r1(loudSd),
    endDropDb: drops.length ? r1(mean(drops)) : 0,
    voicedSec: r1(voicedSec),
  };
}

const spanSay = (st) => (st < SPAN_FLAT ? '단조로운 편' : st > SPAN_WIDE ? '오르내림이 큰 편' : '적당');

/** 귀로 듣는 한두 문장. 못 쟀으면 빈 문장. */
export function prosodyLine(p) {
  if (!p?.available) return '';
  const end = p.endDropDb <= END_DROP_WEAK ? '문장 끝에서 소리가 작아져요' : '성량은 문장 끝까지 유지됐어요';
  return `억양 폭 ${p.pitchSpanSt}반음, ${spanSay(p.pitchSpanSt)}. ${end}.`;
}

/** 코치에게 넘기는 수치 글 */
export function prosodyNumbers(p) {
  if (!p?.available) return '성량·억양은 못 잼';
  return `억양 폭 ${p.pitchSpanSt}반음(5~95%, 자연스러운 말은 ${SPAN_FLAT}~${SPAN_WIDE}), 목소리 높이 중앙값 ${p.f0Median}Hz, 성량 변화 표준편차 ${p.loudSdDb}dB, 구절 끝 크기 변화 ${p.endDropDb}dB(${END_DROP_WEAK} 이하면 끝이 흐려짐)`;
}
