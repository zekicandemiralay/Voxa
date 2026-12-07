// The gestures that create a measurement on a 2D view.
//   distance: drag from end to end, or click one end then the other
//   angle:    click end, corner, end
//   roi:      drag across the area
//   probe:    press to read a value
import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_DRAG = 6;

export const MEASURE_TOOLS = ['distance', 'angle', 'roi', 'probe'];

export function useMeasure(tool, onCommit, resetKey) {
  const draft = useRef(null); // { kind, points: [[u,v]], screen: [x,y] }
  const [, setTick] = useState(0);
  const redraw = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    draft.current = null;
    redraw();
  }, [tool, resetKey, redraw]);

  const handle = useCallback(
    (phase, uv, info) => {
      if (!MEASURE_TOOLS.includes(tool)) return false;
      let d = draft.current;
      if (phase === 'cancel') {
        draft.current = null;
      } else if (tool === 'probe') {
        if (phase === 'down' || (phase === 'move' && d)) draft.current = { kind: 'probe', points: [uv] };
      } else if (tool === 'distance' || tool === 'roi') {
        if (phase === 'down') {
          if (d?.waiting) d.points[1] = uv;
          else draft.current = { kind: tool, points: [uv, uv], start: info.screen };
        } else if ((phase === 'move' || (phase === 'hover' && d?.waiting)) && d) {
          d.points[1] = uv;
        } else if (phase === 'up' && d) {
          const dragged = Math.hypot(info.screen[0] - d.start[0], info.screen[1] - d.start[1]) > MIN_DRAG;
          if (d.waiting || dragged) {
            d.points[1] = uv;
            const a = info.geometry.toScreen(d.points[0]);
            const b = info.geometry.toScreen(d.points[1]);
            draft.current = null;
            if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 2) onCommit(d.kind, d.points);
          } else if (tool === 'distance') {
            d.waiting = true;
          } else {
            draft.current = null;
          }
        }
      } else if (tool === 'angle') {
        // The points already placed, followed by the one still following the pointer.
        if (phase === 'down') {
          if (!d) draft.current = { kind: 'angle', points: [uv] };
          else d.points[d.points.length - 1] = uv;
        } else if ((phase === 'move' || phase === 'hover') && d) {
          d.points[d.points.length - 1] = uv;
        } else if (phase === 'up' && d) {
          d.points[d.points.length - 1] = uv;
          if (d.points.length === 3) {
            draft.current = null;
            onCommit('angle', d.points);
          } else d.points.push(uv);
        }
      }
      d = draft.current;
      if (phase !== 'hover' || d) redraw();
      return true;
    },
    [tool, onCommit, redraw]
  );

  return { draft, handle };
}
