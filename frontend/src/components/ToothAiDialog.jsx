// Everything a person should know before downloading the optional tooth finder:
// what it does, what it needs, what this computer has, where it comes from and under
// which terms. Nothing is fetched until the download button is pressed.
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Check } from 'lucide-react';
import useToothAi from '../store/toothAiStore';
import { Modal, Progress } from './ui';
import { formatBytes } from '../lib/storage';
import { isMacDesktop } from '../lib/platform';

const GIB = 1024 ** 3;
// Free space needed while it is being set up: the download plus what is unpacked from it.
export const SPACE_NEEDED = 600 * 1024 ** 2;

export const SOURCES = [
  ['TotalSegmentator', 'https://github.com/wasserth/TotalSegmentator'],
  ['ToothFairy3', 'https://toothfairy3.grand-challenge.org/dataset/'],
  ['ToothFairy3 nnU-Net (MIC-DKFZ)', 'https://huggingface.co/MIC-DKFZ/nnUNet_toothfairy3'],
  ['ONNX Runtime', 'https://github.com/microsoft/onnxruntime'],
];

function openLink(url) {
  if (window.__TAURI__?.shell?.open) window.__TAURI__.shell.open(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

/** What this computer falls short of: 'minimum' | 'recommended' | null, per line. */
export function shortfalls({ memoryBytes, cores, freeBytes }) {
  return {
    memory: !memoryBytes ? null : memoryBytes < 7 * GIB ? 'minimum' : memoryBytes < 14 * GIB ? 'recommended' : null,
    cores: !cores ? null : cores < 4 ? 'minimum' : cores < 8 ? 'recommended' : null,
    space: !freeBytes ? null : freeBytes < SPACE_NEEDED ? 'minimum' : null,
  };
}

function Block({ title, children }) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</h3>
      {children}
    </section>
  );
}

function Computer({ info }) {
  const { t } = useTranslation();
  const short = shortfalls(info);
  const lines = [
    ['memory', info.memoryBytes ? formatBytes(info.memoryBytes) : '?'],
    ['cores', info.cores || '?'],
    ['space', info.freeBytes ? formatBytes(info.freeBytes) : '?'],
  ].filter(([name]) => name !== 'space' || !info.installed);
  return (
    <ul className="space-y-1">
      {lines.map(([name, value]) => (
        <li key={name} className="flex items-start gap-2" data-testid={`ai-computer-${name}`} data-short={short[name] || ''}>
          {short[name] ? <AlertTriangle size={15} className={`mt-0.5 shrink-0 ${short[name] === 'minimum' ? 'text-red-400' : 'text-amber-300'}`} /> : <Check size={15} className="mt-0.5 shrink-0 text-emerald-400" />}
          <span>
            {t(`toothAi.computer.${name}`)}: <b>{value}</b>
            {short[name] && <span className={short[name] === 'minimum' ? 'text-red-300' : 'text-amber-200'}> — {t(`toothAi.computer.below.${short[name]}`)}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function ToothAiDialog() {
  const { t } = useTranslation();
  const open = useToothAi((s) => s.dialog);
  const info = useToothAi((s) => s.info);
  const download = useToothAi((s) => s.download);
  const error = useToothAi((s) => s.error);
  const { close, install, cancel } = useToothAi.getState();
  if (!open || !info) return null;
  const size = formatBytes(info.downloadBytes);
  const requirement = ['system', 'memory', 'processor', 'disk', 'time'];

  return (
    <Modal open onClose={close} title={t('toothAi.title')} wide>
      <div className="selectable space-y-4 p-5 text-sm leading-relaxed text-slate-200" data-testid="ai-dialog">
        <p>{t('toothAi.what')}</p>

        <Block title={t('toothAi.needs')}>
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="text-slate-400">
                <th className="w-1/4 py-1 pr-2 font-medium" />
                <th className="py-1 pr-2 font-medium">{t('toothAi.minimum')}</th>
                <th className="py-1 font-medium">{t('toothAi.recommended')}</th>
              </tr>
            </thead>
            <tbody>
              {requirement.map((row) => (
                <tr key={row} className="border-t border-edge align-top">
                  <th className="py-1 pr-2 font-medium text-slate-400">{t(`toothAi.requirement.${row}.name`)}</th>
                  <td className="py-1 pr-2">{t(`toothAi.requirement.${row}.minimum`)}</td>
                  <td className="py-1">{t(`toothAi.requirement.${row}.recommended`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-slate-400">{t(isMacDesktop() ? 'toothAi.noteMac' : 'toothAi.noteWindows')}</p>
        </Block>

        <Block title={t('toothAi.yours')}>
          <Computer info={info} />
        </Block>

        <Block title={t('toothAi.downloadTitle')}>
          <p>{t('toothAi.download', { size })}</p>
          <p className="mt-1 text-slate-300">{t('toothAi.privacy')}</p>
        </Block>

        <Block title={t('toothAi.termsTitle')}>
          <p className="text-[13px]">{t('toothAi.terms')}</p>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px]">
            {SOURCES.map(([name, url]) => (
              <button key={url} type="button" className="text-accent underline" onClick={() => openLink(url)}>
                {name}
              </button>
            ))}
          </p>
        </Block>

        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">{t('toothAi.disclaimer')}</p>

        {/* Stays in sight however far the text above is scrolled. */}
        <div className="sticky bottom-0 -mx-5 -mb-5 space-y-2 border-t border-edge bg-panel px-5 py-3 sm:rounded-b-2xl" data-testid="ai-actions">
          {error && (
            <p className="text-red-300" data-testid="ai-dialog-error">
              {t(`toothAi.error.${error}`, { defaultValue: t('toothAi.error.failed') })}
            </p>
          )}
          {download && <Progress label={t(`toothAi.phase.${download.phase}`)} done={download.phase === 'download' ? download.done : 0} total={download.phase === 'download' ? download.total : 0} />}

          <div className="flex flex-wrap justify-end gap-2">
            {download ? (
              <>
                <button type="button" className="btn" onClick={cancel} data-testid="ai-download-cancel">
                  {t('toothAi.stop')}
                </button>
                <button type="button" className="btn-primary" onClick={close}>
                  {t('toothAi.background')}
                </button>
              </>
            ) : info.installed ? (
              <>
                <span className="mr-auto flex items-center gap-1.5 text-emerald-300" data-testid="ai-installed">
                  <Check size={16} /> {t('toothAi.installed', { size: formatBytes(info.installedBytes) })}
                </span>
                <button type="button" className="btn-primary" onClick={close}>
                  {t('common.ok')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" onClick={close}>
                  {t('toothAi.later')}
                </button>
                <button type="button" className="btn-primary" onClick={install} data-testid="ai-download">
                  {t('toothAi.get', { size })}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
