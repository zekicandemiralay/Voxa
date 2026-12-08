// Surface scans in 3D, with their teeth: plain or one colour per tooth. A tooth is
// corrected by dragging either end, or by tapping both again; it can also be hidden.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Percent } from 'lucide-react';
import useViewer from './viewerStore';
import Pane3D from './Pane3D';
import ToothBar from './ToothBar';
import { closeTooth, dragTooth, dropTooth, hiddenKey, placeTooth, toothColor, toothColorArray, useDentition, useToothFinding } from './dental';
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
      // Recoloured when a drag ends, not on every movement of it.
      if (!entry || entry.positions !== positions || entry.found !== jaw.found || entry.teeth !== jaw.placed) {
        entry = cache.current[jaw.path] = { positions, found: jaw.found, teeth: jaw.placed, colors: toothColorArray(colorByTooth(positions, jaw.found, jaw.placed)) };
      }
      out[jaw.path] = entry.colors;
    }
    return out;
  }, [dentition, meshes, on]);
}

/** The scans that have teeth hidden, drawn without them: { [path]: { positions, colors } }. */
function useWithout(dentition, meshes, hidden) {
  const cache = useRef({});
  return useMemo(() => {
    const out = {};
    for (const jaw of Object.values(dentition)) {
      const positions = jaw.found && meshes[jaw.path]?.positions;
      const gone = positions ? Object.keys(jaw.placed).filter((fdi) => hidden[hiddenKey(jaw.path, fdi)]).map(Number) : [];
      if (!gone.length) continue;
      const key = gone.join();
      let entry = cache.current[jaw.path];
      if (!entry || entry.of !== positions || entry.found !== jaw.found || entry.teeth !== jaw.placed || entry.key !== key) {
        const numbers = colorByTooth(positions, jaw.found, jaw.placed);
        const off = new Set(gone);
        const kept = [];
        // A triangle goes when most of it belongs to a hidden tooth.
        for (let c = 0; c < numbers.length; c += 3) if (off.has(numbers[c]) + off.has(numbers[c + 1]) + off.has(numbers[c + 2]) < 2) kept.push(c);
        const shape = new Float32Array(kept.length * 9);
        const shades = new Uint8Array(kept.length * 3);
        kept.forEach((c, n) => {
          shape.set(positions.subarray(c * 3, c * 3 + 9), n * 9);
          for (let k = 0; k < 3; k++) shades[n * 3 + k] = off.has(numbers[c + k]) ? 0 : numbers[c + k];
        });
        entry = cache.current[jaw.path] = { of: positions, found: jaw.found, teeth: jaw.placed, key, positions: shape, colors: toothColorArray(shades) };
      }
      out[jaw.path] = entry;
    }
    return out;
  }, [dentition, meshes, hidden]);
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
  const hidden = useViewer((s) => s.toothHidden);
  const without = useWithout(dentition, meshes, hidden);
  const shapes = useMemo(() => Object.fromEntries(Object.entries(without).map(([path, entry]) => [path, entry.positions])), [without]);
  const drawn = useMemo(
    () => ({ ...colors, ...(detailed ? Object.fromEntries(Object.entries(without).map(([path, entry]) => [path, entry.colors])) : {}) }),
    [colors, without, detailed]
  );

  // While one tooth is being looked at, only its jaw is shown.
  const editing = selected && JAWS.find((name) => dentition[name].path === selected.path && dentition[name].found);
  const current = editing ? dentition[editing] : null;
  const solo = pick?.path || current?.path;

  // "Reset" also lets go of the tooth.
  const resetCount = useViewer((s) => s.resetCount);
  const seenReset = useRef(resetCount);
  useEffect(() => {
    if (seenReset.current === resetCount) return;
    seenReset.current = resetCount;
    useViewer.getState().set({ toothSelected: null, toothPick: null, toothDraft: null, toothHidden: {} });
  }, [resetCount]);

  const labels = [];
  const lines = [];
  const shown = Object.values(dentition).filter((jaw) => jaw.found && (solo ? solo === jaw.path : meshes[jaw.path]?.visible));
  for (const jaw of shown) {
    for (const [number, ends] of Object.entries(jaw.teeth)) {
      const fdi = Number(number);
      if (hidden[hiddenKey(jaw.path, fdi)]) continue;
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

  const ends = current && !pick && !hidden[hiddenKey(current.path, selected.fdi)] ? current.teeth[selected.fdi] : null;
  const handles = ends?.map((point, end) => ({
    id: `tooth-end-${end}`,
    point,
    path: current.path,
    label: t('bolton.end', { tooth: selected.fdi }),
    onMove: (moved) => dragTooth(current.path, selected.fdi, ends.map((p, i) => (i === end ? moved : p))),
    onEnd: (keep) => dropTooth(editing, current, selected.fdi, keep),
  }));

  const busy = Object.values(dentition).some((jaw) => jaw.status === 'busy' && meshes[jaw.path]?.positions);
  const dental = Object.values(dentition).some((jaw) => jaw.path);

  const out = Object.keys(hidden).length;
  const extra = dental && (
    <>
      {out > 0 && (
        <button type="button" className="chip chip-on" onClick={() => useViewer.getState().set({ toothHidden: {} })} data-testid="teeth-unhide">
          <Eye size={14} /> {t('bolton.showHidden', { count: out })}
        </button>
      )}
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
      <Pane3D meshPaths={paths} placed={false} space={space} colors={drawn} shapes={shapes} labels={labels} lines={lines} markers={markers} handles={handles} solo={solo} look={look} extra={extra} onPick={picking ? onPick : undefined} only={picking ? 'mesh' : undefined} />
      {picking && (
        <div className="absolute inset-x-2 bottom-2 mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-3 rounded-lg bg-black/80 px-3 py-2 text-sm" data-testid="tooth-pick">
          <span>{t(pick.first ? 'teeth.pickSecond' : 'teeth.pickFirst', { tooth: pick.fdi })}</span>
          <button type="button" className="chip" onClick={() => useViewer.getState().set({ toothPick: null })}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {current && !picking && <ToothBar dentition={dentition} jaw={current} fdi={selected.fdi} onClose={closeTooth} />}
      {busy && !picking && (
        <div className="pointer-events-none absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg bg-black/70 px-3 py-1.5 text-xs" data-testid="teeth-busy">
          <Spinner className="!h-4 !w-4" />
          {t('teeth.finding')}
        </div>
      )}
    </div>
  );
}
