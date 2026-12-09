"""Runs the ToothSeg tooth model on a dental CT and compares it with Voxa's tooth finder.

Everything happens on this computer. The program and the model are downloaded; nothing
about the scan is sent anywhere. The report (results/report.txt) holds numbers only: no
names, no file names, no pictures.

Give it (asked one by one if not on the command line):
  --ct      the folder with the CT's DICOM files
  --teeth   the STL saved by Voxa's tooth finder ("STL kaydet"), edges fitted
  --plain   the same saved with "fit edges to the CT" unticked (optional)
  --scan    a jaw scan placed on the CT, saved with "Hizali STL" (optional, repeatable)

ToothSeg: https://github.com/MIC-DKFZ/ToothSeg (code Apache-2.0, weights CC BY 4.0).
Research software, not a medical device.
"""
import argparse
import ctypes
import gc
import hashlib
import json
import math
import os
import platform
import shutil
import sys
import time
import traceback
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get('VOXA_COMPARE_CACHE') or Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'VoxaCompare')

CODE_COMMIT = 'b29d1017fa124f89645fa56f98649e3f3f43bdb0'
CODE_URL = f'https://github.com/MIC-DKFZ/ToothSeg/archive/{CODE_COMMIT}.zip'
WEIGHTS_URL = 'https://zenodo.org/api/records/14893540/files/ToothSeg.zip/content'
WEIGHTS_MD5 = '5d8dd061cce9529943567aeba3271143'  # as published with the record
WEIGHTS_BYTES = 920_000_000

MODELS = {'numbering': 'Dataset121_ToothFairy2_Teeth', 'instance': 'Dataset123_ToothFairy2fixed_teeth_spacing02_brd3px'}
# The network's classes 1..32 are these teeth.
FDI = [q * 10 + n for q in (1, 2, 3, 4) for n in range(1, 9)]
RESTORATIONS = {1: 'bridge', 2: 'crown', 3: 'implant'}
MARGIN = 10.0  # mm of CT kept around the teeth Voxa found
# ToothSeg was trained on ToothFairy2, whose pictures run from the patient's left to right the
# opposite way to what their files say. Its numbering network tells left from right by this
# direction alone, so it gets the CT with x running to the patient's Right ("RPS"), not DICOM's
# "LPS". Checked on a CT with known numbering: with LPS every tooth came out on the wrong side.
MIRRORED = 'RPS'

report_lines = []


def say(text=''):
    """To the screen and into the report. Never pass file names or paths in."""
    print(text, flush=True)
    report_lines.append(str(text))


def note(text):
    print(f'  ... {text}', flush=True)


# ---- the computer -------------------------------------------------------------------

def memory_gb():
    class Status(ctypes.Structure):
        _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [
            (n, ctypes.c_ulonglong) for n in ('total', 'free', 'page', 'page_free', 'virtual', 'virtual_free', 'extended')]

    if os.name != 'nt':
        return None, None
    status = Status()
    status.length = ctypes.sizeof(Status)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status.total / 2**30, status.free / 2**30


def peak_ram_gb():
    if os.name != 'nt':
        return None
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD)] + [
            (n, ctypes.c_size_t) for n in ('peak_working', 'working', 'a', 'b', 'c', 'd', 'pagefile', 'peak_pagefile')]

    counters = Counters()
    counters.cb = ctypes.sizeof(Counters)
    kernel32 = ctypes.WinDLL('kernel32')
    psapi = ctypes.WinDLL('psapi')
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb)
    return counters.peak_pagefile / 2**30


# ---- downloads ----------------------------------------------------------------------

def download(url, target, size=None):
    if target.exists():
        return
    part = target.with_suffix(target.suffix + '.part')
    with urllib.request.urlopen(url, timeout=60) as response, open(part, 'wb') as out:
        total = int(response.headers.get('Content-Length') or size or 0)
        done, shown = 0, 0.0
        while chunk := response.read(1 << 20):
            out.write(chunk)
            done += len(chunk)
            if time.time() - shown > 2:
                shown = time.time()
                print(f'    {done / 1e6:.0f} MB' + (f' of {total / 1e6:.0f} MB' if total else ''), flush=True)
    part.replace(target)


def md5(path):
    digest = hashlib.md5()
    with open(path, 'rb') as f:
        while chunk := f.read(1 << 22):
            digest.update(chunk)
    return digest.hexdigest()


def fetch_toothseg():
    """ToothSeg's code at a fixed version and its published weights, kept for next time."""
    CACHE.mkdir(parents=True, exist_ok=True)
    code = CACHE / f'ToothSeg-{CODE_COMMIT}'
    if not code.exists():
        note('downloading ToothSeg (program)')
        archive = CACHE / 'toothseg-code.zip'
        download(CODE_URL, archive)
        with zipfile.ZipFile(archive) as z:
            z.extractall(CACHE)
    weights = CACHE / 'weights'
    if not (weights / 'complete').exists():
        archive = CACHE / 'ToothSeg.zip'
        note('downloading ToothSeg (trained model, 920 MB, once)')
        download(WEIGHTS_URL, archive, WEIGHTS_BYTES)
        note('checking the download')
        if md5(archive) != WEIGHTS_MD5:
            archive.unlink()
            raise RuntimeError('the downloaded model is not the published file; run again to download it anew')
        note('unpacking')
        unpack_models(archive, weights)
        (weights / 'complete').write_text('ok')
    return code, weights


