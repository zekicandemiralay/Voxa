// An interactive 2D image: correct proportions in millimetres, zoom, pan, pinch,
// scrolling, window/level dragging, and an overlay drawn in screen pixels.
//
// Image coordinates (u, v) put integer values at pixel centres.
//
// Mouse:  left = current tool, middle or Shift+left = pan, right = window/level,
//         wheel = next slice, Ctrl+wheel = zoom (about the pointer), + and - zoom too,
//         double click = maximise.
// Touch:  one finger = current tool (with "navigate": drag up/down to scroll
//         slices, tap to place the crosshair), two fingers = zoom and pan.
import { useCallback, useEffect, useRef } from 'react';
import useSettings from '../store/settingsStore';
import { wheelFactor, zoomKey } from '../core/navigate';

const TAP_MOVE = 8;
const TAP_MS = 500;
const DOUBLE_MS = 320;
const DOUBLE_MOVE = 24;

export default function SliceCanvas({
  width,
  height,
  sx = 1,
  sy = 1,
  paint,
  paintKey,
  overlay,
  tool = 'navigate',
  onPoint,
  onStep,
  onWindow,
  onDouble,
  resetKey,
  label,
  grab,
}) {
  const holder = useRef(null);
  const canvas = useRef(null);
  const source = useRef(null);
  const view = useRef({ zoom: 1, x: 0, y: 0 });
  const size = useRef({ w: 0, h: 0 });
  const frame = useRef(0);
  const painted = useRef(null);
  const props = useRef({});
  const smoothing = useSettings((s) => s.smoothing);
  props.current = { width, height, sx, sy, paint, paintKey, overlay, tool, onPoint, onStep, onWindow, onDouble, smoothing, grab };

  const geometry = useCallback(() => {
    const { width: iw, height: ih, sx: px, sy: py } = props.current;
    const { w, h } = size.current;
    const fit = Math.min(w / Math.max(1e-6, iw * px), h / Math.max(1e-6, ih * py));
    const scaleX = fit * view.current.zoom * px;
    const scaleY = fit * view.current.zoom * py;
    const left = (w - iw * scaleX) / 2 + view.current.x;
    const top = (h - ih * scaleY) / 2 + view.current.y;
    return {
      w,
      h,
      scaleX,
      scaleY,
      left,
      top,
      toScreen: ([u, v]) => [left + (u + 0.5) * scaleX, top + (v + 0.5) * scaleY],
      toImage: ([x, y]) => [(x - left) / scaleX - 0.5, (y - top) / scaleY - 0.5],
    };
  }, []);

  const draw = useCallback(() => {
    frame.current = 0;
    const el = canvas.current;
    const p = props.current;
    if (!el || !size.current.w || !p.width || !p.height) return;
    if (!source.current) source.current = document.createElement('canvas');
    const offscreen = source.current;
    if (offscreen.width !== p.width || offscreen.height !== p.height) {
      offscreen.width = p.width;
      offscreen.height = p.height;
      painted.current = null;
    }
    if (painted.current !== p.paintKey) {
      p.paint(offscreen.getContext('2d'));
      painted.current = p.paintKey;
    }
    const dpr = window.devicePixelRatio || 1;
    const ctx = el.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size.current.w, size.current.h);
    const g = geometry();
    ctx.imageSmoothingEnabled = p.smoothing;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(offscreen, g.left, g.top, p.width * g.scaleX, p.height * g.scaleY);
    p.overlay?.(ctx, g);
  }, [geometry]);

  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(() => {
    const el = holder.current;
    const resize = () => {
      // While the view is closing React drops the canvas before this stops watching.
      const target = canvas.current;
      if (!target) return;
      const rect = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      size.current = { w: rect.width, h: rect.height };
      target.width = Math.max(1, Math.round(rect.width * dpr));
      target.height = Math.max(1, Math.round(rect.height * dpr));
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [draw]);

  useEffect(() => {
    view.current = { zoom: 1, x: 0, y: 0 };
    schedule();
  }, [resetKey, schedule]);

  // Anything the parent changed shows on the next frame.
  useEffect(schedule);

  const zoomAt = useCallback(
    (factor, [x, y]) => {
      const before = geometry();
      const anchor = before.toImage([x, y]);
      view.current.zoom = Math.min(40, Math.max(0.2, view.current.zoom * factor));
      const after = geometry().toScreen(anchor);
      view.current.x += x - after[0];
      view.current.y += y - after[1];
      schedule();
    },
    [geometry, schedule]
  );

  useEffect(() => {
    const el = canvas.current;
    const pointers = new Map();
    let action = null; // 'point' | 'pan' | 'zoom' | 'window' | 'browse' | 'pinch'
    let start = null;
    let last = null;
    let pinch = null;
    let scrollRest = 0;
    let wheelRest = 0;
    let lastTap = 0;
    let lastTapAt = null;
    let lastAt = null; // where the pointer was last seen on the canvas

    const position = (e) => {
      const rect = el.getBoundingClientRect();
      return [e.clientX - rect.left, e.clientY - rect.top];
    };
    const emit = (phase, at, e) => {
      const g = geometry();
      props.current.onPoint?.(phase, g.toImage(at), { pointerType: e.pointerType, screen: at, geometry: g });
    };

    const down = (e) => {
      if (e.button > 2) return;
      el.setPointerCapture?.(e.pointerId);
      const at = position(e);
      pointers.set(e.pointerId, at);
      if (pointers.size === 2) {
        if (action === 'point') props.current.onPoint?.('cancel', [0, 0], {});
        const [a, b] = [...pointers.values()];
        pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
        action = 'pinch';
        return;
      }
      if (pointers.size > 2) return;
      start = { at, time: performance.now(), moved: false };
      last = at;
      scrollRest = 0;
      const { tool: current, grab: grabbing } = props.current;
      if (e.button === 1 || (e.button === 0 && e.shiftKey && e.pointerType !== 'touch')) action = 'pan';
      else if (e.button === 2) action = 'window';
      else if (current === 'pan') action = 'pan';
      else if (current === 'zoom') action = 'zoom';
      else if (current === 'window') action = 'window';
      else if (current === 'navigate' && e.pointerType === 'touch') {
        // A finger on a draggable handle (arch points) takes it; elsewhere it scrolls.
        action = grabbing?.(geometry().toImage(at), geometry()) ? 'point' : 'browse';
      } else action = 'point';
      if (action === 'point') emit('down', at, e);
    };

    const move = (e) => {
      const at = position(e);
      lastAt = at;
      if (!pointers.has(e.pointerId)) {
        if (e.pointerType === 'mouse') emit('hover', at, e);
        return;
      }
      pointers.set(e.pointerId, at);
      if (action === 'pinch') {
        if (pointers.size < 2) return;
        const [a, b] = [...pointers.values()];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        view.current.x += middle[0] - pinch.middle[0];
        view.current.y += middle[1] - pinch.middle[1];
        if (pinch.distance > 0) zoomAt(distance / pinch.distance, middle);
        pinch = { distance, middle };
        schedule();
        return;
      }
      if (!start) return;
      const dx = at[0] - last[0];
      const dy = at[1] - last[1];
      last = at;
      if (Math.hypot(at[0] - start.at[0], at[1] - start.at[1]) > TAP_MOVE) start.moved = true;
      if (action === 'pan') {
        view.current.x += dx;
        view.current.y += dy;
        schedule();
      } else if (action === 'zoom') {
        zoomAt(Math.exp(-dy * 0.01), start.at);
      } else if (action === 'window') {
        props.current.onWindow?.(dx, dy);
      } else if (action === 'browse') {
        if (!start.moved) return;
        scrollRest += dy;
        const steps = Math.trunc(scrollRest / 6);
        if (steps) {
          scrollRest -= steps * 6;
          props.current.onStep?.(steps);
        }
      } else if (action === 'point') {
        emit('move', at, e);
      }
    };

    const up = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (action === 'pinch') {
        if (!pointers.size) {
          action = null;
          start = null;
        }
        return;
      }
      if (pointers.size || !start) return;
      const at = position(e);
      const tap = !start.moved && performance.now() - start.time < TAP_MS;
      if (action === 'point') emit('up', at, e);
      if (tap && e.button === 0) {
        if (action === 'browse') {
          emit('down', at, e);
          emit('up', at, e);
        }
        // Two taps count as a double only on the same spot: placing the crosshair twice
        // in a row, quickly, at different points must not maximise the view.
        const now = performance.now();
        const together = lastTapAt && Math.hypot(at[0] - lastTapAt[0], at[1] - lastTapAt[1]) < DOUBLE_MOVE;
        if (now - lastTap < DOUBLE_MS && together && (props.current.tool === 'navigate' || props.current.tool === 'window' || props.current.tool === 'pan')) {
          props.current.onDouble?.();
          lastTap = 0;
        } else lastTap = now;
        lastTapAt = at;
      }
      action = null;
      start = null;
    };

    const cancel = (e) => {
      pointers.delete(e.pointerId);
      if (action === 'point') props.current.onPoint?.('cancel', [0, 0], {});
      if (!pointers.size) {
        action = null;
        start = null;
      }
    };

    const wheel = (e) => {
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (e.ctrlKey || e.metaKey || !props.current.onStep) {
        zoomAt(wheelFactor(e), position(e));
        return;
      }
      // A mouse wheel notch is one slice; a trackpad's small movements add up.
      wheelRest += delta;
      const threshold = 40;
      if (Math.abs(delta) >= 80) {
        props.current.onStep(Math.sign(delta) * (e.shiftKey ? 10 : 1));
        wheelRest = 0;
      } else if (Math.abs(wheelRest) >= threshold) {
        props.current.onStep(Math.trunc(wheelRest / threshold));
        wheelRest %= threshold;
      }
    };

    // + and - zoom the picture under the pointer, about the pointer.
    const key = (e) => {
      const factor = zoomKey(e.key);
      if (factor === 1 || e.ctrlKey || e.metaKey || e.altKey || !el.matches(':hover')) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('[role=dialog]')) return;
      zoomAt(factor, lastAt || [el.clientWidth / 2, el.clientHeight / 2]);
    };

    const menu = (e) => e.preventDefault();
    window.addEventListener('keydown', key);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('contextmenu', menu);
    return () => {
      window.removeEventListener('keydown', key);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('contextmenu', menu);
    };
  }, [geometry, schedule, zoomAt]);

  const cursor = tool === 'pan' ? 'grab' : tool === 'zoom' ? 'zoom-in' : tool === 'window' ? 'ns-resize' : 'crosshair';

  return (
    <div ref={holder} className="relative h-full w-full overflow-hidden bg-black">
      <canvas ref={canvas} aria-label={label} className="absolute inset-0 h-full w-full touch-none select-none" style={{ cursor }} />
    </div>
  );
}
