// 스피치 도장 순수 함수 — 채점·문안·진도. 부수효과 없음(테스트 대상).
// 수치는 전부 폰 받아쓰기(글자와 그 글자가 뜬 시각)에서 나온다 → 파형을 직접 재는 게 아니라 추정치다.
import { SPAN_FLAT, SPAN_WIDE, END_DROP_WEAK } from './prosody.js';

export const PACE_SLOW = 4;          // 음절/초. 이보다 느리면 "느림" (추정 기준 — 실제 녹음으로 조정)
export const PACE_FAST = 6.5;        // 이보다 빠르면 "빠름"
const PAUSE_SEC = 1;                 // 글자가 이만큼 안 늘면 쉰 것으로 보고 말한 시간에서 뺀다
const BLOCK_SEC = 2;                 // 이 이상 멈추면 "막힘"
const SHADOW_HIT = 0.7;              // 원문과 이만큼 같으면 "따라 말함"
const SHADOW_DONE = 0.6;             // 구절의 60% 이상 따라 말하면 수행(허브 섀도잉과 같은 기준)
const RECENT_SKIP = 1000;            // pickCard가 훑는 기록 수

// 받아쓰기에 남는 군말만. '그'·'저'는 멀쩡한 낱말로도 쓰여 뺐다. '음·어'는 받아쓰기가 지우는 경우가 많다.
export const FILLERS = ['음', '어', '아', '뭐', '약간', '이제', '막', '좀', '뭔가', '그니까', '그러니까', '뭐랄까', '사실', '일단', '진짜', '되게'];

const r1 = (x) => Math.round(x * 10) / 10;

/** @param {string} text @returns {number} 한글 음절 수 */
export const syllables = (text) => (String(text ?? '').match(/[가-힣]/g) ?? []).length;

/** @param {string} text @returns {{total: number, byWord: Record<string, number>}} */
export function countFillers(text) {
  const byWord = {};
  for (const raw of String(text ?? '').split(/\s+/)) {
    const w = raw.replace(/[^가-힣]/g, '');
    if (FILLERS.includes(w)) byWord[w] = (byWord[w] ?? 0) + 1;
  }
  return { total: Object.values(byWord).reduce((a, b) => a + b, 0), byWord };
}

/**
 * 받아쓰기 글자가 늘어난 시각들 → 속도·막힘.
 * @param {{t: number, len: number}[]} events t = 듣기 시작 후 ms, len = 그때까지의 음절 수
 * @param {number} durationMs 듣기 전체 길이
 */
export function speechMetrics(events, durationMs) {
  const ev = events.filter((e, i) => i === 0 || e.len > events[i - 1].len);
  const total = ev.length ? ev.at(-1).len : 0;
  if (!total) return { syllables: 0, durationSec: r1(durationMs / 1000), talkSec: 0, pace: 0, startDelaySec: 0, blocks: 0, longestPauseSec: 0, silent: true };
  let talkMs = 0, blocks = 0, longest = 0;
  for (let i = 1; i < ev.length; i++) {
    const gap = ev[i].t - ev[i - 1].t;
    if (gap >= PAUSE_SEC * 1000) {
      if (gap >= BLOCK_SEC * 1000) blocks++;
      longest = Math.max(longest, gap);
    } else talkMs += gap;
  }
  // 첫 글자가 뜨기 전에도 말하고 있었다 → 평균 글자 간격만큼 더한다
  talkMs += ev.length > 1 ? talkMs / (ev.length - 1) : 1000;
  const talkSec = talkMs / 1000;
  return {
    syllables: total,
    durationSec: r1(durationMs / 1000),
    talkSec: r1(talkSec),
    pace: talkSec > 0 ? r1(total / talkSec) : 0,
    startDelaySec: r1(ev[0].t / 1000),
    blocks,
    longestPauseSec: r1(longest / 1000),
    silent: false,
  };
}

