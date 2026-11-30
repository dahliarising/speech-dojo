// 세 가지 훈련의 흐름. 화면은 큰 글씨로 "지금 볼 것 하나"만 띄우고, 진행은 전부 소리로 한다.
import {
  speechMetrics, countFillers, numbersLine, shadowScore, isStopWord, pickCard, nextShadow, localDate,
} from './core.js';
import { speak, listen, beep, wait, Aborted } from './voice.js';
import { mountPlayer } from './yt.js';

const THINK_SEC = 20;
const TALK_SEC = 60;
const PRESSURE_SEC = 90;
const ANSWER_SEC = 40;
const TALK_TURN_SEC = 75;      // 대화에서 한 번에 말하는 최대 길이
const TALK_MAX_TURNS = 15;
const TALK_MAX_MIN = 12;
const FALLBACK_QUESTIONS = ['그래서 결론이 뭡니까?', '그 계획이 지켜진다는 근거가 뭡니까?'];

/** 말하고 받아쓴다. "그만"이면 훈련을 끝낸다. */
async function take(ui, o) {
  ui.count(null);
  await beep();
  const r = await listen({ ...o, onText: ui.live, onTick: ui.count });
  ui.live('');
  if (isStopWord(r.text)) throw new Aborted();
  return { ...r, metrics: speechMetrics(r.events, r.durationMs), fillers: countFillers(r.text) };
}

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

const record = (ctx, entry) => ctx.store.add({ d: localDate(), at: Date.now(), ...entry });

