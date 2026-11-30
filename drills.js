// 세 가지 훈련의 흐름. 화면은 큰 글씨로 "지금 볼 것 하나"만 띄우고, 진행은 전부 소리로 한다.
import {
  speechMetrics, countFillers, numbersLine, shadowScore, isStopWord, isSkipWord, pickCard, nextShadow, localDate, localTimeline,
} from './core.js';
import { getAudio, mountLocalPlayer } from './local.js';
import { speak, listen, beep, wait, Aborted } from './voice.js';
import { mountPlayer } from './yt.js';
import { prosodyStats, prosodyLine } from './prosody.js';

const THINK_SEC = 20;
const TALK_SEC = 60;
const PRESSURE_SEC = 90;
const ANSWER_SEC = 40;
const TALK_TURN_SEC = 75;      // 대화에서 한 번에 말하는 최대 길이
const TALK_MAX_TURNS = 15;
const TALK_MAX_MIN = 12;
const METER_BLOCK_SEC = 3;     // 목소리는 이만큼 잡혔는데 글이 비면, 측정기가 받아쓰기를 막은 것으로 본다
const FALLBACK_QUESTIONS = ['그래서 결론이 뭡니까?', '그 계획이 지켜진다는 근거가 뭡니까?'];

/** 말하고 받아쓴다. "그만"이면 훈련을 끝낸다. */
async function take(ctx, o) {
  const { ui } = ctx;
  ui.count(null);
  await beep();
  const r = await hear(ctx, o);
  if (isStopWord(r.text)) throw new Aborted();
  if (isSkipWord(r.text)) return { ...r, text: '', metrics: speechMetrics([], r.durationMs), fillers: countFillers(''), skipped: true };
  return { ...r, metrics: speechMetrics(r.events, r.durationMs), fillers: countFillers(r.text) };
}

/** 받아쓰기 + (켜져 있으면) 성량·억양 측정. 측정기가 받아쓰기를 막는 폰이면 스스로 끈다. */
async function hear(ctx, o) {
  const { ui } = ctx;
  const meter = ctx.store.meterOn();
  const r = await listen({ ...o, meter, onText: ui.live, onTick: ui.count });
  ui.live(''); ui.count(null);
  const prosody = prosodyStats(r.frames);
  if (meter && !r.text && prosody.voicedSec >= METER_BLOCK_SEC) {
    ctx.store.setMeter(false);
    ui.error('목소리는 잡혔는데 받아쓰기가 비었어요. 성량·억양 측정이 받아쓰기를 막는 것 같아 껐습니다. 설정에서 다시 켤 수 있어요.');
    await speak('받아쓰기가 막혀서 목소리 측정을 껐어요.');
  }
  return { ...r, prosody };
}

/** 수치를 귀로 듣는 문장으로: 속도·막힘·군말 + 억양·성량 */
const report = (a) => [numbersLine(a.metrics, a.fillers), prosodyLine(a.prosody)].filter(Boolean).join(' ');
const voiceFields = (p) => (p.available ? { span: p.pitchSpanSt, endDrop: p.endDropDb } : {});

/** 코치를 부른다. 키가 없거나 실패하면 null — 수치만으로 계속 간다. */
async function ask(ctx, fn) {
  if (!ctx.coach) return null;
  ctx.ui.stage({ kind: 'think', status: '코치가 듣는 중', big: '채점 중…' });
  try {
    return await fn(ctx.coach);
  } catch (err) {
    ctx.ui.error(err instanceof Error ? err.message : String(err));
    await speak('코치 연결이 안 돼서 수치만 알려 드릴게요.');
    return null;
  }
}

/** 코치 문장 끝의 마침표를 떼어 "…보세요.."처럼 겹치지 않게 */
const tidy = (s) => String(s ?? '').trim().replace(/[.。]+$/u, '');

const record = (ctx, entry) => ctx.store.add({ d: localDate(), at: Date.now(), ...entry });

