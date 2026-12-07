// Surface scans in 3D, with their teeth: plain or one colour per tooth, and
// tapping the two ends of a tooth to correct it.
import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Percent } from 'lucide-react';
import useViewer from './viewerStore';
import Pane3D from './Pane3D';
import { placeTooth, toothColor, toothColorArray, useDentition, useToothFinding } from './dental';
import { JAWS, colorByTooth } from '../core/teeth';
import { add, scale } from '../core/vec';
import { Spinner } from '../components/ui';

/** Colour arrays are large, so each is kept until the teeth it shows change. */
function useToothColors(dentition, meshes, on) {
  const cache = useRef({});
  return useMemo(() => {
    const out = {};
    if (!on) return out;
    for (const jaw of Object.values(dentition)) {
      const positions = jaw.found && meshes[jaw.path]?.positions;
      if (!positions) continue;
      let entry = cache.current[jaw.path];
      if (!entry || entry.positions !== positions || entry.found !== jaw.found || entry.teeth !== jaw.teeth) {
        entry = cache.current[jaw.path] = { positions, found: jaw.found, teeth: jaw.teeth, colors: toothColorArray(colorByTooth(positions, jaw.found, jaw.teeth)) };
      }
      out[jaw.path] = entry.colors;
    }
    return out;
  }, [dentition, meshes, on]);
}

export default function ModelView({ models, space, onPanel }) {
  const { t } = useTranslation();
  useToothFinding(models);
  const dentition = useDentition(models);
  const paths = useMemo(() => models.map((m) => m.path), [models]);
  const meshes = useViewer((s) => s.meshes);
  const detailed = useViewer((s) => s.toothColors) === 'detailed';
  const selected = useViewer((s) => s.toothSelected);
  const pick = useViewer((s) => s.toothPick);
  const look = useViewer((s) => s.look);
  const colors = useToothColors(dentition, meshes, detailed);

  const labels = [];
  const lines = [];
  const shown = Object.values(dentition).filter((jaw) => jaw.found && (pick ? pick.path === jaw.path : meshes[jaw.path]?.visible));
  for (const jaw of shown) {
    for (const [number, ends] of Object.entries(jaw.teeth)) {
      const fdi = Number(number);
      const active = selected?.path === jaw.path && selected.fdi === fdi;
      const id = `${jaw.path}|${fdi}`;
      // Both jaws in bite lie over each other: then only the one facing the viewer is marked.
      const normal = shown.length > 1 && !active ? jaw.found.up : null;
      if (detailed || active) lines.push({ id, points: ends, color: active ? '#ffffff' : toothColor(fdi), strong: active, normal });
      if (detailed) {
        labels.push({
          id,
          text: String(fdi),
          point: add(scale(add(ends[0], ends[1]), 0.5), scale(jaw.found.up, 1.5)),
          active,
          normal,
          onClick: () => useViewer.getState().set({ toothSelected: { path: jaw.path, fdi } }),
        });
      }
    }
  }

  const picking = pick && JAWS.find((name) => dentition[name].path === pick.path);
  const onPick = useCallback(
    (point, hit) => {
      const state = useViewer.getState();
      const current = state.toothPick;
      if (!current || !picking || hit.path !== current.path) return;
      if (!current.first) {
        state.set({ toothPick: { ...current, first: point } });
        return;
      }
      placeTooth(picking, dentition[picking], current.fdi, [current.first, point]);
      state.set({ toothPick: null, toothSelected: { path: current.path, fdi: current.fdi } });
    },
    [picking, dentition]
  );
  const markers = useMemo(() => (pick?.first ? [{ point: pick.first, color: '#fde68a', label: '1' }] : []), [pick]);

  const busy = Object.values(dentition).some((jaw) => jaw.status === 'busy' && meshes[jaw.path]?.positions);
  const dental = Object.values(dentition).some((jaw) => jaw.path);

  const extra = dental && (
    <>
      <div className="flex gap-1" role="group" aria-label={t('teeth.colors')}>
        {['standard', 'detailed'].map((mode) => (
          <button key={mode} type="button" className={`chip ${detailed === (mode === 'detailed') ? 'chip-on' : ''}`} onClick={() => useViewer.getState().set({ toothColors: mode })} data-testid={`colors-${mode}`}>
            {t(`teeth.${mode}`)}
          </button>
        ))}
      </div>
      <button type="button" className="chip" onClick={onPanel} data-testid="bolton-button">
        <Percent size={14} /> {t('bolton.short')}
      </button>
    </>
  );

  return (
    <div className="relative h-full">
      <Pane3D meshPaths={paths} placed={false} space={space} colors={colors} labels={labels} lines={lines} markers={markers} solo={pick?.path} look={look} extra={extra} onPick={picking ? onPick : undefined} only={picking ? 'mesh' : undefined} />
      {picking && (
        <div className="absolute inset-x-2 bottom-2 mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-3 rounded-lg bg-black/80 px-3 py-2 text-sm" data-testid="tooth-pick">
          <span>{t(pick.first ? 'teeth.pickSecond' : 'teeth.pickFirst', { tooth: pick.fdi })}</span>
          <button type="button" className="chip" onClick={() => useViewer.getState().set({ toothPick: null })}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {busy && !picking && (
        <div className="pointer-events-none absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-xs" data-testid="teeth-busy">
          <Spinner className="!h-4 !w-4" />
          {t('teeth.finding')}
        </div>
      )}
    </div>
  );
}
