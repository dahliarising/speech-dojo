// Claude 코치 — 폰 브라우저에서 Messages API를 직접 부른다(키는 이 폰에만, 비번으로 잠가 저장).
import { parseCoach } from './core.js';
import { prosodyNumbers } from './prosody.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-opus-5-5';
const TIMEOUT_MS = 45000;

const obj = (props) => ({
  type: 'object',
  properties: Object.fromEntries(props.map((p) => [p, { type: 'string' }])),
  required: props,
  additionalProperties: false,
});

const BASE = `당신은 한국어 스피치 코치입니다. 훈련자는 운전하면서 이 피드백을 소리로 듣습니다.
규칙:
- 각 항목은 한 문장, 40자 안팎의 구어체 존댓말. 기호·괄호·영어 약어·숫자 목록을 쓰지 않습니다.
- 원고는 폰 받아쓰기라 오탈자와 빠진 말이 있습니다. 표기는 지적하지 않습니다.
- 칭찬은 실제로 한 것만 구체적으로. 고칠 점은 구조·내용·말버릇 중 효과가 가장 큰 하나만, 다음 시도에서 바로 할 수 있는 행동으로.
- 함께 받은 수치(속도·막힘·군말·억양·성량)는 추정치입니다. 원고와 어긋나면 원고를 믿습니다.
- 억양 폭이 좁거나 구절 끝이 흐려지는 것이 가장 큰 문제라면, 고칠 점을 내용 대신 그것으로 골라도 됩니다.`;

const metricsText = (m, f, p) => (m.silent ? '말소리 없음' :
  `속도 ${m.pace}음절/초, 말 시작까지 ${m.startDelaySec}초, 2초 이상 막힘 ${m.blocks}번(최장 ${m.longestPauseSec}초), 군말 후보 ${f.total}개 ${JSON.stringify(f.byWord)}, 전체 ${m.durationSec}초, ${prosodyNumbers(p)}`);

/**
 * @param {string} apiKey
 * @param {string} system
 * @param {{role: string, content: string}[]} messages
 * @param {object} schema
 */
async function call(apiKey, system, messages, schema) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: 'low', format: { type: 'json_schema', schema } },
        fallbacks: 'default',
        system,
        messages,
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`코치 API ${res.status}: ${body?.error?.message ?? '응답을 못 읽음'}`);
    return parseCoach(body);
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error('코치 응답이 45초 안에 안 옴');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** @param {string} apiKey @param {string} goal 훈련 목표(잠긴 데이터에서) */
export function createCoach(apiKey, goal) {
  const system = `${BASE}\n훈련 목표: ${goal}`;
  return {
    /** 한마디 1차: 잘한 것 하나 + 고칠 것 하나 */
    first({ topic, focus, transcript, metrics, fillers, prosody, lastFix }) {
      return call(apiKey, system, [{
        role: 'user',
        content: `즉흥 60초 스피치입니다. 결론, 이유, 사례, 다시 결론 순서를 연습합니다.
주제: ${topic}
오늘 포인트: ${focus}
${lastFix ? `지난번에 받은 고칠 점: ${lastFix} (이번에 지켰는지도 보세요)\n` : ''}수치: ${metricsText(metrics, fillers, prosody)}
받아쓴 원고:
${transcript || '(말소리 없음)'}

good에는 잘한 것 하나, fix에는 바로 다시 할 때 고칠 것 하나를 쓰세요.`,
      }], obj(['good', 'fix']));
    },
    /** 한마디 2차: 고쳤는지 비교 */
    retry({ topic, fix, first, second, metrics, fillers, prosody }) {
      return call(apiKey, system, [{
        role: 'user',
        content: `같은 주제로 두 번 말했습니다. 두 번째는 "${fix}"를 고치려는 시도입니다.
주제: ${topic}
첫 번째 원고:
${first || '(말소리 없음)'}

두 번째 원고:
${second || '(말소리 없음)'}
두 번째 수치: ${metricsText(metrics, fillers, prosody)}

improved에는 두 번째에서 실제로 나아진 것(없으면 솔직하게 그대로라고), next에는 다음 훈련 때 기억할 것 하나를 쓰세요.`,
      }], obj(['improved', 'next']));
    },
    /** 압박 리허설: 듣는 사람이 되어 꼬리 질문 */
    ask(scenario, turns) {
      return call(apiKey, `${system}
지금은 코치가 아니라 보고를 듣는 임원 역할입니다. 방금 들은 말에서 가장 약한 고리를 짧고 날카롭게 묻습니다. 인신공격은 하지 않습니다.`, [{
        role: 'user',
        content: `상황: ${scenario}
${turns.map((t) => `${t.who}: ${t.text || '(말소리 없음)'}`).join('\n')}

question에 다음 질문 하나를 쓰세요. 이미 답한 것은 다시 묻지 않습니다.`,
      }], obj(['question']));
    },
    /** 대화: 말 상대가 되어 짧게 받고 되묻는다. turns = [{who: 'me'|'coach', text}] */
    chat(turns) {
      const messages = [{ role: 'user', content: '(대화를 시작해 주세요)' },
        ...turns.map((t) => ({ role: t.who === 'me' ? 'user' : 'assistant', content: t.who === 'me' ? (t.text || '(말소리 없음)') : JSON.stringify({ say: t.text }) }))];
      return call(apiKey, `${system}
지금은 채점하지 않고 말 상대를 합니다. 훈련자가 길고 조리 있게 말하도록 돕는 대화입니다.
- say는 두 문장 이내. 방금 들은 말에 짧게 반응하고, 열린 질문 하나로 끝냅니다.
- 첫마디는 오늘 있을 회의·보고·발표나 요즘 생각을 묻습니다. 실제로 말할 일이 나오면 그 자리의 듣는 사람처럼 이어서 묻습니다.
- 답이 두서없거나 결론이 안 들리면, 넘어가지 말고 "결론 한 문장으로 다시 말해 볼래요?"처럼 바로 다시 시킵니다.
- 운전 중이니 생각을 오래 해야 하는 계산·암기 질문은 하지 않습니다.`, messages, obj(['say']));
    },
    /** 대화 마무리 */
    chatDebrief(turns, numbers) {
      return call(apiKey, system, [{
        role: 'user',
        content: `방금 나눈 대화입니다. 훈련자의 말하기만 봅니다.
${turns.map((t) => `${t.who === 'me' ? '훈련자' : '상대'}: ${t.text || '(말소리 없음)'}`).join('\n')}
훈련자 수치(전체 평균): ${numbers}

good에 잘한 것 하나, fix에 다음 대화에서 고칠 말버릇이나 구조 하나를 쓰세요.`,
      }], obj(['good', 'fix']));
    },
    /** 압박 리허설 마무리 */
    debrief(scenario, turns, metrics, fillers, prosody) {
      return call(apiKey, system, [{
        role: 'user',
        content: `압박 리허설이 끝났습니다. 보고 한 번과 꼬리 질문 답변들입니다.
상황: ${scenario}
${turns.map((t) => `${t.who}: ${t.text || '(말소리 없음)'}`).join('\n')}
첫 보고 수치: ${metricsText(metrics, fillers, prosody)}

결론이 먼저 나왔는지, 질문에 바로 답했는지를 중심으로 good에 잘한 것 하나, fix에 실제 보고에서 고칠 것 하나를 쓰세요.`,
      }], obj(['good', 'fix']));
    },
  };
}
