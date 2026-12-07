// A point on a model that can be dragged over its surface, with a mouse or a finger.
import { useRef } from 'react';

const REACH = 15; // mm around where a drag starts
const SLOP = 3; // pixels of movement before it counts as one

export default function DragHandle({ api, handle }) {
  const drag = useRef(null); // { pointer, from, offset, pick }
  const [x, y] = api.project(handle.point);

  const start = (e) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = api.element.getBoundingClientRect();
    // Where it was taken hold of, so that the point does not jump to the finger.
    drag.current = { pointer: e.pointerId, from: [e.clientX, e.clientY], offset: [e.clientX - rect.left - x, e.clientY - rect.top - y], pick: null };
  };
  const move = (e) => {
    const current = drag.current;
    if (!current || e.pointerId !== current.pointer) return;
    if (!current.pick) {
      if (Math.hypot(e.clientX - current.from[0], e.clientY - current.from[1]) < SLOP) return;
      current.pick = api.pickerNear(handle.path, handle.point, REACH);
    }
    const point = current.pick(e.clientX - current.offset[0], e.clientY - current.offset[1]);
    if (point) handle.onMove(point);
  };
  const finish = (keep) => (e) => {
    const current = drag.current;
    if (!current || e.pointerId !== current.pointer) return;
    drag.current = null;
    handle.onEnd(keep && !!current.pick);
  };

  return (
    <button
      type="button"
      className="absolute h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full active:cursor-grabbing"
      style={{ left: x, top: y }}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish(true)}
      onPointerCancel={finish(false)}
      onLostPointerCapture={finish(true)}
      aria-label={handle.label}
      title={handle.label}
      data-testid={handle.id}
    >
      {/* A ring, so the place being marked stays visible inside it. */}
      <span className="absolute inset-1.5 rounded-full border-2 border-white shadow-[0_0_0_1.5px_#000]" />
      <span className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_1px_#000]" />
    </button>
  );
}