/** @param {number} pace @returns {{key: 'slow'|'ok'|'fast', say: string}} */
export function paceVerdict(pace) {
  if (pace < PACE_SLOW) return { key: 'slow', say: '느린 편' };
  if (pace > PACE_FAST) return { key: 'fast', say: '빠른 편' };
  return { key: 'ok', say: '듣기 편한 속도' };
}

const norm = (s) => String(s ?? '').replace(/[^가-힣a-zA-Z0-9]/g, '');

/** 두 문장이 얼마나 같은가 0~1 (띄어쓰기·문장부호 무시, 편집 거리 기준) */
export function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (!x.length || !y.length) return x.length === y.length ? 1 : 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.max(0, 1 - prev[y.length] / Math.max(x.length, y.length));
}

/**
 * 섀도잉 한 분량 채점.
 * @param {{ref: string, said: string, refSec: number, saidSec: number}[]} takes
 */
export function shadowScore(takes) {
  const rows = takes.map((t) => ({ ...t, sim: r1(similarity(t.ref, t.said)) }));
  const hits = rows.filter((t) => t.sim >= SHADOW_HIT);
  const refSec = hits.reduce((a, t) => a + t.refSec, 0);
  const saidSec = hits.reduce((a, t) => a + t.saidSec, 0);
  return {
    total: rows.length,
    hit: hits.length,
    speedRatio: refSec > 0 ? r1(saidSec / refSec) : 0,   // 1보다 크면 원본보다 느리게 말함
    done: rows.length > 0 && hits.length / rows.length >= SHADOW_DONE,
    rows,
  };
}

/** 운전 중 말로 훈련을 끝내는 낱말인가 */
export const isStopWord = (text) => /^(그만|종료|훈련종료|스톱|끝내자)$/.test(norm(text));

/** 운전 중 말로 방금 차례를 다시 하는 낱말인가 */
export const isRepeatWord = (text) => /^(다시|다시한번|한번더|다시해|다시할게)$/.test(norm(text));

/**
 * 운전 중 귀로 들을 한 문장 — 가장 고칠 만한 것 하나만. 나머지 수치는 화면·기록에.
 * 우선순위: 안 들림 → 막힘 → 속도 → 군말 → 단조로운 억양 → 흐려지는 끝 → 과한 억양
 */
export function briefLine(m, fillers, p) {
  if (m.silent) return '말소리가 안 들렸어요.';
  if (m.blocks >= 2) return `2초 넘게 멈춘 게 ${m.blocks}번이에요.`;
  if (m.pace > PACE_FAST) return `속도가 빨라요. 초당 ${m.pace}음절.`;
  if (m.pace > 0 && m.pace < PACE_SLOW) return `속도가 느려요. 초당 ${m.pace}음절.`;
  if (fillers.total >= 3) return `군말이 ${fillers.total}개 나왔어요.`;
  if (p?.available && p.pitchSpanSt < SPAN_FLAT) return `억양이 단조로워요. ${p.pitchSpanSt}반음.`;
  if (p?.available && p.endDropDb <= END_DROP_WEAK) return '문장 끝에서 소리가 작아져요.';
  if (p?.available && p.pitchSpanSt > SPAN_WIDE) return '억양 오르내림이 큰 편이에요.';
  return '수치는 모두 괜찮았어요.';
}

/** 최근 days일의 하루 평균. 값이 없는 날은 null. */
export function dailySeries(history, key, days, today) {
  const out = [];
  let d = today;
  for (let i = 0; i < days; i++) {
    const vals = history.filter((h) => h.d === d && typeof h[key] === 'number' && (key !== 'pace' || h[key] > 0)).map((h) => h[key]);
    out.unshift({ d, v: vals.length ? r1(vals.reduce((a, b) => a + b, 0) / vals.length) : null });
    d = dayBefore(d);
  }
  return out;
}

export const COURSE_ORDER = ['shadow', 'impromptu', 'pressure'];
export const STAGE_MIN = { shadow: 3, impromptu: 5, pressure: 5 };

