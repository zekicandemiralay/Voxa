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

/** `name` is shown under the icon; `label`, the full name with its key, is the tooltip. */
function Button({ icon: Icon, name, label, active, onClick, testid }) {
  return (
    <button type="button" className={`tool ${active ? 'tool-on' : ''}`} onClick={onClick} title={label} aria-label={label} aria-pressed={active} data-testid={testid}>
      <Icon size={18} />
      <span className="tool-name" aria-hidden="true">
        {name}
      </span>
    </button>
  );
}

/** A menu's button: what it sets, above what it is set to. */
function MenuButton({ icon: Icon, caption, value, label, active, onClick, testid }) {
  return (
    <button type="button" className={`tool !flex-row gap-1.5 !px-2.5 ${active ? 'tool-on' : ''}`} onClick={onClick} title={label} aria-label={`${label}: ${value}`} data-testid={testid}>
      <Icon size={18} />
      <span className="flex flex-col items-start gap-0.5 text-left">
        <span className="tool-name text-slate-400">{caption}</span>
        <span className="whitespace-nowrap text-xs leading-none">{value}</span>
      </span>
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
        <Button key={item.id} icon={item.icon} name={t(`viewer.toolShort.${item.id}`)} label={`${t(`viewer.tool.${item.id}`)} (${item.key})`} active={tool === item.id} onClick={() => set({ tool: item.id })} testid={`tool-${item.id}`} />
      ))}

      {volumeControls && volume && (
        <>
          <span className="mx-1 h-6 w-px shrink-0 bg-edge" />
          <Menu
            align="left"
            button={(toggle) => (
              <MenuButton
                icon={SunMedium}
                caption={t('viewer.presetCaption')}
                value={preset === 'custom' ? t('viewer.custom') : t(`viewer.windowPreset.${preset}`)}
                label={t('viewer.window')}
                onClick={toggle}
                testid="window-menu"
              />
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
              <MenuButton icon={Layers} caption={t('viewer.slabCaption')} value={slab ? `${slab} mm` : t('viewer.thin')} label={t('viewer.slab')} active={!!slab} onClick={toggle} testid="slab-menu" />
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
          <Button icon={Crosshair} name={t('viewer.short.crosshair')} label={`${t('viewer.crosshair')} (C)`} active={showCross} onClick={() => set({ showCross: !showCross })} />
        </>
      )}

      {imageControls && <Button icon={SunMedium} name={t('viewer.short.invert')} label={t('viewer.invert')} active={stackInvert} onClick={() => set({ stackInvert: !stackInvert })} />}

      <span className="mx-1 h-6 w-px shrink-0 bg-edge" />
      <Button
        icon={RotateCcw}
        name={t('viewer.reset')}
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
          name={t('viewer.short.clear')}
          label={t('viewer.clearMeasurements')}
          onClick={async () => {
            if (await askConfirm(t('viewer.confirmClear'))) useViewer.getState().clearAnnotations(() => true);
          }}
          testid="clear-measurements"
        />
      )}
      {onCapture && <Button icon={Camera} name={t('viewer.short.picture')} label={t('viewer.saveImage')} onClick={onCapture} testid="capture" />}
    </div>
  );
}