/** ① 섀도잉 — 앵커의 한 구절을 듣고 똑같이 따라 말한다 */
export async function runShadow(ctx) {
  const { ui } = ctx;
  const who = ctx.store.speaker(ctx.data.shadow.speakers);
  const { videos, name: speaker } = who;
  const pos = ctx.store.shadowPos(speaker);
  const video = videos[pos.video] ?? videos[0];
  const partIdx = video.parts[pos.part] ? pos.part : 0;
  const phrases = video.parts[partIdx];
  const label = `${video.title} ${partIdx + 1}/${video.parts.length}`;
  // 폰에 소리 묶음이 있으면 그걸로(광고 없음), 없으면 유튜브 영상으로
  const blob = await getAudio(video.id);
  const at = blob ? localTimeline(video.parts)[partIdx] : phrases.map((p) => ({ s: p.s, e: p.e }));
  const player = blob ? mountLocalPlayer(blob) : mountPlayer(ctx.playerBox, video.id, phrases[0].s);
  try {
    if (blob) {
      ui.stage({ kind: 'think', status: '섀도잉 준비', big: speaker, sub: label });
      await speak(`섀도잉. ${speaker}.`);
      if (!(await player.started())) throw new Error('폰에 넣어 둔 소리 파일을 못 열었어요. 설정에서 소리 묶음을 다시 불러와 주세요.');
    } else {
      ui.stage({ kind: 'think', status: '섀도잉 준비', big: '영상의 ▶ 를 한 번 눌러 주세요', sub: `${speaker} · ${label}` });
      await speak('섀도잉. 영상의 재생 단추를 한 번 눌러 주세요.');
      if (!(await player.started(120000))) throw new Error('영상이 재생되지 않았어요. 영상의 ▶ 를 직접 눌러야 시작됩니다.');
      player.pause();
    }
    await speak('한 구절을 듣고, 삑 소리 뒤에 속도와 끊는 곳까지 똑같이 따라 말하세요.');
    const takes = [];
    const frames = [];
    for (const [i, p] of phrases.entries()) {
      const n = `${i + 1}/${phrases.length}`;
      ui.stage({ kind: 'hear', status: `듣기 ${n}`, big: p.t });
      if (!(await player.playSegment(at[i].s, at[i].e))) throw new Error(blob ? '폰에 저장한 소리를 틀지 못했어요(재생이 멈춰 있음). 무음 모드를 끄고 화면을 켠 채로 다시 시작해 주세요.' : '영상 재생 위치를 못 받았어요. 화면을 켠 채로 다시 시작해 주세요.');
      ui.stage({ kind: 'say', status: `따라 말하기 ${n}`, big: p.t });
      const refSec = p.e - p.s;
      const r = await take(ctx, { maxSec: refSec * 1.5 + 2.5, silenceEndSec: 1.3 });
      takes.push({ ref: p.t, said: r.text, refSec, saidSec: r.metrics.talkSec });
      frames.push(...r.frames);
    }
    const s = shadowScore(takes);
    const speed = !s.hit ? '' : s.speedRatio > 1.25 ? ' 원본보다 느리게 말했어요.' : s.speedRatio < 0.8 ? ' 원본보다 빠르게 말했어요.' : ' 속도는 원본과 비슷했어요.';
    // 억양은 원본(맥에서 미리 잰 값)과 견준다
    const mine = prosodyStats(frames);
    const origSpan = video.spans?.[pos.part] ?? 0;
    const pitch = !mine.available ? '' : origSpan
      ? ` 억양 폭은 원본 ${origSpan}반음, 나는 ${mine.pitchSpanSt}반음.${mine.pitchSpanSt < origSpan * 0.7 ? ' 더 크게 오르내려 보세요.' : ''}`
      : ` 억양 폭 ${mine.pitchSpanSt}반음.`;
    const verdict = `${s.total}구절 중 ${s.hit}구절을 그대로 따라 말했어요.${speed}${pitch}`;
    if (s.done) ctx.store.setShadowPos(speaker, nextShadow(pos, videos));
    record(ctx, { mode: 'shadow', topic: `${speaker} — ${label}`, hit: s.hit, total: s.total, speedRatio: s.speedRatio, done: s.done, origSpan, ...voiceFields(mine),
      lines: s.rows.map((t) => ({ ref: t.ref, said: t.said, sim: t.sim })) });
    ui.stage({ kind: 'coach', status: '섀도잉 결과', big: `${s.hit} / ${s.total} 구절`,
      sub: `${mine.available && origSpan ? `억양 폭 원본 ${origSpan} · 나 ${mine.pitchSpanSt}반음 · ` : ''}${s.done ? '다음 분량으로 넘어갑니다' : '60%가 안 돼서 같은 분량을 다시 합니다'}` });
    await speak(`${verdict} ${s.done ? '다음에는 다음 분량입니다.' : '다음에 같은 분량을 한 번 더 합니다.'}`);
  } finally {
    player.destroy();
  }
}