def unpack_models(archive, weights):
    """Only what running needs, into short folders: the archive's own folder names are
    long enough to pass Windows' limit on the length of a path."""
    with zipfile.ZipFile(archive) as z:
        for key, dataset in MODELS.items():
            names = [n for n in z.namelist() if dataset in n.split('/')
                     and n.split('/')[-1] in ('plans.json', 'dataset.json', 'checkpoint_final.pth')]
            if len(names) < 3:
                raise RuntimeError(f'the download has no model for {dataset}')
            for name in names:
                parts = name.split('/')
                target = weights / key / (Path(parts[-2], parts[-1]) if parts[-1].endswith('.pth') else parts[-1])
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(name) as source, open(target, 'wb') as out:
                    shutil.copyfileobj(source, out, 1 << 22)


def model_folder(weights, key):
    """A model's folder and the folds in it that hold a checkpoint."""
    folder = weights / key
    folds = [p.name[len('fold_'):] for p in sorted(folder.glob('fold_*')) if (p / 'checkpoint_final.pth').exists()]
    if not folds:
        raise RuntimeError(f'no checkpoint for the {key} model; delete the VoxaCompare folder and run again')
    return folder, tuple(f if f == 'all' else int(f) for f in folds)


# ---- reading --------------------------------------------------------------------------

def read_ct(folder):
    """The largest DICOM image series below the folder, as a SimpleITK image."""
    import SimpleITK as sitk

    sitk.ProcessObject.SetGlobalWarningDisplay(False)
    best = []
    for root, _, files in os.walk(folder):
        if not files:
            continue
        for series in sitk.ImageSeriesReader.GetGDCMSeriesIDs(root):
            names = sitk.ImageSeriesReader.GetGDCMSeriesFileNames(root, series)
            if len(names) > len(best):
                best = names
    if len(best) > 1:
        reader = sitk.ImageSeriesReader()
        reader.SetFileNames(best)
        image = reader.Execute()
    elif best:
        image = sitk.ReadImage(best[0])  # all slices in one file
    else:
        raise RuntimeError('no DICOM series was found in the CT folder')
    if image.GetDimension() != 3 or min(image.GetSize()) < 32:
        raise RuntimeError('the largest series in that folder is not a 3D scan')
    return image


def read_stl(path):
    """Triangles (n, 3, 3), the number in each triangle's spare bytes, and the header."""
    import numpy as np

    data = Path(path).read_bytes()
    count = int.from_bytes(data[80:84], 'little') if len(data) >= 84 else -1
    if 84 + 50 * count != len(data):
        raise RuntimeError('an STL file is not a binary STL as Voxa saves it')
    records = np.frombuffer(data, dtype=np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('mark', '<u2')]), count=count, offset=84)
    return records['v'].astype(np.float64), records['mark'].copy(), data[:80].split(b'\0')[0].decode('latin1')


def voxa_teeth(path):
    triangles, marks, title = read_stl(path)
    teeth = {int(m): triangles[marks == m] for m in sorted(set(marks.tolist())) if m in FDI}
    if not teeth:
        raise RuntimeError('the teeth STL has no tooth numbers in it: save it again with Voxa 1.6.0 or newer')
    others = sorted(RESTORATIONS[m] for m in set(marks.tolist()) if m in RESTORATIONS)
    return teeth, others, title


def write_stl(path, teeth):
    """teeth: (number, triangles) pairs."""
    import numpy as np

    total = sum(len(t) for _, t in teeth)
    records = np.zeros(total, dtype=np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('mark', '<u2')]))
    at = 0
    for fdi, triangles in teeth:
        records['v'][at:at + len(triangles)] = triangles
        records['mark'][at:at + len(triangles)] = fdi
        at += len(triangles)
    path.write_bytes(b'ToothSeg teeth'.ljust(80, b'\0') + total.to_bytes(4, 'little') + records.tobytes())


# ---- the CT for the model -------------------------------------------------------------

def crop_around(image, teeth, margin=MARGIN):
    """The part of the CT around the given teeth. Coordinates stay those of the patient."""
    import numpy as np

    points = np.concatenate([t.reshape(-1, 3) for t in teeth.values()])
    low, high = points.min(0) - margin, points.max(0) + margin
    corners = [(x, y, z) for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]
    index = np.array([image.TransformPhysicalPointToContinuousIndex([float(v) for v in c]) for c in corners])
    size = np.array(image.GetSize())
    start = np.clip(np.floor(index.min(0)).astype(int), 0, size - 1)
    stop = np.clip(np.ceil(index.max(0)).astype(int) + 1, 1, size)
    if np.any(stop - start < 32):
        raise RuntimeError('the teeth file does not lie inside this CT: are both from the same case?')
    return image[int(start[0]):int(stop[0]), int(start[1]):int(stop[1]), int(start[2]):int(stop[2])]


