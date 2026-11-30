// 화면 조각 — 기록 화면의 추이 그래프. 인라인 style을 쓰지 않는다(CSP style-src 'self').
const SVG = 'http://www.w3.org/2000/svg';
const W = 300, H = 70, PAD = 6;

const node = (tag, attrs = {}, ns = SVG) => {
  const n = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/**
 * 하루 평균 꺾은선 + 좋은 범위 띠.
 * @param {{d: string, v: number|null}[]} series
 * @param {{lo: number, hi: number}|null} band 좋은 범위(없으면 띠 없음)
 * @param {string} cls 선 색 클래스(spark-a|spark-b|spark-c)
 */
export function sparkline(series, band, cls) {
  const vals = series.map((p) => p.v).filter((v) => v !== null);
  const svg = node('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', role: 'img' });
  if (!vals.length) return svg;
  const lo = Math.min(...vals, band?.lo ?? Infinity), hi = Math.max(...vals, band?.hi ?? -Infinity);
  const span = hi - lo || 1;
  const x = (i) => PAD + (i * (W - PAD * 2)) / Math.max(1, series.length - 1);
  const y = (v) => H - PAD - ((v - lo) * (H - PAD * 2)) / span;
  if (band) svg.append(node('rect', { x: 0, y: y(band.hi), width: W, height: Math.max(1, y(band.lo) - y(band.hi)), class: 'spark-band' }));
  const pts = series.map((p, i) => (p.v === null ? null : [x(i), y(p.v)])).filter(Boolean);
  if (pts.length > 1) svg.append(node('polyline', { points: pts.map((p) => p.join(',')).join(' '), class: `spark-line ${cls}` }));
  for (const [px, py] of pts) svg.append(node('rect', { x: px - 3, y: py - 3, width: 6, height: 6, class: `spark-dot ${cls}` }));
  return svg;
}

/** 한 지표 카드: 이름 · 최근 값 · 처음 대비 변화 · 그래프 */
export function trendCard(title, unit, series, band, cls, betterLow = false) {
  const box = document.createElement('section');
  box.className = 'trend card';
  const vals = series.filter((p) => p.v !== null);
  const head = document.createElement('p');
  head.className = 'trend-head';
  if (!vals.length) {
    head.textContent = `${title} — 아직 기록 없음`;
    box.append(head);
    return box;
  }
  const last = vals.at(-1).v, first = vals[0].v;
  const diff = Math.round((last - first) * 10) / 10;
  const arrow = vals.length < 2 || diff === 0 ? '' : diff > 0 ? ` ▲${diff}` : ` ▼${-diff}`;
  const good = band ? (last >= band.lo && last <= band.hi ? ' · 좋은 범위' : ' · 범위 밖') : '';
  head.textContent = `${title} ${last}${unit}${arrow}${good}`;
  if (betterLow && vals.length > 1) head.textContent += diff < 0 ? ' · 줄었어요' : diff > 0 ? ' · 늘었어요' : '';
  box.append(head, sparkline(series, band, cls));
  return box;
}