/** ② 한마디 — 주제를 듣고 60초, 고칠 점 하나를 받고 같은 주제로 한 번 더 */
export async function runImpromptu(ctx) {
  const { ui } = ctx;
  const history = ctx.store.history();
  const card = pickCard(ctx.data.impromptu, history, 'impromptu');
  const lastFix = history.filter((h) => h.mode === 'impromptu' && h.fix).at(-1)?.fix ?? '';
  ui.stage({ kind: 'hear', status: '한마디 · 주제', big: card.t, sub: `포인트: ${card.f}` });
  await speak(`한마디. 주제. ${card.t} 오늘 포인트. ${card.f}. 결론, 이유, 사례, 다시 결론 순서로 말합니다. ${THINK_SEC}초 생각하세요.`);
  ui.stage({ kind: 'think', status: '생각하기', big: card.t, sub: '결론 → 이유 → 사례 → 다시 결론' });
  await wait(THINK_SEC, ui.count);

  const talk = { maxSec: TALK_SEC, silenceEndSec: 7, minSec: 15, warnAtSec: TALK_SEC - 10 };
  ui.stage({ kind: 'say', status: '말하기 1차 · 60초', big: card.t, sub: '결론 → 이유 → 사례 → 다시 결론' });
  await speak('시작.');
  const a = await take(ctx, talk);
  const c1 = await ask(ctx, (coach) => coach.first({ topic: card.t, focus: card.f, transcript: a.text, metrics: a.metrics, fillers: a.fillers, prosody: a.prosody, lastFix }));
  const fix = tidy(c1?.fix) || card.f;
  ui.stage({ kind: 'coach', status: '이번에 고칠 것 하나', big: fix, sub: report(a) });
  await speak(`${report(a)} ${c1?.good ?? ''} 고칠 것 하나. ${fix}. 같은 주제로 한 번 더 합니다.`);
  await wait(8, ui.count);

  ui.stage({ kind: 'say', status: '말하기 2차 · 60초', big: fix, sub: card.t });
  await speak('시작.');
  const b = await take(ctx, talk);
  const c2 = await ask(ctx, (coach) => coach.retry({ topic: card.t, fix, first: a.text, second: b.text, metrics: b.metrics, fillers: b.fillers, prosody: b.prosody }));
  const next = tidy(c2?.next) || fix;
  record(ctx, { mode: 'impromptu', topic: card.t, pace: b.metrics.pace, blocks: b.metrics.blocks, fillers: b.fillers.total,
    fix: next, good: c1?.good ?? '', improved: c2?.improved ?? '', transcripts: [a.text, b.text], ...voiceFields(b.prosody) });
  ui.stage({ kind: 'coach', status: '다음에 기억할 것', big: next, sub: report(b) });
  await speak(`${report(b)} ${c2?.improved ?? ''} 다음에 기억할 것. ${next}.`);
}

/** ③ 압박 리허설 — 90초 보고 뒤에 임원 역할의 코치가 꼬리 질문 두 번 */
export async function runPressure(ctx) {
  const { ui } = ctx;
  const agenda = ctx.store.agenda().trim();
  const card = agenda
    ? { t: agenda, f: '현황, 원인, 대책, 기한 순서로', own: true }
    : pickCard(ctx.data.pressure, ctx.store.history(), 'pressure');
  const scenario = card.own ? `실전 안건: ${card.t}. 임원 앞에서 ${PRESSURE_SEC}초 보고.` : card.t;
  ui.stage({ kind: 'hear', status: card.own ? '압박 리허설 · 내 안건' : '압박 리허설 · 상황', big: card.t, sub: `포인트: ${card.f}` });
  await speak(`압박 리허설. ${card.own ? `내 안건. ${card.t}. 임원 앞이라고 생각하고 구십 초 안에 보고합니다.` : card.t} 포인트. ${card.f}. ${THINK_SEC}초 준비하세요.`);
  ui.stage({ kind: 'think', status: '준비', big: card.t, sub: `포인트: ${card.f}` });
  await wait(THINK_SEC, ui.count);

  ui.stage({ kind: 'say', status: '보고 · 90초', big: card.t, sub: '결론부터. 막혀도 다음 문장으로.' });
  await speak('시작.');
  const main = await take(ctx, { maxSec: PRESSURE_SEC, silenceEndSec: 7, minSec: 20, warnAtSec: PRESSURE_SEC - 15 });
  const turns = [{ who: '보고', text: main.text }];
  for (const [i, fallback] of FALLBACK_QUESTIONS.entries()) {
    const q = (await ask(ctx, (coach) => coach.ask(scenario, turns)))?.question ?? fallback;
    ui.stage({ kind: 'hear', status: `질문 ${i + 1}/${FALLBACK_QUESTIONS.length}`, big: q });
    await speak(q);
    ui.stage({ kind: 'say', status: `답변 ${i + 1} · 40초`, big: q, sub: '첫 문장에 답부터' });
    const ans = await take(ctx, { maxSec: ANSWER_SEC, silenceEndSec: 5, minSec: 4 });
    turns.push({ who: '질문', text: q }, { who: '답변', text: ans.text });
  }
  const d = await ask(ctx, (coach) => coach.debrief(scenario, turns, main.metrics, main.fillers, main.prosody));
  const fix = tidy(d?.fix);
  record(ctx, { mode: 'pressure', topic: card.t, pace: main.metrics.pace, blocks: main.metrics.blocks, fillers: main.fillers.total,
    fix, good: d?.good ?? '', turns, ...voiceFields(main.prosody) });
  ui.stage({ kind: 'coach', status: '실전에서 고칠 것', big: fix || '수치만 기록했어요', sub: report(main) });
  await speak(`${report(main)} ${d?.good ?? ''} ${fix ? `실전에서 고칠 것. ${fix}.` : ''}`);
}

