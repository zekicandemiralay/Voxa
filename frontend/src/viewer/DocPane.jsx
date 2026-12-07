// Anything that is not a scan or a model: reports, photos, the little JSON files
// scanner software leaves behind.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import useViewer from './viewerStore';
import useSettings from '../store/settingsStore';
import SliceCanvas from './SliceCanvas';
import PdfView from './PdfView';
import { getBlob, getBytes } from '../lib/cases';
import { encapsulatedPdf } from '../core/dicom/decode';
import { mimeFor } from '../core/ingest';
import { baseName } from '../core/classify';
import { saveBlob } from '../lib/saveFile';
import { Spinner, toast } from '../components/ui';

function ImageView({ blob }) {
  const [bitmap, setBitmap] = useState(null);
  const [error, setError] = useState(false);
  const resetCount = useViewer((s) => s.resetCount);
  const { t } = useTranslation();

  useEffect(() => {
    let alive = true;
    let made = null;
    setBitmap(null);
    createImageBitmap(blob).then(
      (b) => {
        made = b;
        if (alive) setBitmap(b);
        else b.close();
      },
      () => alive && setError(true)
    );
    return () => {
      alive = false;
      made?.close();
    };
  }, [blob]);

  if (error) return <p className="p-6 text-center text-sm text-amber-300">{t('viewer.cannotRead')}</p>;
  return (
    <div className="h-full w-full" data-testid="image-view" data-ready={!!bitmap}>
      <SliceCanvas width={bitmap?.width || 0} height={bitmap?.height || 0} paint={(ctx) => bitmap && ctx.drawImage(bitmap, 0, 0)} paintKey={bitmap ? `${bitmap.width}x${bitmap.height}` : ''} tool="pan" resetKey={`${resetCount}`} />
    </div>
  );
}

const PRIVATE_KEY = /patient|name|birth|doctor|physician|address|phone|chart/i;

function rows(value, hide, prefix = '') {
  if (value === null || typeof value !== 'object') return [[prefix, String(value)]];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix} › ${key}` : key;
    if (hide && PRIVATE_KEY.test(path)) return [[path, '•••']];
    return rows(child, hide, path);
  });
}

function TextView({ bytes }) {
  const hide = useSettings((s) => s.hidePatient);
  const text = new TextDecoder('utf-8').decode(bytes.subarray(0, 400_000));
  let table = null;
  try {
    table = rows(JSON.parse(text), hide).slice(0, 500);
  } catch {
    /* shown as plain text */
  }
  return (
    <div className="h-full overflow-auto p-4 text-sm" data-testid="text-view">
      {table ? (
        <dl className="mx-auto max-w-3xl divide-y divide-edge">
          {table.map(([key, value]) => (
            <div key={key} className="grid gap-1 py-1.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <dt className="break-words text-slate-400">{key}</dt>
              <dd className="selectable break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <pre className="selectable whitespace-pre-wrap break-words text-slate-300">{hide ? '•••' : text}</pre>
      )}
    </div>
  );
}

/** item: { path, kind: 'pdf' | 'image' | 'info' | 'dicom-pdf' } */
export default function DocPane({ item }) {
  const { t } = useTranslation();
  const recordId = useViewer((s) => s.record.id);
  const [content, setContent] = useState(null);

  useEffect(() => {
    let alive = true;
    setContent(null);
    (async () => {
      if (item.kind === 'image') return { blob: await getBlob(recordId, item.path) };
      const bytes = await getBytes(recordId, item.path);
      return { bytes: item.kind === 'dicom-pdf' ? encapsulatedPdf(bytes) : bytes };
    })()
      .then((result) => alive && setContent({ ...result, path: item.path }))
      .catch((err) => {
        console.error(err);
        if (alive) setContent({ failed: true });
      });
    return () => {
      alive = false;
    };
  }, [recordId, item.path, item.kind]);

  const save = async () => {
    try {
      const name = item.kind === 'dicom-pdf' ? `${baseName(item.path)}.pdf` : baseName(item.path);
      const type = item.kind === 'dicom-pdf' ? 'application/pdf' : mimeFor(item.path);
      const data = item.kind === 'image' ? content.blob : content.bytes;
      await saveBlob(new Blob([data], { type }), name);
    } catch (err) {
      console.error(err);
      toast(t('viewer.saveFailed'), { error: true });
    }
  };

  if (!content || (content.path && content.path !== item.path)) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (content.failed || (!content.bytes && !content.blob)) return <p className="p-6 text-center text-sm text-amber-300">{t('viewer.cannotRead')}</p>;

  return (
    <div className="relative h-full min-h-0 w-full">
      {item.kind === 'image' ? <ImageView blob={content.blob} /> : item.kind === 'info' ? <TextView bytes={content.bytes} /> : <PdfView bytes={content.bytes} />}
      <button type="button" className="chip absolute bottom-3 left-3" onClick={save} aria-label={t('viewer.saveFile')} title={t('viewer.saveFile')}>
        <Download size={16} />
      </button>
    </div>
  );
}
