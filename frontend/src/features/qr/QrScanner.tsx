import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeQrUrl, readQr } from './decode';

type Props = { onFound: (url: string) => void; onError: () => void };

export function QrScanner({ onFound, onError }: Props) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const handlers = useRef({ onFound, onError });
  handlers.current = { onFound, onError };

  useEffect(() => {
    let active = true;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;

    const scan = async () => {
      const element = video.current;
      if (element && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        const text = await readQr(element, element.videoWidth, element.videoHeight).catch(() => null);
        const url = text && normalizeQrUrl(text);
        if (!active) {
          return;
        }
        if (url) {
          handlers.current.onFound(url);
          return;
        }
      }
      timer = setTimeout(() => void scan(), 200);
    };

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (!active || !video.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        void scan();
      } catch {
        if (active) {
          handlers.current.onError();
        }
      }
    })();

    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  return (
    <div className="relative mt-3 overflow-hidden rounded-xl bg-black">
      <video ref={video} muted playsInline className="aspect-square w-full object-cover md:aspect-video" />
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <div className="h-44 w-44 rounded-2xl border-2 border-white/80" />
      </div>
      <p className="absolute inset-x-0 bottom-0 bg-black/60 px-3 py-2 text-center text-[13px] text-white">{t('qr.aim')}</p>
    </div>
  );
}