/** ④ 대화 — Claude와 말을 주고받는다. "그만"이라고 하면 마무리 평을 듣고 끝난다 */
export async function runTalk(ctx) {
  const { ui } = ctx;
  if (!ctx.coach) throw new Error('대화는 코치 키가 있어야 해요. 설정에서 Claude API 키를 넣어 주세요.');
  const t0 = Date.now();
  const turns = [];
  let quiet = 0;
  ui.stage({ kind: 'think', status: '대화', big: '편하게 말하세요', sub: '끝내려면 “그만”' });
  await speak('대화. 삑 소리가 나면 말하고, 다 말했으면 잠깐 멈추세요. 끝내려면 그만이라고 하세요.');
  while (turns.length < TALK_MAX_TURNS * 2 && Date.now() - t0 < TALK_MAX_MIN * 60000) {
    ui.stage({ kind: 'think', status: '상대가 생각 중', big: turns.at(-1)?.text ?? '…' });
    const say = (await ctx.coach.chat(turns)).say;
    turns.push({ who: 'coach', text: say });
    ui.stage({ kind: 'hear', status: '듣기', big: say });
    await speak(say);
    ui.stage({ kind: 'say', status: '내 차례', big: say });
    await beep(880, 90);
    const r = await hear(ctx, { maxSec: TALK_TURN_SEC, silenceEndSec: 3, minSec: 2 });
    if (isStopWord(r.text)) break;
    if (isSkipWord(r.text)) { turns.pop(); continue; }   // "다음" = 다른 질문으로
    if (!r.text) {
      if (++quiet >= 2) break;               // 두 번 연속 안 들리면 끝낸다
      turns.pop();
      await speak('안 들렸어요. 다시 물을게요.');
      continue;
    }
    quiet = 0;
    turns.push({ who: 'me', text: r.text, frames: r.frames, metrics: speechMetrics(r.events, r.durationMs), fillers: countFillers(r.text) });
  }
  const mine = turns.filter((t) => t.who === 'me');
  if (!mine.length) return;
  const sum = (f) => mine.reduce((a, t) => a + f(t), 0);
  const talkSec = sum((t) => t.metrics.talkSec);
  const m = { pace: talkSec ? Math.round((sum((t) => t.metrics.syllables) / talkSec) * 10) / 10 : 0, blocks: sum((t) => t.metrics.blocks), silent: false };
  const fillers = { total: sum((t) => t.fillers.total) };
  const all = { metrics: m, fillers, prosody: prosodyStats(mine.flatMap((t) => t.frames)) };
  const d = await ask(ctx, (coach) => coach.chatDebrief(turns, report(all)));
  record(ctx, { mode: 'talk', topic: `${mine.length}번 주고받음`, pace: m.pace, blocks: m.blocks, fillers: fillers.total,
    fix: d?.fix ?? '', good: d?.good ?? '', turns: turns.map((t) => ({ who: t.who === 'me' ? '나' : '상대', text: t.text })), ...voiceFields(all.prosody) });
  ui.stage({ kind: 'coach', status: '다음 대화에서 고칠 것', big: d?.fix || '수치만 기록했어요', sub: report(all) });
  await speak(`${report(all)} ${d?.good ?? ''} ${d?.fix ? `고칠 것 하나. ${tidy(d.fix)}.` : ''}`);
}

/** 출퇴근 코스 — 셋을 이어서 */
export async function runCourse(ctx) {
  try {
    await runShadow(ctx);
  } catch (err) {
    if (err instanceof Aborted) throw err;
    // 영상이 안 뜨는 날에도 나머지 둘은 한다
    ctx.ui.error(err instanceof Error ? err.message : String(err));
    await speak('섀도잉은 건너뜁니다.');
  }
  await speak('다음은 한마디입니다.');
  await runImpromptu(ctx);
  await speak('마지막은 압박 리허설입니다.');
  await runPressure(ctx);
}
