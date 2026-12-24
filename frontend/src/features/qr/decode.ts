export class QrError extends Error {
  constructor(readonly key: 'qr.error.image' | 'qr.error.notFound' | 'qr.error.notSteam' | 'qr.error.camera') {
    super(key);
  }
}

/** The same shape the backend accepts: https://s.team/q/<version>/<client id>. */
export function normalizeQrUrl(value: string): string | null {
  const text = value.trim();
  return /^(https:\/\/)?s\.team\/q\/\d+\/\d+\/?$/i.test(text) ? text.replace(/^(https:\/\/)?/i, 'https://') : null;
}

type Detector = { detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>> };
type DetectorClass = { new (options: { formats: string[] }): Detector; getSupportedFormats: () => Promise<string[]> };

let nativeDetector: Promise<Detector | null> | undefined;

function getNativeDetector(): Promise<Detector | null> {
  nativeDetector ??= (async () => {
    const Native = (globalThis as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
    try {
      return Native && (await Native.getSupportedFormats()).includes('qr_code') ? new Native({ formats: ['qr_code'] }) : null;
    } catch {
      return null;
    }
  })();
  return nativeDetector;
}

/** Text of the QR code in a frame, or null. Uses the browser's detector, then jsQR (loaded only when needed). */
export async function readQr(source: CanvasImageSource, width: number, height: number): Promise<string | null> {
  const detector = await getNativeDetector();
  if (detector) {
    try {
      const [found] = await detector.detect(source);
      if (found) {
        return found.rawValue;
      }
    } catch {
      // Fall through to jsQR.
    }
  }
  const scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context || !canvas.width || !canvas.height) {
    return null;
  }
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { default: jsQR } = await import('jsqr');
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(pixels.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' })?.data || null;
}

export async function decodeImage(file: Blob): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new QrError('qr.error.image');
  }
  try {
    const text = await readQr(bitmap, bitmap.width, bitmap.height);
    if (!text) {
      throw new QrError('qr.error.notFound');
    }
    const url = normalizeQrUrl(text);
    if (!url) {
      throw new QrError('qr.error.notSteam');
    }
    return url;
  } finally {
    bitmap.close();
  }
}
