// Tools and display settings.
import { useTranslation } from 'react-i18next';
import { Camera, CircleDashed, Contrast, Crosshair, Eraser, Hand, Layers, MousePointer2, Pipette, RotateCcw, Ruler, SunMedium, Triangle, ZoomIn } from 'lucide-react';
import useViewer from './viewerStore';
import { Menu, MenuItem, askConfirm } from '../components/ui';
import { presetsFor } from '../core/window';

export const TOOLS = [
  { id: 'navigate', icon: MousePointer2, key: 'N' },
  { id: 'window', icon: Contrast, key: 'W' },
  { id: 'pan', icon: Hand, key: 'P' },
  { id: 'zoom', icon: ZoomIn, key: 'Z' },
  { id: 'distance', icon: Ruler, key: 'D' },
  { id: 'angle', icon: Triangle, key: 'A' },
  { id: 'roi', icon: CircleDashed, key: 'E' },
  { id: 'probe', icon: Pipette, key: 'V' },
];

const SLABS = [0, 1, 2, 5, 10, 20, 40];

function Button({ icon: Icon, label, active, onClick, testid }) {
  return (
    <button type="button" className={`tool ${active ? 'tool-on' : ''}`} onClick={onClick} title={label} aria-label={label} aria-pressed={active} data-testid={testid}>
      <Icon size={18} />
    </button>
  );
}

/** tools: which tool ids make sense for what is on screen. */
export default function Toolbar({ tools, volumeControls, imageControls, onCapture }) {
  const { t } = useTranslation();
  const tool = useViewer((s) => s.tool);
  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const preset = useViewer((s) => s.preset);
  const invert = useViewer((s) => s.invert);
  const stackInvert = useViewer((s) => s.stackInvert);
  const slab = useViewer((s) => s.slab);
  const slabMode = useViewer((s) => s.slabMode);
  const showCross = useViewer((s) => s.showCross);
  const measured = useViewer((s) => s.annotations.some((a) => !a.del));
  const set = useViewer((s) => s.set);

  return (
    <div className="flex items-center gap-1 overflow-x-auto px-2 py-1.5" role="toolbar">
      {TOOLS.filter((item) => tools.includes(item.id)).map((item) => (
        <Button key={item.id} icon={item.icon} label={`${t(`viewer.tool.${item.id}`)} (${item.key})`} active={tool === item.id} onClick={() => set({ tool: item.id })} testid={`tool-${item.id}`} />
      ))}

      {volumeControls && volume && (
        <>
          <span className="mx-1 h-6 w-px shrink-0 bg-edge" />
          <Menu
            align="left"
            button={(toggle) => (
              <button type="button" className="tool !w-auto gap-1.5 !px-2.5 text-xs" onClick={toggle} title={t('viewer.window')} data-testid="window-menu">
                <SunMedium size={18} />
                <span className="whitespace-nowrap">{preset === 'custom' ? t('viewer.custom') : t(`viewer.windowPreset.${preset}`)}</span>
              </button>
            )}
          >
            {(close) => (
              <>
                {presetsFor(volume.meta, stats).map((item) => (
                  <MenuItem
                    key={item.id}
                    active={preset === item.id}
                    onClick={() => {
                      useViewer.getState().applyPreset(item.id);
                      close();
                    }}
                  >
                    {t(`viewer.windowPreset.${item.id}`)}
                  </MenuItem>
                ))}
                <MenuItem
                  active={invert}
                  onClick={() => {
                    set({ invert: !invert });
                    close();
                  }}
                >
                  {t('viewer.invert')}
                </MenuItem>
              </>
            )}
          </Menu>
          <Menu
            align="left"
            button={(toggle) => (
              <button type="button" className={`tool !w-auto gap-1.5 !px-2.5 text-xs ${slab ? 'tool-on' : ''}`} onClick={toggle} title={t('viewer.slab')} data-testid="slab-menu">
                <Layers size={18} />
                <span className="whitespace-nowrap">{slab ? `${slab} mm` : t('viewer.thin')}</span>
              </button>
            )}
          >
            {(close) => (
              <>
                {SLABS.map((value) => (
                  <MenuItem
                    key={value}
                    active={slab === value}
                    onClick={() => {
                      set({ slab: value });
                      close();
                    }}
                  >
                    {value ? `${value} mm` : t('viewer.thin')}
                  </MenuItem>
                ))}
                {['mean', 'max', 'min'].map((mode) => (
                  <MenuItem
                    key={mode}
                    active={slabMode === mode}
                    onClick={() => {
                      set({ slabMode: mode, slab: slab || 10 });
                      close();
                    }}
                  >
                    {t(`viewer.slabMode.${mode}`)}
                  </MenuItem>
                ))}
              </>
            )}
          </Menu>
          <Button icon={Crosshair} label={`${t('viewer.crosshair')} (C)`} active={showCross} onClick={() => set({ showCross: !showCross })} />
        </>
      )}

      {imageControls && <Button icon={SunMedium} label={t('viewer.invert')} active={stackInvert} onClick={() => set({ stackInvert: !stackInvert })} />}

      <span className="mx-1 h-6 w-px shrink-0 bg-edge" />
      <Button
        icon={RotateCcw}
        label={`${t('viewer.reset')} (R)`}
        onClick={() => {
          const state = useViewer.getState();
          if (volumeControls && volume) state.applyPreset(presetsFor(volume.meta, stats)[0].id);
          set({ resetCount: state.resetCount + 1, slab: 0, windowFor: imageControls ? null : state.windowFor, tool: 'navigate' });
        }}
        testid="reset"
      />
      {measured && (
        <Button
          icon={Eraser}
          label={t('viewer.clearMeasurements')}
          onClick={async () => {
            if (await askConfirm(t('viewer.confirmClear'))) useViewer.getState().clearAnnotations(() => true);
          }}
          testid="clear-measurements"
        />
      )}
      {onCapture && <Button icon={Camera} label={t('viewer.saveImage')} onClick={onCapture} testid="capture" />}
    </div>
  );
}
