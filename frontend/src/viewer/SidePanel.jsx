// What is in the case, and what has been measured.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Download, Eye, EyeOff, FileText, Info, Layers, Link2, Link2Off, Plus, Ruler, Trash2 } from 'lucide-react';
import useViewer from './viewerStore';
import useSettings from '../store/settingsStore';
import { formatDicomDate } from '../pages/Library';
import { Spinner, askConfirm, toast } from '../components/ui';
import { bounds, measureMesh, writeStl } from '../core/stl';
import { angleDeg, formatMm } from '../core/measure';
import { distance } from '../core/vec';
import { baseName, extensionOf } from '../core/classify';
import { saveBlob } from '../lib/saveFile';
import { addModels, getBlob } from '../lib/cases';
import { pickFiles } from '../lib/pick';
import { runIngest } from '../lib/tasks';
import Section from './Section';
import BoltonPanel from './BoltonPanel';

export const seriesTitle = (series, t) => {
  const name = series.description || t(`kind.${series.kind}`);
  return series.phase ? `${name} (${series.phase})` : name;
};

function Row({ active, onClick, title, detail, children, testid }) {
  return (
    <div className={`rounded-lg ${active ? 'bg-accent/15 ring-1 ring-accent/50' : 'hover:bg-white/5'}`}>
      <button type="button" className="block w-full px-2 py-1.5 text-left" onClick={onClick} data-testid={testid}>
        <span className="block truncate text-sm">{title}</span>
        {detail && <span className="block truncate text-[11px] text-slate-400">{detail}</span>}
      </button>
      {children}
    </div>
  );
}

