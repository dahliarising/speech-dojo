// 비번(PIN)으로 잠그고 푸는 얇은 래퍼 — 브라우저와 Node 20이 같은 WebCrypto를 쓴다.
// 4자리 비번은 1만 가지라 마음먹으면 풀린다. 문고리이지 금고가 아니다 → 진짜 비밀은 저장소에 두지 않는다.

const ITERATIONS = 250000;
const enc = new TextEncoder();
const dec = new TextDecoder();

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(pin, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export async function encryptJson(value, pin, iterations = ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pin, salt, iterations);
  // 큰 평문도 한 번에 — btoa에 넣기 전 바이트열을 조각내 문자열로 만든다
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value))));
  let bin = '';
  for (let i = 0; i < ct.length; i += 0x8000) bin += String.fromCharCode(...ct.subarray(i, i + 0x8000));
  return { v: 1, it: iterations, salt: toB64(salt), iv: toB64(iv), ct: btoa(bin) };
}

// 비번이 틀리면 AES-GCM 인증이 실패해 예외가 난다 → 그게 곧 "입장 거부"
export async function decryptJson(box, pin) {
  const key = await deriveKey(pin, fromB64(box.salt), box.it);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
  return JSON.parse(dec.decode(plain));
}
