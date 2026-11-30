// 섀도잉 원본 영상 — 유튜브 임베드를 postMessage로만 조종한다.
// 유튜브 스크립트를 이 페이지에 싣지 않으려고(이 페이지 저장소에 API 키가 있다) 공식 iframe API 스크립트는 쓰지 않는다.
import { until } from './voice.js';

const ORIGIN = 'https://www.youtube.com';
const PLAYING = 1;
const END_PAD_SEC = 0.15;      // 구절 끝이 잘리지 않게 조금 더 듣는다

/**
 * @param {HTMLElement} box 영상을 넣을 자리
 * @param {string} videoId
 * @param {number} startSec
 */
export function mountPlayer(box, videoId, startSec) {
  const frame = document.createElement('iframe');
  const q = new URLSearchParams({ enablejsapi: '1', playsinline: '1', rel: '0', start: String(Math.floor(startSec)), origin: location.origin });
  frame.src = `${ORIGIN}/embed/${encodeURIComponent(videoId)}?${q}`;
  frame.allow = 'autoplay; encrypted-media';
  frame.title = '섀도잉 원본 영상';
  box.replaceChildren(frame);

  const now = { time: 0, state: -1, heard: false };
  const post = (msg) => frame.contentWindow?.postMessage(JSON.stringify(msg), ORIGIN);
  const command = (func, args = []) => post({ event: 'command', func, args });

  const onMessage = (e) => {
    if (e.origin !== ORIGIN || e.source !== frame.contentWindow) return;
    let d;
    try { d = JSON.parse(e.data); } catch { return; }
    now.heard = true;
    if (typeof d?.info?.currentTime === 'number') now.time = d.info.currentTime;
    if (typeof d?.info?.playerState === 'number') now.state = d.info.playerState;
  };
  window.addEventListener('message', onMessage);
  // 임베드가 뜬 뒤 "듣고 있다"고 알려야 재생 위치를 보내 준다 — 첫 답이 올 때까지 반복
  const hello = setInterval(() => (now.heard ? clearInterval(hello) : post({ event: 'listening', id: 'sd', channel: 'widget' })), 400);

  return {
    /** 사용자가 영상의 ▶를 한 번 눌러 재생이 시작될 때까지(폰은 첫 재생을 직접 눌러야 한다) */
    async started(timeoutMs) {
      return until(() => now.state === PLAYING, timeoutMs);
    },
    pause: () => command('pauseVideo'),
    /** s~e 구간만 들려준다. 재생 위치를 못 받으면 false. */
    async playSegment(s, e) {
      command('seekTo', [s, true]);
      command('playVideo');
      const arrived = await until(() => now.state === PLAYING && now.time >= s - 0.5 && now.time < e, 6000);
      if (!arrived) { command('pauseVideo'); return false; }
      await until(() => now.time >= e + END_PAD_SEC || now.state !== PLAYING, (e - s + 4) * 1000);
      command('pauseVideo');
      return true;
    },
    destroy() {
      clearInterval(hello);
      window.removeEventListener('message', onMessage);
      box.replaceChildren();
    },
  };
}
