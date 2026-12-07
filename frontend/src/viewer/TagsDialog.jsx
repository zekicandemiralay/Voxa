// Every DICOM tag of one file, searchable.
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useViewer from './viewerStore';
import useSettings from '../store/settingsStore';
import { Modal, Spinner } from '../components/ui';
import { listTags } from '../core/dicom/parse';
import { getBytes } from '../lib/cases';

// Names for the tags people actually look for.
const NAMES = {
  '0008,0008': 'Image Type', '0008,0016': 'SOP Class UID', '0008,0018': 'SOP Instance UID', '0008,0020': 'Study Date',
  '0008,0021': 'Series Date', '0008,0030': 'Study Time', '0008,0050': 'Accession Number', '0008,0060': 'Modality',
  '0008,0070': 'Manufacturer', '0008,0080': 'Institution Name', '0008,0090': 'Referring Physician', '0008,1030': 'Study Description',
  '0008,103E': 'Series Description', '0008,1090': 'Model Name', '0010,0010': 'Patient Name', '0010,0020': 'Patient ID',
  '0010,0030': 'Patient Birth Date', '0010,0040': 'Patient Sex', '0010,1010': 'Patient Age', '0018,0015': 'Body Part',
  '0018,0050': 'Slice Thickness', '0018,0060': 'KVP', '0018,0088': 'Spacing Between Slices', '0018,1063': 'Frame Time',
  '0018,1151': 'X-Ray Tube Current', '0018,1164': 'Imager Pixel Spacing', '0020,000D': 'Study Instance UID',
  '0020,000E': 'Series Instance UID', '0020,0011': 'Series Number', '0020,0013': 'Instance Number',
  '0020,0032': 'Image Position (Patient)', '0020,0037': 'Image Orientation (Patient)', '0020,0052': 'Frame of Reference UID',
  '0028,0002': 'Samples per Pixel', '0028,0004': 'Photometric Interpretation', '0028,0008': 'Number of Frames',
  '0028,0010': 'Rows', '0028,0011': 'Columns', '0028,0030': 'Pixel Spacing', '0028,0100': 'Bits Allocated',
  '0028,0101': 'Bits Stored', '0028,0103': 'Pixel Representation', '0028,1050': 'Window Center', '0028,1051': 'Window Width',
  '0028,1052': 'Rescale Intercept', '0028,1053': 'Rescale Slope', '7FE0,0010': 'Pixel Data',
};

// Group 0010 is the patient; the others name people or places.
const isPrivate = (tag) => tag.startsWith('(0010,') || ['(0008,0050)', '(0008,0080)', '(0008,0081)', '(0008,0090)', '(0008,1048)', '(0008,1050)', '(0008,1070)'].includes(tag);

export default function TagsDialog({ path, onClose }) {
  const { t } = useTranslation();
  const recordId = useViewer((s) => s.record.id);
  const hide = useSettings((s) => s.hidePatient);
  const [tags, setTags] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let alive = true;
    setTags(null);
    getBytes(recordId, path)
      .then((bytes) => alive && setTags(listTags(bytes)))
      .catch(() => alive && setTags([]));
    return () => {
      alive = false;
    };
  }, [recordId, path]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (tags || [])
      .map((row) => ({ ...row, name: NAMES[row.tag.slice(1, -1)] || '', value: hide && isPrivate(row.tag) && row.value ? '•••' : row.value }))
      .filter((row) => !q || `${row.tag} ${row.name} ${row.value}`.toLowerCase().includes(q));
  }, [tags, query, hide]);

  return (
    <Modal open onClose={onClose} title={t('viewer.tags')} wide>
      <div className="space-y-3 p-4">
        <input className="field" placeholder={t('library.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        {!tags ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : (
          <table className="selectable w-full table-fixed text-xs" data-testid="tags">
            <tbody>
              {shown.map((row) => (
                <tr key={row.tag} className="border-b border-edge/60 align-top">
                  <td className="w-[6.5rem] py-1 pr-2 font-mono text-slate-500">{row.tag}</td>
                  <td className="w-[34%] break-words py-1 pr-2 text-slate-400">{row.name || row.vr}</td>
                  <td className="break-all py-1">{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