/** ① 섀도잉 — 앵커의 한 구절을 듣고 똑같이 따라 말한다 */
export async function runShadow(ctx) {
  const { ui } = ctx;
  const { videos, speaker } = ctx.data.shadow;
  const pos = ctx.store.shadowPos();
  const video = videos[pos.video] ?? videos[0];
  const phrases = video.parts[pos.part] ?? video.parts[0];
  const label = `${video.title} ${pos.part + 1}/${video.parts.length}`;
  const player = mountPlayer(ctx.playerBox, video.id, phrases[0].s);
  try {
    ui.stage({ kind: 'think', status: '섀도잉 준비', big: '영상의 ▶ 를 한 번 눌러 주세요', sub: `${speaker} · ${label}` });
    await speak('섀도잉. 영상의 재생 단추를 한 번 눌러 주세요.');
    if (!(await player.started(120000))) throw new Error('영상이 재생되지 않았어요. 영상의 ▶ 를 직접 눌러야 시작됩니다.');
    player.pause();
    await speak('한 구절을 듣고, 삑 소리 뒤에 속도와 끊는 곳까지 똑같이 따라 말하세요.');
    const takes = [];
    for (const [i, p] of phrases.entries()) {
      const n = `${i + 1}/${phrases.length}`;
      ui.stage({ kind: 'hear', status: `듣기 ${n}`, big: p.t });
      if (!(await player.playSegment(p.s, p.e))) throw new Error('영상 재생 위치를 못 받았어요. 화면을 켠 채로 다시 시작해 주세요.');
      ui.stage({ kind: 'say', status: `따라 말하기 ${n}`, big: p.t });
      const refSec = p.e - p.s;
      const r = await take(ui, { maxSec: refSec * 1.5 + 2.5, silenceEndSec: 1.3 });
      takes.push({ ref: p.t, said: r.text, refSec, saidSec: r.metrics.talkSec });
    }
    const s = shadowScore(takes);
    const speed = !s.hit ? '' : s.speedRatio > 1.25 ? ' 원본보다 느리게 말했어요.' : s.speedRatio < 0.8 ? ' 원본보다 빠르게 말했어요.' : ' 속도는 원본과 비슷했어요.';
    const verdict = `${s.total}구절 중 ${s.hit}구절을 그대로 따라 말했어요.${speed}`;
    if (s.done) ctx.store.setShadowPos(nextShadow(pos, videos));
    record(ctx, { mode: 'shadow', topic: label, hit: s.hit, total: s.total, speedRatio: s.speedRatio, done: s.done,
      lines: s.rows.map((t) => ({ ref: t.ref, said: t.said, sim: t.sim })) });
    ui.stage({ kind: 'coach', status: '섀도잉 결과', big: `${s.hit} / ${s.total} 구절`, sub: s.done ? '다음 분량으로 넘어갑니다' : '60%가 안 돼서 다음에 같은 분량을 다시 합니다' });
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
  const a = await take(ui, talk);
  const c1 = await ask(ctx, (coach) => coach.first({ topic: card.t, focus: card.f, transcript: a.text, metrics: a.metrics, fillers: a.fillers, lastFix }));
  const fix = c1?.fix ?? card.f;
  ui.stage({ kind: 'coach', status: '이번에 고칠 것 하나', big: fix, sub: numbersLine(a.metrics, a.fillers) });
  await speak(`${numbersLine(a.metrics, a.fillers)} ${c1?.good ?? ''} 고칠 것 하나. ${fix}. 같은 주제로 한 번 더 합니다.`);
  await wait(8, ui.count);

  ui.stage({ kind: 'say', status: '말하기 2차 · 60초', big: fix, sub: card.t });
  await speak('시작.');
  const b = await take(ui, talk);
  const c2 = await ask(ctx, (coach) => coach.retry({ topic: card.t, fix, first: a.text, second: b.text, metrics: b.metrics, fillers: b.fillers }));
  const next = c2?.next ?? fix;
  record(ctx, { mode: 'impromptu', topic: card.t, pace: b.metrics.pace, blocks: b.metrics.blocks, fillers: b.fillers.total,
    fix: next, good: c1?.good ?? '', improved: c2?.improved ?? '', transcripts: [a.text, b.text] });
  ui.stage({ kind: 'coach', status: '다음에 기억할 것', big: next, sub: numbersLine(b.metrics, b.fillers) });
  await speak(`${numbersLine(b.metrics, b.fillers)} ${c2?.improved ?? ''} 다음에 기억할 것. ${next}.`);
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
  const main = await take(ui, { maxSec: PRESSURE_SEC, silenceEndSec: 7, minSec: 20, warnAtSec: PRESSURE_SEC - 15 });
  const turns = [{ who: '보고', text: main.text }];
  for (const [i, fallback] of FALLBACK_QUESTIONS.entries()) {
    const q = (await ask(ctx, (coach) => coach.ask(scenario, turns)))?.question ?? fallback;
    ui.stage({ kind: 'hear', status: `질문 ${i + 1}/${FALLBACK_QUESTIONS.length}`, big: q });
    await speak(q);
    ui.stage({ kind: 'say', status: `답변 ${i + 1} · 40초`, big: q, sub: '첫 문장에 답부터' });
    const ans = await take(ui, { maxSec: ANSWER_SEC, silenceEndSec: 5, minSec: 4 });
    turns.push({ who: '질문', text: q }, { who: '답변', text: ans.text });
  }
  const d = await ask(ctx, (coach) => coach.debrief(scenario, turns, main.metrics, main.fillers));
  const fix = d?.fix ?? '';
  record(ctx, { mode: 'pressure', topic: card.t, pace: main.metrics.pace, blocks: main.metrics.blocks, fillers: main.fillers.total,
    fix, good: d?.good ?? '', turns });
  ui.stage({ kind: 'coach', status: '실전에서 고칠 것', big: fix || '수치만 기록했어요', sub: numbersLine(main.metrics, main.fillers) });
  await speak(`${numbersLine(main.metrics, main.fillers)} ${d?.good ?? ''} ${fix ? `실전에서 고칠 것. ${fix}.` : ''}`);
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
    const r = await listen({ maxSec: TALK_TURN_SEC, silenceEndSec: 3, minSec: 2, onText: ui.live, onTick: ui.count });
    ui.live(''); ui.count(null);
    if (isStopWord(r.text)) break;
    if (!r.text) {
      if (++quiet >= 2) break;               // 두 번 연속 안 들리면 끝낸다
      turns.pop();
      await speak('안 들렸어요. 다시 물을게요.');
      continue;
    }
    quiet = 0;
    turns.push({ who: 'me', text: r.text, metrics: speechMetrics(r.events, r.durationMs), fillers: countFillers(r.text) });
  }
  const mine = turns.filter((t) => t.who === 'me');
  if (!mine.length) return;
  const sum = (f) => mine.reduce((a, t) => a + f(t), 0);
  const talkSec = sum((t) => t.metrics.talkSec);
  const m = { pace: talkSec ? Math.round((sum((t) => t.metrics.syllables) / talkSec) * 10) / 10 : 0, blocks: sum((t) => t.metrics.blocks), silent: false };
  const fillers = { total: sum((t) => t.fillers.total) };
  const d = await ask(ctx, (coach) => coach.chatDebrief(turns, numbersLine(m, fillers)));
  record(ctx, { mode: 'talk', topic: `${mine.length}번 주고받음`, pace: m.pace, blocks: m.blocks, fillers: fillers.total,
    fix: d?.fix ?? '', good: d?.good ?? '', turns: turns.map((t) => ({ who: t.who === 'me' ? '나' : '상대', text: t.text })) });
  ui.stage({ kind: 'coach', status: '다음 대화에서 고칠 것', big: d?.fix || '수치만 기록했어요', sub: numbersLine(m, fillers) });
  await speak(`${numbersLine(m, fillers)} ${d?.good ?? ''} ${d?.fix ? `고칠 것 하나. ${d.fix}.` : ''}`);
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