function ModelRow({ file, volumeAvailable, onSelect, onAlign, active }) {
  const { t } = useTranslation();
  const mesh = useViewer((s) => s.meshes[file.path]);
  const transform = useViewer((s) => s.transforms[file.path]?.matrix);
  const facts = useMemo(() => {
    if (!mesh?.positions) return null;
    const box = bounds(mesh.positions);
    const { area } = measureMesh(mesh.positions);
    return { size: box.size, area, triangles: mesh.positions.length / 9 };
  }, [mesh?.positions]);

  const set = (patch) => useViewer.getState().setMesh(file.path, patch);

  const exportAligned = async () => {
    try {
      await saveBlob(new Blob([writeStl(mesh.positions, transform)], { type: 'model/stl' }), baseName(file.path).replace(/\.stl$/i, '') + '-aligned.stl');
    } catch (err) {
      console.error(err);
      toast(t('viewer.saveFailed'), { error: true });
    }
  };

  const exportOriginal = async () => {
    try {
      await saveBlob(await getBlob(useViewer.getState().record.id, file.path), baseName(file.path));
    } catch (err) {
      console.error(err);
      toast(t('viewer.saveFailed'), { error: true });
    }
  };

  const unalign = async () => {
    if (await askConfirm(t('align.confirmRemove'))) useViewer.getState().setTransform(file.path, null);
  };

  const count = facts?.triangles || file.triangles;

  return (
    <Row active={active} onClick={onSelect} testid="model-row" title={baseName(file.path)} detail={mesh?.failed ? t('viewer.cannotRead') : [count && t('import.triangles', { count }), transform && t('align.aligned')].filter(Boolean).join(' · ')}>
      {facts && (
        <p className="px-2 pb-1 text-[11px] text-slate-500">
          {facts.size.map((v) => v.toFixed(1)).join(' × ')} mm · {(facts.area / 100).toFixed(1)} cm²
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2">
        {mesh?.positions && (
          <>
            <button type="button" className="chip" onClick={() => set({ visible: !mesh.visible })} aria-label={t('viewer.visibility')} title={t('viewer.visibility')}>
              {mesh.visible ? <Eye size={13} /> : <EyeOff size={13} />}
            </button>
            <input type="color" value={mesh.color} onChange={(e) => set({ color: e.target.value, lineColor: e.target.value })} className="h-6 w-7 cursor-pointer rounded border border-edge bg-transparent" aria-label={t('viewer.color')} />
            <input type="range" min="0.1" max="1" step="0.05" value={mesh.opacity} onChange={(e) => set({ opacity: Number(e.target.value) })} className="w-16" aria-label={t('viewer.opacity')} />
            <button type="button" className="chip" onClick={exportOriginal} aria-label={t('viewer.saveFile')} title={t('viewer.saveFile')}>
              <Download size={13} />
            </button>
          </>
        )}
        {volumeAvailable && !mesh?.failed && (
          <button type="button" className="chip" onClick={onAlign} data-testid="align-button">
            <Link2 size={13} /> {t('align.place')}
          </button>
        )}
        {transform && (
          <>
            <button type="button" className="chip" onClick={unalign} aria-label={t('align.remove')} title={t('align.remove')}>
              <Link2Off size={13} />
            </button>
            {mesh?.positions && (
              <button type="button" className="chip" onClick={exportAligned} title={t('align.export')}>
                <Download size={13} /> {t('align.export')}
              </button>
            )}
          </>
        )}
      </div>
    </Row>
  );
}

/** An STL that arrived after the case was made, such as a scan taken to go with a CT. */
function AddModel({ caseId }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const add = async () => {
    const inputs = await pickFiles();
    if (!inputs.length) return;
    setBusy(true);
    try {
      const { entries } = await runIngest(inputs);
      const added = await addModels(caseId, entries);
      toast(added.length ? t('viewer.modelsAdded', { count: added.length }) : t('viewer.noStl'), { error: !added.length });
    } catch (err) {
      console.error(err);
      toast(t(`import.error.${err.code}`, { defaultValue: t('import.error.failed') }), { error: true });
    }
    setBusy(false);
  };

  return (
    <button type="button" className="chip mx-2" onClick={add} disabled={busy} data-testid="add-model">
      {busy ? <Spinner className="!h-3 !w-3" /> : <Plus size={13} />} {t('viewer.addModel')}
    </button>
  );
}

function measurementText(item, t) {
  const p = item.points || [];
  const world = item.space.startsWith('vol:') || item.space.startsWith('3d:');
  if (world && item.kind === 'distance') return formatMm(distance(p[0], p[1]));
  if (world && item.kind === 'angle') return `${angleDeg(p[0], p[1], p[2]).toFixed(1)}°`;
  return t(`viewer.tool.${item.kind}`);
}

function Measurements() {
  const { t } = useTranslation();
  const annotations = useViewer((s) => s.annotations);
  const live = annotations.filter((a) => !a.del).sort((a, b) => a.u - b.u);
  if (!live.length) return null;

  const jump = (item) => {
    const state = useViewer.getState();
    const [kind, id] = item.space.split(':');
    if (kind === 'vol' && state.volume && item.space === `vol:${state.seriesId}`) {
      const layout = state.layout === 'quad' || state.layout === item.plane ? state.layout : item.plane;
      state.set({ item: { type: 'volume', id: state.seriesId }, cross: state.volume.worldToVoxel(item.points[0]).map(Math.round), layout });
    } else if (kind === 'img') {
      const frame = Number(item.space.slice(item.space.lastIndexOf(':') + 1));
      state.set({ item: { type: 'stack', id: item.space.slice(4, item.space.lastIndexOf(':')) }, frame });
    } else if (kind === 'pano' || kind === 'cross') {
      state.set({ layout: 'pano' });
    } else if (kind === '3d' && id !== 'mesh') {
      state.set({ layout: state.layout === 'quad' ? 'quad' : '3d' });
    }
  };

  const clear = async () => {
    if (await askConfirm(t('viewer.confirmClear'))) useViewer.getState().clearAnnotations(() => true);
  };

  return (
    <Section
      title={t('viewer.measurements')}
      icon={Ruler}
      action={
        <button type="button" className="text-[11px] normal-case text-slate-400 hover:text-red-400" onClick={clear}>
          {t('viewer.clearAll')}
        </button>
      }
    >
      {live.map((item, i) => (
        <div key={item.id} className="flex items-center gap-1 rounded-lg hover:bg-white/5" data-testid="measurement-row">
          <button type="button" className="min-w-0 flex-1 truncate px-2 py-1 text-left text-sm" onClick={() => jump(item)}>
            <span className="text-slate-500">{i + 1}.</span> <span className="text-yellow-300">{measurementText(item, t)}</span>
            <span className="ml-1 text-[11px] text-slate-500">
              {item.plane ? `${t(`viewer.plane.${item.plane}`)} ${Math.round(item.slice) + 1}` : item.space.startsWith('3d') ? '3D' : item.space.startsWith('pano') ? t('viewer.panoramic') : item.space.startsWith('cross') ? t('viewer.crossSection') : ''}
            </span>
          </button>
          <button type="button" className="icon-btn !h-7 !w-7" onClick={() => useViewer.getState().removeAnnotation(item.id)} aria-label={t('common.delete')}>
            <Trash2 size={13} />
          </button>
        </div>
      ))}
    </Section>
  );
}

export default function SidePanel({ series, models, documents, onSelect, onAlign, onTags, onExport, onCheck }) {
  const { t, i18n } = useTranslation();
  const record = useViewer((s) => s.record);
  const item = useViewer((s) => s.item);
  const volume = useViewer((s) => s.volume);
  const hide = useSettings((s) => s.hidePatient);
  const summary = record.summary;
  const volumeAvailable = series.some((s) => s.kind === 'volume');

  const patient = hide
    ? []
    : [
        [t('viewer.patient'), summary.patientName],
        [t('viewer.patientId'), summary.patientId],
        [t('viewer.birthDate'), formatDicomDate(summary.patientBirthDate, i18n.language)],
        [t('viewer.sex'), summary.patientSex],
      ];
  const facts = [...patient, [t('viewer.studyDate'), formatDicomDate(summary.studyDate, i18n.language)]].filter(([, v]) => v);
  const active = (type, id) => item?.type === type && item.id === id;

  return (
    <div className="h-full overflow-y-auto" data-testid="side-panel">
      {facts.length > 0 && (
        <Section title={t('viewer.study')} icon={Info}>
          <dl className="selectable text-xs">
            {facts.map(([key, value]) => (
              <div key={key} className="flex gap-2 py-0.5">
                <dt className="w-24 shrink-0 text-slate-500">{key}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {/* Near the top, so a measurement can be found and deleted without scrolling. */}
      <Measurements />

      {item?.type === 'model' && <BoltonPanel models={models} onCheck={onCheck} />}

      {series.length > 0 && (
        <Section title={t('viewer.series')} icon={Layers}>
          {series.map((s) => {
            const type = s.kind === 'volume' ? 'volume' : s.kind === 'stack' ? 'stack' : s.kind === 'pdf' ? 'doc' : 'tags';
            const detail = [s.modality, s.kind === 'volume' ? `${s.columns}×${s.rows}×${s.count}` : s.kind === 'stack' ? t('import.images', { count: s.count }) : null].filter(Boolean).join(' · ');
            return (
              <Row
                key={s.id}
                testid="series-row"
                active={active(type, s.id)}
                onClick={() => (type === 'tags' ? onTags(s.keys[0]) : onSelect({ type, id: s.id }))}
                title={seriesTitle(s, t)}
                detail={detail}
              >
                {s.warnings.length > 0 && <p className="px-2 pb-1 text-[11px] text-amber-300">{s.warnings.map((w) => t(`viewer.warning.${w}`)).join(' · ')}</p>}
              </Row>
            );
          })}
        </Section>
      )}

      {(models.length > 0 || volumeAvailable) && (
        <Section title={t('viewer.models')} icon={Box}>
          {models.map((file) => (
            <ModelRow key={file.path} file={file} volumeAvailable={volumeAvailable} active={active('model', file.path)} onSelect={() => onSelect({ type: 'model', id: file.path })} onAlign={() => onAlign(file.path)} />
          ))}
          <AddModel key={record.id} caseId={record.id} />
        </Section>
      )}

      {documents.length > 0 && (
        <Section title={t('viewer.documents')} icon={FileText}>
          {documents.map((file) => (
            <Row key={file.path} testid="document-row" active={active('doc', file.path)} onClick={() => onSelect({ type: 'doc', id: file.path })} title={baseName(file.path)} detail={extensionOf(file.path).toUpperCase()} />
          ))}
        </Section>
      )}

      <div className="space-y-2 p-3">
        {volume && (
          <button type="button" className="btn w-full justify-center" onClick={onExport} data-testid="export-surface">
            <Download size={15} /> {t('export.surface')}
          </button>
        )}
        <p className="text-[11px] leading-relaxed text-slate-500">{t('about.disclaimer')}</p>
      </div>
    </div>
  );
}
