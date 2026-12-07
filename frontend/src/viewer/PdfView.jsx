// PDF reports shipped next to a scan. Drawn by pdf.js, so they look the same on
// every platform (Android's WebView cannot show PDFs by itself).
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import { Spinner } from '../components/ui';

async function pdfLibrary() {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

function Page({ pdf, number, width }) {
  const canvas = useRef(null);
  const holder = useRef(null);
  const [ratio, setRatio] = useState(1.414);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '600px' });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !width) return undefined;
    let task = null;
    let cancelled = false;
    pdf.getPage(number).then((page) => {
      if (cancelled || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const scale = Math.min((width / base.width) * dpr, 4096 / base.width);
      const viewport = page.getViewport({ scale });
      const el = canvas.current;
      el.width = Math.floor(viewport.width);
      el.height = Math.floor(viewport.height);
      task = page.render({ canvasContext: el.getContext('2d'), viewport });
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, number, width, visible]);

  return (
    <div ref={holder} className="mx-auto shrink-0 bg-white shadow-lg" style={{ width, height: width * ratio }}>
      <canvas ref={canvas} className="h-full w-full" />
    </div>
  );
}

export default function PdfView({ bytes }) {
  const { t } = useTranslation();
  const holder = useRef(null);
  const [pdf, setPdf] = useState(null);
  const [error, setError] = useState(false);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    let alive = true;
    let task = null;
    setPdf(null);
    setError(false);
    pdfLibrary()
      .then((pdfjs) => {
        if (!alive) return null;
        const base = new URL('.', document.baseURI).href;
        // A copy: pdf.js takes ownership of the buffer it is given. No eval: the file comes from outside.
        task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/` });
        return task.promise;
      })
      .then((doc) => alive && doc && setPdf(doc))
      .catch((err) => {
        console.error(err);
        if (alive) setError(true);
      });
    return () => {
      alive = false;
      task?.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    const el = holder.current;
    const measure = () => setWidth(Math.max(200, Math.min(el.clientWidth - 24, 900)));
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  return (
    <div className="relative h-full min-h-0 w-full bg-ink">
      <div ref={holder} className="h-full overflow-auto p-3" data-testid="pdf-view" data-pages={pdf?.numPages || 0}>
        {pdf && (
          <div className="flex min-w-fit flex-col gap-3">
            {Array.from({ length: pdf.numPages }, (_, i) => (
              <Page key={i} pdf={pdf} number={i + 1} width={Math.round(width * zoom)} />
            ))}
          </div>
        )}
        {!pdf && !error && (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        )}
        {error && <p className="p-6 text-center text-sm text-amber-300">{t('viewer.cannotRead')}</p>}
      </div>
      <div className="absolute bottom-3 right-4 flex gap-1.5">
        <button type="button" className="chip" onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))} aria-label={t('viewer.zoomOut')}>
          <Minus size={16} />
        </button>
        <button type="button" className="chip" onClick={() => setZoom((z) => Math.min(4, z * 1.25))} aria-label={t('viewer.zoomIn')}>
          <Plus size={16} />
        </button>
      </div>
    </div>
  );
}
