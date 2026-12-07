// Shared pieces of the interface: dialogs, questions, toasts, progress.
//
// Never window.confirm/alert/prompt: in the Tauri desktop app they do not block,
// so a "delete?" would go ahead without an answer.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { X } from 'lucide-react';

export function Modal({ open, onClose, title, children, wide = false }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`safe-bottom flex max-h-[92vh] w-full flex-col rounded-t-2xl border border-edge bg-panel shadow-2xl sm:rounded-2xl ${wide ? 'sm:max-w-3xl' : 'sm:max-w-md'}`}>
        {title && (
          <header className="flex items-center justify-between gap-3 border-b border-edge px-5 py-3">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            {onClose && (
              <button type="button" className="icon-btn" onClick={onClose} aria-label="close">
                <X size={18} />
              </button>
            )}
          </header>
        )}
        <div className="min-h-0 overflow-y-auto">{children}</div>
      </div>
    </div>,
    document.body
  );
}

const useAsk = create(() => ({ ask: null }));

function question(options) {
  return new Promise((resolve) => {
    useAsk.getState().ask?.resolve(null); // a new question replaces an unanswered one
    useAsk.setState({ ask: { ...options, resolve } });
  });
}

/** True only when the person presses the confirm button. */
export const askConfirm = async (message, { confirmLabel, danger = true } = {}) => !!(await question({ kind: 'confirm', message, confirmLabel, danger }));

/** The typed text, or null when cancelled. */
export const askText = (message, { value = '', password = false, confirmLabel } = {}) => question({ kind: 'text', message, value, password, confirmLabel });

function QuestionDialog() {
  const { t } = useTranslation();
  const ask = useAsk((s) => s.ask);
  const [value, setValue] = useState('');
  const cancelRef = useRef(null);
  const inputRef = useRef(null);
  useEffect(() => {
    if (!ask) return;
    setValue(ask.value || '');
    // Enter or Space right away must not delete anything.
    setTimeout(() => (ask.kind === 'text' ? inputRef.current?.select() : cancelRef.current?.focus()), 0);
  }, [ask]);
  const answer = (result) => {
    useAsk.setState({ ask: null });
    ask?.resolve(result);
  };
  if (!ask) return null;
  return (
    <Modal open onClose={() => answer(null)}>
      <form
        className="space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          answer(ask.kind === 'text' ? value : true);
        }}
      >
        <p className="text-sm leading-relaxed text-slate-200">{ask.message}</p>
        {ask.kind === 'text' && <input ref={inputRef} className="field" type={ask.password ? 'password' : 'text'} value={value} onChange={(e) => setValue(e.target.value)} />}
        <div className="flex justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn" onClick={() => answer(null)}>
            {t('common.cancel')}
          </button>
          <button type="submit" className={ask.kind === 'confirm' && ask.danger ? 'btn-danger' : 'btn-primary'}>
            {ask.confirmLabel || t('common.ok')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const useToasts = create(() => ({ list: [] }));
let toastId = 0;

export function toast(message, { duration = 3800, error = false } = {}) {
  const id = ++toastId;
  useToasts.setState((s) => ({ list: [...s.list.slice(-3), { id, message, error }] }));
  setTimeout(() => useToasts.setState((s) => ({ list: s.list.filter((t) => t.id !== id) })), error ? Math.max(duration, 7000) : duration);
}

function Toasts() {
  const list = useToasts((s) => s.list);
  return createPortal(
    <div className="safe-bottom pointer-events-none fixed inset-x-0 bottom-3 z-[1100] flex flex-col items-center gap-2 px-3">
      {list.map((item) => (
        <div key={item.id} role="status" className={`pointer-events-auto max-w-md rounded-xl border px-4 py-2.5 text-sm shadow-xl ${item.error ? 'border-red-500/50 bg-red-950 text-red-100' : 'border-edge bg-raised text-slate-100'}`}>
          {item.message}
        </div>
      ))}
    </div>,
    document.body
  );
}

export function Overlays() {
  return (
    <>
      <QuestionDialog />
      <Toasts />
    </>
  );
}

export function Progress({ label, done, total }) {
  const percent = total ? Math.min(100, Math.round((done / total) * 100)) : null;
  return (
    <div className="w-full">
      <div className="mb-2 flex justify-between gap-3 text-sm text-slate-300">
        <span className="truncate">{label}</span>
        {percent !== null && <span className="tabular-nums">{percent}%</span>}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-raised">
        <div className={`h-full rounded-full bg-accent transition-[width] duration-150 ${percent === null ? 'w-1/3 animate-pulse' : ''}`} style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </div>
  );
}

export function Spinner({ className = '' }) {
  return <div className={`h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-accent ${className}`} />;
}

/** A button that opens a small menu. */
export function Menu({ button, children, align = 'right' }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const anchor = useRef(null);
  const panel = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (!panel.current?.contains(e.target) && !anchor.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', () => setOpen(false), { once: true });
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const toggle = (e) => {
    e.stopPropagation();
    const rect = anchor.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    setPosition({
      ...(below > 260 || below > rect.top ? { top: rect.bottom + 4, maxHeight: below - 12 } : { bottom: window.innerHeight - rect.top + 4, maxHeight: rect.top - 12 }),
      ...(align === 'right' ? { right: Math.max(8, window.innerWidth - rect.right) } : { left: Math.max(8, rect.left) }),
    });
    setOpen((v) => !v);
  };
  return (
    <span ref={anchor} className="inline-flex" onClick={(e) => e.stopPropagation()}>
      {button(toggle, open)}
      {open &&
        createPortal(
          <div ref={panel} role="menu" style={position} className="fixed z-[900] min-w-[190px] overflow-y-auto rounded-xl border border-edge bg-raised py-1 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            {typeof children === 'function' ? children(() => setOpen(false)) : children}
          </div>,
          document.body
        )}
    </span>
  );
}

export function MenuItem({ icon: Icon, children, onClick, danger = false, active = false }) {
  return (
    <button type="button" role="menuitem" className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm hover:bg-white/10 ${danger ? 'text-red-400' : active ? 'text-accent' : 'text-slate-100'}`} onClick={onClick}>
      {Icon && <Icon size={16} className="shrink-0" />}
      <span className="truncate">{children}</span>
    </button>
  );
}