/** 정한 시간 안에 들어가는 단계 순서. 섀도잉→한마디→압박을 돌며 남은 시간에 맞는 것만 넣는다. 최소 하나. */
export function planCourse(minutes) {
  const plan = [];
  let used = 0;
  for (let i = 0; i < 40; i++) {
    const stage = COURSE_ORDER[i % COURSE_ORDER.length];
    if (used + STAGE_MIN[stage] <= minutes && stage !== plan.at(-1)) { plan.push(stage); used += STAGE_MIN[stage]; }
    else if (COURSE_ORDER.every((s) => used + STAGE_MIN[s] > minutes)) break;
  }
  return plan.length ? plan : ['shadow'];
}

/** 억양 폭 → 말투 한 마디 */
export const spanTag = (st) => (!st ? '' : st < 10 ? '차분' : st <= 13 ? '보통' : '억양 큼');

/** 운전 중 말로 지금 차례를 건너뛰는 낱말인가 */
export const isSkipWord = (text) => /^(다음|건너뛰기|건너뛰어|넘어가|넘어가자|패스|스킵)$/.test(norm(text));

/** 최근에 안 한 카드. 다 했으면 가장 오래전에 한 것. */
export function pickCard(cards, history, mode) {
  const done = history.filter((h) => h.mode === mode).slice(-RECENT_SKIP).map((h) => h.topic);
  const fresh = cards.find((c) => !done.includes(c.t));
  if (fresh) return fresh;
  return [...cards].sort((a, b) => done.lastIndexOf(a.t) - done.lastIndexOf(b.t))[0];
}

const dayBefore = (d) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
};

/** 오늘(또는 어제)까지 끊기지 않고 이어진 날 수 */
export function streakDays(history, today) {
  const days = new Set(history.map((h) => h.d));
  let d = days.has(today) ? today : dayBefore(today);
  let n = 0;
  while (days.has(d)) { n++; d = dayBefore(d); }
  return n;
}

/** 귀로 듣는 수치 한 문장 */
export function numbersLine(m, fillers) {
  if (m.silent) return '말소리가 안 들렸어요.';
  const parts = [`속도 초당 ${m.pace}음절, ${paceVerdict(m.pace).say}`];
  parts.push(m.blocks ? `막힘 ${m.blocks}번` : '막힘 없음');
  parts.push(fillers.total ? `군말 ${fillers.total}개` : '군말 없음');
  return `${parts.join(', ')}.`;
}

/** Messages API 응답 → 코치 JSON. 거절·잘림은 예외로. */
export function parseCoach(res) {
  if (res?.stop_reason === 'refusal') throw new Error('코치가 답을 거절함');
  const text = (res?.content ?? []).find((b) => b.type === 'text')?.text;
  if (res?.stop_reason === 'max_tokens') throw new Error('코치 답이 중간에 잘림');
  if (!text) throw new Error('코치 답이 비어 있음');
  return JSON.parse(text);
}

/** 섀도잉 진도: 다음 분량, 영상이 끝나면 다음 영상, 전부 끝나면 처음으로 */
export function nextShadow(pos, videos) {
  if (pos.part + 1 < videos[pos.video].parts.length) return { video: pos.video, part: pos.part + 1 };
  return { video: (pos.video + 1) % videos.length, part: 0 };
}

export const LOCAL_GAP_SEC = 0.25;   // 폰용 소리 묶음에서 구절 사이에 넣는 무음

/**
 * 폰용 소리 묶음(영상 하나 = 파일 하나) 안에서 각 구절의 위치.
 * 구절을 분량 순서대로 이어 붙이고 사이에 무음을 넣은 파일이라, 길이만으로 위치가 정해진다.
 * build.mjs가 같은 함수로 파일을 만든다 — 둘이 어긋나면 엉뚱한 곳이 재생된다.
 */
export function localTimeline(parts, gap = LOCAL_GAP_SEC) {
  let t = 0;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return parts.map((part) => part.map((p) => {
    const len = p.e - p.s;
    const seg = { s: r3(t), e: r3(t + len) };
    t += len + gap;
    return seg;
  }));
}

/** 로컬 날짜 YYYY-MM-DD */
export function localDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
