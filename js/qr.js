// QR codes for catching: hiders show one, seekers scan it.
// Libraries load lazily from a CDN; if they can't load, the 4-digit code still works.
const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = res;
      s.onerror = () => rej(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}

export async function qrSvg(text) {
  await loadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js');
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

export const encodeCatch = (game, uid, code) => `SNUHS:${game}:${uid}:${code}`;
export function decodeCatch(s) {
  const m = /^SNUHS:([A-Z0-9]+):([^:]+):(\d{4})$/.exec(s || '');
  return m ? { game: m[1], uid: m[2], code: m[3] } : null;
}

// Starts the camera in a <video> and resolves with the first SNUHS code seen.
export async function scanInto(video, signal) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  await video.play();
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  signal?.addEventListener('abort', stop);
  let detect;
  if ('BarcodeDetector' in window) {
    const bd = new window.BarcodeDetector({ formats: ['qr_code'] });
    detect = async () => (await bd.detect(video))[0]?.rawValue;
  } else {
    await loadScript('https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    detect = async () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w) return null;
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      return window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data;
    };
  }
  try {
    while (!signal?.aborted) {
      const raw = await detect().catch(() => null);
      const hit = decodeCatch(raw);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  } finally {
    stop();
  }
}
