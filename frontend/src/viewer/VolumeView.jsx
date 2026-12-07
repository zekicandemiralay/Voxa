// The layouts of a volume: four panes, one big pane, or the dental views.
import { useEffect, useState } from 'react';
import useViewer from './viewerStore';
import MprPane from './MprPane';
import Pane3D from './Pane3D';
import PanoView from './PanoView';

const PANES = ['axial', '3d', 'coronal', 'sagittal'];

export default function VolumeView({ meshPaths }) {
  const layout = useViewer((s) => s.layout);
  const seriesId = useViewer((s) => s.seriesId);
  const single = PANES.includes(layout) ? layout : null;
  const wants3d = layout === 'quad' || layout === '3d';
  // Prepared once, the 3D view stays alive while other layouts are on screen.
  const [used3d, setUsed3d] = useState(wants3d);
  useEffect(() => {
    if (wants3d) setUsed3d(true);
  }, [wants3d]);

  const maximize = (pane) => useViewer.getState().set({ layout: useViewer.getState().layout === 'quad' ? pane : 'quad' });

  return (
    <>
      <div className={`grid h-full min-h-0 gap-px bg-edge ${single ? 'grid-cols-1 grid-rows-1' : 'grid-cols-2 grid-rows-2'} ${layout === 'pano' ? 'hidden' : ''}`} data-testid="volume-view">
        {PANES.map((pane) => (
          <div key={pane} className={`min-h-0 min-w-0 bg-black ${single && single !== pane ? 'hidden' : ''}`} onPointerEnter={() => useViewer.getState().set({ hover: pane })} data-pane={pane}>
            {pane === '3d' ? (
              used3d && <Pane3D key={seriesId} showVolume meshPaths={meshPaths} onDouble={() => maximize('3d')} />
            ) : (
              <MprPane plane={pane} onDouble={() => maximize(pane)} />
            )}
          </div>
        ))}
      </div>
      {layout === 'pano' && <PanoView />}
    </>
  );
}