def densities(image, teeth, step=0.4):
    """CT values just inside and just outside the given surfaces. Teeth are denser than what
    surrounds them, so this shows that the surfaces lie where this program reads the CT."""
    import numpy as np
    import SimpleITK as sitk
    from scipy import ndimage

    triangles = np.concatenate(list(teeth.values()))
    triangles = triangles[:: max(1, len(triangles) // 20000)]
    normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    centres = triangles.mean(1)
    array = sitk.GetArrayViewFromImage(image)
    inside, outside = (ndimage.map_coordinates(array, array_index(image, centres + side * step * normals).T,
                                               output=np.float32, order=1, mode='nearest') for side in (-1, 1))
    return float(np.median(inside)), float(np.median(outside))


def resample(image, spacing):
    import SimpleITK as sitk

    size = [max(1, int(round(n * s / spacing))) for n, s in zip(image.GetSize(), image.GetSpacing())]
    if size == list(image.GetSize()) and all(abs(s - spacing) < 1e-4 for s in image.GetSpacing()):
        return sitk.Cast(image, sitk.sitkFloat32)
    return sitk.Resample(sitk.Cast(image, sitk.sitkFloat32), size, sitk.Transform(), sitk.sitkLinear,
                         image.GetOrigin(), [spacing] * 3, image.GetDirection(), -1000.0, sitk.sitkFloat32)


def physical(image, indices_zyx):
    """Patient coordinates (mm, DICOM) of array positions given as (z, y, x)."""
    import numpy as np

    direction = np.array(image.GetDirection()).reshape(3, 3)
    xyz = np.asarray(indices_zyx, dtype=np.float64)[:, ::-1] * np.array(image.GetSpacing())
    return np.array(image.GetOrigin()) + xyz @ direction.T


def array_index(image, points):
    """The reverse: array positions (z, y, x), fractional, of patient coordinates."""
    import numpy as np

    direction = np.array(image.GetDirection()).reshape(3, 3)
    xyz = (points - np.array(image.GetOrigin())) @ np.linalg.inv(direction).T / np.array(image.GetSpacing())
    return xyz[:, ::-1]


# ---- running the networks -------------------------------------------------------------

def ladder(torch, device, forced_patch, processor):
    """What to try, in order: (device, block edge or None for the trained size, results kept on card)."""
    cpu = torch.device('cpu')
    if forced_patch:
        return [(cpu if processor == 'only' else device, forced_patch, False)]
    if device.type == 'cpu' or processor == 'only':
        return [(cpu, None, False)]
    steps = [(device, None, True), (device, None, False)]
    # The processor, with enough memory, can still run a network at the size it was trained
    # with. Worth it where there are only a few blocks to run.
    if processor == 'if-needed':
        steps.append((cpu, None, False))
    return steps + [(device, 192, False), (device, 160, False), (device, 128, False)]


def predict(torch, folder, folds, image, probabilities, device, forced_patch, mirror, processor=None):
    """One network over one image. Smaller blocks are tried when memory runs out."""
    import numpy as np
    import SimpleITK as sitk
    from nnunetv2.inference.predict_from_raw_data import nnUNetPredictor

    array = sitk.GetArrayFromImage(image)[None].astype(np.float32)
    spacing = list(image.GetSpacing())[::-1]
    tried = []
    for where, block, on_card in ladder(torch, device, forced_patch, processor):
        on_card = on_card and where.type == 'cuda'
        predictor = nnUNetPredictor(tile_step_size=0.5, use_gaussian=True, use_mirroring=mirror,
                                    perform_everything_on_device=on_card,
                                    device=where, verbose=False, verbose_preprocessing=False, allow_tqdm=True)
        predictor.initialize_from_trained_model_folder(str(folder), use_folds=folds, checkpoint_name='checkpoint_final.pth')
        config = predictor.configuration_manager
        trained = list(config.patch_size)
        # A block must be a multiple of how far the network shrinks it.
        step = [math.prod(int(s[a]) for s in config.pool_op_kernel_sizes) for a in range(3)]
        # No block need be larger than the picture itself.
        whole = [min(t, math.ceil(n / d) * d) for t, n, d in zip(trained, array.shape[1:], step)]
        used = whole if block is None else [min(w, max(d, block // d * d)) for w, d in zip(whole, step)]
        if (where.type, used, on_card) in tried:
            continue
        tried.append((where.type, used, on_card))
        if where.type == 'cpu' and device.type == 'cuda' and processor == 'if-needed':
            # Measured: about 1.1 GB for every million voxels of a block, besides the rest.
            needed = 1.15 * math.prod(used) / 1e6 + 5
            free = memory_gb()[1] or 0
            if free < needed:
                note(f'the processor would need about {needed:.0f} GB of free memory ({free:.0f} GB free): not tried')
                continue
        config.configuration['patch_size'] = used
        if where.type == 'cuda':
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()
        elif device.type == 'cuda':
            note('running this network on the processor, at its trained size; this takes a while')
        started = time.time()
        try:
            result = predictor.predict_single_npy_array(array, {'spacing': spacing}, None, None, probabilities)
        except (RuntimeError, MemoryError) as error:  # only running out of memory is retried
            message = str(error).lower()
            if not (isinstance(error, MemoryError) or 'out of memory' in message or 'not enough memory' in message):
                raise
        else:
            info = {
                'seconds': time.time() - started,
                'patch': used,
                'trained_patch': trained,
                'cut': used != whole,
                'on': where.type,
                'peak_card_gb': torch.cuda.max_memory_reserved() / 2**30 if where.type == 'cuda' else None,
                'mirrored': mirror,
            }
            return result, info
        # Outside the except block, so that the failed run's memory is really let go.
        note(f'not enough memory with blocks of {" x ".join(map(str, used))}; trying another way')
        predictor = None
        gc.collect()
        if device.type == 'cuda':
            torch.cuda.empty_cache()
    raise RuntimeError('there is too little free memory even for the smallest blocks')


def toothseg(torch, code, weights, crop, device, args):
    """ToothSeg's whole pipeline: numbering network, instance network, self-correction."""
    import numpy as np
    from acvl_utils.instance_segmentation.instance_as_semantic_seg import (convert_semantic_to_instanceseg,
                                                                          postprocess_instance_segmentation)
    from scipy import ndimage
    from scipy.stats import multivariate_normal

    runs = {}
    note('numbering network (which tooth is where), at 0.3 mm')
    coarse = resample(crop, 0.3)
    folder, folds = model_folder(weights, 'numbering')
    (_, probabilities), runs['numbering'] = predict(torch, folder, folds, coarse, True, device, args.numbering_patch or args.patch,
                                                    not args.no_mirroring, 'only' if args.numbering_on_processor else 'if-needed')
    probabilities = probabilities.astype(np.float16)
    gc.collect()

    note('instance network (the shape of each tooth), at 0.2 mm')
    fine = resample(crop, 0.2)
    folder, folds = model_folder(weights, 'instance')
    segmentation, runs['instance'] = predict(torch, folder, folds, fine, False, device, args.patch, not args.no_mirroring)

    note('separating the teeth and checking their numbers')
    spacing = np.array([0.2, 0.2, 0.2])
    instances = convert_semantic_to_instanceseg(np.asarray(segmentation).astype(np.uint8), spacing, 16, 0)
    sizes = np.bincount(instances.ravel())
    small = np.nonzero(sizes * np.prod(spacing) < 16)[0]
    instances[np.isin(instances, small)] = 0
    instances = postprocess_instance_segmentation(instances)

    # ToothSeg's own numbering functions, from its published code.
    sys.path.insert(0, str(code))
    from toothseg.toothseg.postprocess_predictions.assign_mincost_tooth_labels import (
        determine_sequence, determine_transition_probabilities, dynamic_programming)

    pairs = json.loads((code / 'toothseg' / 'datasets' / 'toothfairy2' / 'fdi_pair_distrs.json').read_text())
    normals = [[None if i // 16 != j // 16 else multivariate_normal(mean=pairs['means'][i][j][:2], cov=np.array(pairs['covs'][i][j])[:2, :2])
                for j in range(32)] for i in range(32)]

    # As in their prepare_instances, with the numbering network read where each voxel lies.
    pieces, centroids, distributions = [], [], []
    splits = 0
    for label, box in enumerate(ndimage.find_objects(instances), 1):
        if box is None:
            continue
        voxels = np.stack(np.nonzero(instances[box] == label), 1) + [s.start for s in box]
        points = physical(fine, voxels)
        where = array_index(coarse, points).T
        values = np.stack([ndimage.map_coordinates(probabilities[c].astype(np.float32), where, order=1, mode='nearest')
                           for c in range(probabilities.shape[0])])
        values[values == 0] = 1e-6
        best = values.argmax(0)
        scores = np.zeros(33)
        for c in np.nonzero(values.mean(1) >= 0.1)[0]:
            if np.any(best == c):
                scores[c] = values[c, best == c].mean()
        if (scores[1:] >= 0.95).sum() <= 1:
            split = np.zeros(len(voxels), dtype=int)
        else:
            splits += 1
            classes = np.nonzero(scores[1:] >= 0.95)[0] + 1
            split = values[classes].argmax(0)
        for s in np.unique(split):
            chosen = split == s
            centre = points[chosen].mean(0)
            pieces.append(voxels[chosen])
            # In the frame of their table of tooth positions x runs to the patient's LEFT
            # (see MIRRORED) and y to the front.
            centroids.append(centre * [1, -1, 1])
            distributions.append(values[:, chosen].mean(1))
    if not pieces:
        return [], fine, runs, {'split': 0, 'dropped': 0, 'renumbered': 0, 'twice': []}
    centroids, distributions = np.array(centroids), np.array(distributions, dtype=np.float64)

    keep = distributions[:, 0] < 0.95
    numbers = np.zeros(len(pieces), dtype=int)
    renumbered = 0
    lower = distributions[:, 17:].sum(1) > distributions[:, 1:17].sum(1)
    for is_lower in (False, True):
        arch = np.nonzero(keep & (lower == is_lower))[0]
        if not len(arch):
            continue
        own = distributions[arch][:, 17:] if is_lower else distributions[arch][:, 1:17]
        own = own / own.sum(1, keepdims=True)
        if len(arch) == 1:
            numbers[arch[0]] = own[0].argmax() + 16 * is_lower + 1
            continue
        order, _ = determine_sequence(centroids[arch])
        transitions = determine_transition_probabilities(normals, centroids[arch], is_lower, order)
        path, _ = dynamic_programming(own, order, transitions)
        renumbered += int((own[order].argmax(1) != path).sum())
        numbers[arch[order]] = path + 16 * is_lower + 1

    # One entry per tooth found: two that got the same number stay two.
    found = sorted(((FDI[number - 1], piece) for piece, number in zip(pieces, numbers) if number), key=lambda f: f[0])
    teeth = [(fdi, voxels, surface_of(fine, voxels)) for fdi, voxels in found]
    checks = {'split': splits, 'dropped': int((~keep).sum()), 'renumbered': renumbered,
              'twice': sorted(FDI[n - 1] for n in set(numbers[numbers > 0].tolist()) if (numbers == n).sum() > 1)}
    return teeth, fine, runs, checks


# ---- surfaces ---------------------------------------------------------------------------

def taubin(vertices, faces, passes):
    import numpy as np
    from scipy.sparse import coo_matrix

    edges = np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    both = np.concatenate([edges, edges[:, ::-1]])
    n = len(vertices)
    near = coo_matrix((np.ones(len(both)), (both[:, 0], both[:, 1])), shape=(n, n)).tocsr()
    degree = np.asarray(near.sum(1)).ravel()
    degree[degree == 0] = 1
    for i in range(passes * 2):
        vertices = vertices + (-0.52 if i % 2 else 0.5) * (near @ vertices / degree[:, None] - vertices)
    return vertices


def surface_of(image, voxels):
    """The surface of a set of voxels as triangles in patient coordinates, normals outward."""
    import numpy as np
    from skimage.measure import marching_cubes

    low = voxels.min(0) - 2
    grid = np.zeros(voxels.max(0) - low + 3, dtype=np.float32)
    grid[tuple((voxels - low).T)] = 1
    vertices, faces, _, _ = marching_cubes(grid, 0.5)
    vertices = physical(image, taubin(vertices, faces, 10) + low)
    triangles = vertices[faces]
    if signed_volume(triangles) < 0:
        triangles = triangles[:, ::-1]
    return triangles


def signed_volume(triangles):
    import numpy as np

    centre = triangles.reshape(-1, 3).mean(0)
    a, b, c = (triangles[:, i] - centre for i in range(3))
    return float(np.einsum('ij,ij->i', a, np.cross(b, c)).sum() / 6)


class Surface:
    """Answers "how far is this point from the surface, and on which side"."""

    def __init__(self, triangles):
        import numpy as np
        from scipy.spatial import cKDTree

        if signed_volume(triangles) < 0:
            triangles = triangles[:, ::-1]
        self.triangles = triangles
        normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
        self.normals = normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        self.tree = cKDTree(triangles.mean(1))
        self.low = triangles.reshape(-1, 3).min(0)
        self.high = triangles.reshape(-1, 3).max(0)

    def closest(self, points, k=16):
        """(signed distance: + outside, closest point, normal there) for every point."""
        import numpy as np

        k = min(k, len(self.triangles))
        distance = np.empty(len(points))
        nearest = np.empty((len(points), 3))
        normal = np.empty((len(points), 3))
        for start in range(0, len(points), 20000):
            p = points[start:start + 20000]
            _, ids = self.tree.query(p, k=k)
            ids = ids.reshape(len(p), k)
            q = closest_on_triangles(p[:, None, :], self.triangles[ids])
            squared = ((p[:, None, :] - q) ** 2).sum(2)
            pick = squared.argmin(1)
            rows = np.arange(len(p))
            n = self.normals[ids[rows, pick]]
            offset = p - q[rows, pick]
            side = np.where(np.einsum('ij,ij->i', offset, n) < 0, -1.0, 1.0)
            distance[start:start + len(p)] = side * np.sqrt(squared[rows, pick])
            nearest[start:start + len(p)] = q[rows, pick]
            normal[start:start + len(p)] = n
        return distance, nearest, normal


def closest_on_triangles(p, triangles):
    """Ericson, Real-Time Collision Detection, for many points and triangles at once."""
    import numpy as np

    a, b, c = triangles[..., 0, :], triangles[..., 1, :], triangles[..., 2, :]
    ab, ac = b - a, c - a
    ap, bp, cp = p - a, p - b, p - c
    d1, d2 = (ab * ap).sum(-1), (ac * ap).sum(-1)
    d3, d4 = (ab * bp).sum(-1), (ac * bp).sum(-1)
    d5, d6 = (ab * cp).sum(-1), (ac * cp).sum(-1)
    va, vb, vc = d3 * d6 - d5 * d4, d5 * d2 - d1 * d6, d1 * d4 - d3 * d2

    def ratio(x, y):
        return x / np.where(np.abs(y) < 1e-20, 1e-20, y)

    whole = va + vb + vc
    out = a + ab * ratio(vb, whole)[..., None] + ac * ratio(vc, whole)[..., None]  # inside the face
    # Later rules override earlier ones: edges first, then corners.
    on_bc = (va <= 0) & (d4 - d3 >= 0) & (d5 - d6 >= 0)
    out = np.where(on_bc[..., None], b + (c - b) * ratio(d4 - d3, (d4 - d3) + (d5 - d6))[..., None], out)
    on_ac = (vb <= 0) & (d2 >= 0) & (d6 <= 0)
    out = np.where(on_ac[..., None], a + ac * ratio(d2, d2 - d6)[..., None], out)
    on_ab = (vc <= 0) & (d1 >= 0) & (d3 <= 0)
    out = np.where(on_ab[..., None], a + ab * ratio(d1, d1 - d3)[..., None], out)
    out = np.where(((d6 >= 0) & (d5 <= d6))[..., None], c, out)
    out = np.where(((d3 >= 0) & (d4 <= d3))[..., None], b, out)
    out = np.where(((d1 <= 0) & (d2 <= 0))[..., None], a, out)
    return out


def corners(triangles, limit=6000):
    import numpy as np

    points = np.unique(triangles.reshape(-1, 3).round(4), axis=0)
    if len(points) > limit:
        points = points[np.random.default_rng(1).choice(len(points), limit, replace=False)]
    return points


# ---- comparing ----------------------------------------------------------------------------

def compare_teeth(ours, theirs, fine):
    """Per tooth of ToothSeg: which of ours lies there, how much they overlap, how far apart."""
    import numpy as np

    surfaces = {fdi: Surface(t) for fdi, t in ours.items()}
    voxel = 0.2**3
    rows, matched = [], set()
    for fdi, voxels, triangles in theirs:
        points = physical(fine, voxels)
        sample = points[::max(1, len(points) // 8000)]
        low, high = points.min(0), points.max(0)
        best, share = None, 0.0
        for other, surface in surfaces.items():
            if np.any(surface.low > high) or np.any(surface.high < low):
                continue
            inside = float((surface.closest(sample)[0] < 0).mean())
            if inside > share:
                best, share = other, inside
        volume = len(points) * voxel
        if best is None or share < 0.1:
            rows.append((fdi, None, None, None, None, volume, None))
            continue
        matched.add(best)
        mine = abs(signed_volume(ours[best]))
        dice = 2 * share * volume / (volume + mine)
        gaps = np.abs(np.concatenate([surfaces[best].closest(corners(triangles))[0], Surface(triangles).closest(corners(ours[best]))[0]]))
        rows.append((fdi, best, dice, float(np.median(gaps)), float(np.percentile(gaps, 95)), volume, mine))
    return rows, sorted(set(ours) - matched)


def rigid(points, targets, normals):
    """The small movement that brings points onto the planes through targets."""
    import numpy as np

    centre = points.mean(0)
    rows = np.concatenate([np.cross(points - centre, normals), normals], 1)
    want = np.einsum('ij,ij->i', targets - points, normals)
    x = np.linalg.solve(rows.T @ rows + 1e-6 * np.eye(6), rows.T @ want)
    angle = np.linalg.norm(x[:3])
    turn = np.eye(3)
    if angle > 1e-12:
        u = x[:3] / angle
        k = np.array([[0, -u[2], u[1]], [u[2], 0, -u[0]], [-u[1], u[0], 0]])
        turn = np.eye(3) + np.sin(angle) * k + (1 - np.cos(angle)) * k @ k
    return (points - centre) @ turn.T + centre + x[3:], float(np.linalg.norm(x))


def refit(points, surface):
    import numpy as np

    for _ in range(40):
        distance, nearest, normal = surface.closest(points)
        order = np.argsort(np.abs(distance))
        used = order[: max(10, int(0.75 * len(order)))]
        used = used[np.abs(distance[used]) < 1.0]
        if len(used) < 50:
            break
        centre = points[used].mean(0)
        moved, size = rigid(points[used], nearest[used], normal[used])
        # the same movement for all points
        a, b = points[used] - centre, moved - moved.mean(0)
        u, _, vt = np.linalg.svd(a.T @ b)
        turn = (u @ vt).T
        if np.linalg.det(turn) < 0:
            u[:, -1] *= -1
            turn = (u @ vt).T
        points = (points - centre) @ turn.T + moved.mean(0)
        if size < 1e-4:
            break
    return points


def figures(distance):
    import numpy as np

    size = np.abs(distance)
    return (f'within 0.25 mm {100 * (size <= 0.25).mean():5.1f} %  typical {np.median(size):.3f}  90% under {np.percentile(size, 90):.3f}'
            f'  offset {np.median(distance):+.3f}  beyond 1 mm {100 * (size > 1).mean():4.1f} %')


def compare_scan(scan, sets, locate):
    """A placed jaw scan against each set of teeth, over the biting ends of the crowns."""
    import numpy as np

    points = corners(scan, 25000)
    best = None
    for jaw, wanted in (('upper', lambda f: f < 30), ('lower', lambda f: f > 30)):
        own = {fdi: t for fdi, t in locate.items() if wanted(fdi)}
        if not own:
            continue
        # The biting 4 mm of each of Voxa's teeth: upper teeth bite downwards.
        chosen = np.zeros(len(points), dtype=bool)
        for fdi, triangles in own.items():
            z = triangles[..., 2]
            tip = z.min() if jaw == 'upper' else z.max()
            low, high = triangles.reshape(-1, 3).min(0) - 1.5, triangles.reshape(-1, 3).max(0) + 1.5
            chosen |= np.all((points >= low) & (points <= high), 1) & (np.abs(points[:, 2] - tip) <= 4)
        # With the teeth in bite both rows are near: the scan's own jaw is the one it lies on.
        lying = 0
        if chosen.any():
            lying = int((np.abs(Surface(np.concatenate(list(own.values()))).closest(points[chosen])[0]) <= 0.4).sum())
        if best is None or lying > best[3]:
            best = (jaw, wanted, chosen, lying)
    if best is None or best[3] < 200:
        say('  the scan does not lie on the teeth (was it saved with "Hizali STL"?)')
        return
    jaw, wanted, chosen, _ = best
    surfaces = {name: Surface(np.concatenate([t for fdi, t in teeth.items() if wanted(fdi)]))
                for name, teeth in sets.items() if any(wanted(f) for f in teeth)}
    candidates = points[chosen]
    # Only places near a tooth in at least one set: elsewhere is gum.
    near = np.zeros(len(candidates), dtype=bool)
    for surface in surfaces.values():
        near |= np.abs(surface.closest(candidates)[0]) <= 1.0
    candidates = candidates[near]
    if len(candidates) > 8000:
        candidates = candidates[np.random.default_rng(2).choice(len(candidates), 8000, replace=False)]
    say(f'  {jaw} jaw, {len(candidates)} points on the biting 4 mm of the crowns')
    say('  as Voxa placed the scan:')
    for name, surface in surfaces.items():
        say(f'    {name:<14} {figures(surface.closest(candidates)[0])}')
    say('  with the scan nudged to suit each set best (judges shape alone):')
    for name, surface in surfaces.items():
        say(f'    {name:<14} {figures(surface.closest(refit(candidates, surface))[0])}')


# ---- the whole thing ------------------------------------------------------------------------

def ask(question, optional=False):
    while True:
        answer = input(f'\n{question}\n> ').strip().strip('"').strip()
        if not answer and optional:
            return None
        if answer and Path(answer).exists():
            return answer
        print('Not found. Drag the file or folder into this window and press Enter.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--ct')
    parser.add_argument('--teeth')
    parser.add_argument('--plain')
    parser.add_argument('--scan', action='append', default=[])
    parser.add_argument('--out', default=str(HERE / 'results'))
    parser.add_argument('--device', choices=['cuda', 'cpu'])
    parser.add_argument('--patch', type=int, help='for testing: block size instead of the trained one')
    parser.add_argument('--numbering-patch', type=int, help='for testing: the same, for the numbering network only')
    parser.add_argument('--numbering-on-processor', action='store_true', help='run the numbering network without the card')
    parser.add_argument('--no-mirroring', action='store_true', help='faster, a little less accurate')
    args = parser.parse_args()
    if not args.ct:
        args.ct = ask('1/4  The folder with the CT (DICOM) files:')
        args.teeth = ask('2/4  The teeth STL saved by Voxa ("STL kaydet"), with edges fitted:')
        args.plain = ask('3/4  The same saved with "Kenarlari BT\'ye oturt" unticked (Enter to skip):', True)
        while scan := ask('4/4  A jaw scan saved with "Hizali STL" (Enter when there are no more):', True):
            args.scan.append(scan)
    elif not args.teeth:
        parser.error('--teeth is needed')

    os.environ.setdefault('nnUNet_compile', 'F')
    for name in ('nnUNet_raw', 'nnUNet_preprocessed', 'nnUNet_results'):
        os.environ.setdefault(name, str(CACHE / name))
    import numpy as np
    import SimpleITK as sitk
    import torch

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    started = time.time()
    device = torch.device(args.device or ('cuda' if torch.cuda.is_available() else 'cpu'))

    say('Voxa model comparison report (numbers only, no names)')
    say()
    total, free = memory_gb()
    say(f'computer: {platform.system()} {platform.release()}; {os.cpu_count()} threads; RAM {total or 0:.0f} GB ({free or 0:.0f} GB free)')
    if device.type == 'cuda':
        properties = torch.cuda.get_device_properties(0)
        available, total_card = torch.cuda.mem_get_info()
        say(f'graphics: {properties.name}; {total_card / 2**30:.1f} GB ({available / 2**30:.1f} GB free)')
        # Fail with an error, and use smaller blocks, rather than let Windows spill into
        # ordinary memory and crawl. Some room is left for the driver's own use.
        torch.cuda.set_per_process_memory_fraction(min(0.97, max(0.1, (available - 0.4 * 2**30) / total_card)))
    else:
        say('graphics: none used (this will be very slow)')
    say(f'software: Python {platform.python_version()}, torch {torch.__version__}')

    try:
        ours, restorations, title = voxa_teeth(args.teeth)
        sets = {'Voxa fitted' if 'fitted' in title else 'Voxa as drawn': ours}
        if args.plain:
            plain, _, plain_title = voxa_teeth(args.plain)
            name = 'Voxa fitted' if 'fitted' in plain_title else 'Voxa as drawn'
            if name in sets:
                say(f'note: both Voxa files say "{name}"; the second one is left out')
            else:
                sets[name] = plain

        code, weights = fetch_toothseg()
        note('reading the CT')
        image = read_ct(args.ct)
        values = sitk.GetArrayViewFromImage(image)[::4, ::4, ::4]
        say()
        say(f'CT: {" x ".join(map(str, image.GetSize()))} voxels of {" x ".join(f"{s:.2f}" for s in image.GetSpacing())} mm; '
            f'values 1%/50%/99%: {" / ".join(f"{v:.0f}" for v in np.percentile(values, [1, 50, 99]))}')
        crop = crop_around(image, ours)
        inside, outside = densities(image, ours)
        say(f'check of position: CT value just inside Voxa\'s teeth {inside:.0f}, just outside {outside:.0f}'
            + ('' if inside > outside else '  WARNING: the teeth file does not seem to fit this CT'))
        say(f'part given to ToothSeg: {" x ".join(f"{n * s:.0f}" for n, s in zip(crop.GetSize(), crop.GetSpacing()))} mm')
        crop = sitk.DICOMOrient(crop, MIRRORED)

        theirs, fine, runs, checks = toothseg(torch, code, weights, crop, device, args)
        say()
        say('ToothSeg run:')
        for name, info in runs.items():
            card = f', card memory peak {info["peak_card_gb"]:.1f} GB' if info['peak_card_gb'] else ''
            on = 'graphics card' if info['on'] == 'cuda' else 'processor'
            smaller = f' (SMALLER than trained {info["trained_patch"][0]})' if info['cut'] else ''
            block = ' x '.join(map(str, info['patch']))
            say(f'  {name:<10} {info["seconds"]:6.0f} s on the {on}, blocks of {block}{smaller}{card}, mirroring {"on" if info["mirrored"] else "off"}')
        say(f'  self-correction: {checks["split"]} merged teeth split, {checks["dropped"]} false ones dropped, {checks["renumbered"]} renumbered'
            + (f'; numbers used twice: {checks["twice"]}' if checks['twice'] else ''))
        say(f'  peak memory of this program: {peak_ram_gb() or 0:.1f} GB')

        if theirs:
            write_stl(out / 'toothseg-teeth.stl', [(fdi, triangles) for fdi, _, triangles in theirs])
        say()
        say('teeth found:')
        say(f'  Voxa     {len(ours):2d}: {" ".join(map(str, sorted(ours)))}' + (f'  (+ {", ".join(restorations)})' if restorations else ''))
        say(f'  ToothSeg {len(theirs):2d}: {" ".join(str(t[0]) for t in theirs)}')

        first = next(iter(sets))
        # Which of Voxa's teeth each of ToothSeg's lies on, to compare with the scan whatever their numbers.
        lies_on = []
        if theirs:
            note('comparing tooth by tooth')
            for name, teeth in sets.items():
                rows, unmatched = compare_teeth(teeth, theirs, fine)
                if name == first:
                    lies_on = [r[1] for r in rows]
                paired = [r for r in rows if r[1] is not None]
                say()
                say(f'{name} against ToothSeg:')
                say(f'  same number: {sum(r[0] == r[1] for r in paired)} of {len(paired)} teeth found by both')
                different = [f'ToothSeg {r[0]} = Voxa {r[1]}' for r in paired if r[0] != r[1]]
                if different:
                    say(f'  different numbers: {"; ".join(different)}')
                only = [str(r[0]) for r in rows if r[1] is None]
                say(f'  only ToothSeg: {" ".join(only) or "-"};  only Voxa: {" ".join(map(str, unmatched)) or "-"}')
                say('  tooth  overlap(Dice)  surfaces apart: typical  95%   volume ToothSeg / Voxa mm3')
                for fdi, other, dice, typical, far, volume, mine in rows:
                    if other is None:
                        continue
                    say(f'   {fdi}        {dice:.3f}                  {typical:.3f}  {far:.3f}        {volume:5.0f} / {mine:5.0f}')
                if paired:
                    say(f'  all:    {np.mean([r[2] for r in paired]):.3f}                  {np.median([r[3] for r in paired]):.3f}  {np.median([r[4] for r in paired]):.3f}')

        if args.scan:
            every = dict(sets)
            if theirs:
                by_place = {}
                for (fdi, _, triangles), other in zip(theirs, lies_on):
                    key = other or fdi
                    by_place[key] = np.concatenate((by_place[key], triangles)) if key in by_place else triangles
                every['ToothSeg'] = by_place
            for number, path in enumerate(args.scan, 1):
                note('comparing with the jaw scan')
                say()
                say(f'jaw scan {number} (an independent measurement of the crowns):')
                compare_scan(read_stl(path)[0], every, sets[first])
        say()
        say(f'whole run: {(time.time() - started) / 60:.1f} minutes')
    except Exception as error:  # noqa: BLE001 - the report should still say what went wrong
        details = out / 'error-details.txt'
        details.write_text(traceback.format_exc(), encoding='utf-8')
        message = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        for secret in [args.ct, args.teeth, args.plain, *args.scan]:
            if secret:
                message = message.replace(str(secret), '(file)')
        say()
        say(f'STOPPED: {message[:300]}')
        say('(details are in results/error-details.txt; it may contain file names, look before sending)')

    (out / 'report.txt').write_text('\n'.join(report_lines) + '\n', encoding='utf-8')
    print(f'\nThe report is in:  {out / "report.txt"}', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
