"""Read-only survey: how would 'session = deepest folder whose name ends in a date'
classify every folder that holds photos (raw side) or detection files (_processed side)?"""
import os
import re
import sys
from collections import Counter, defaultdict

DATED = re.compile(r"(?:^|[^0-9])\d{4}-\d{2}-\d{2}$")
roots = sys.argv[1:]


def survey(root):
    # Collect folders holding .jpg (raw, outside _processed) and *_botdetection.json (inside _processed).
    photo_dirs, det_dirs = {}, {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d.lower() != "patches" and not d.startswith(".")]
        jpgs = sum(1 for f in filenames if f.lower().endswith((".jpg", ".jpeg")))
        dets = sum(1 for f in filenames if f.endswith("_botdetection.json"))
        parts = os.path.relpath(dirpath, root).split(os.sep)
        if "_processed" in parts:
            if dets:
                det_dirs[dirpath] = dets
        elif jpgs:
            photo_dirs[dirpath] = jpgs
    return photo_dirs, det_dirs


def kind(path, all_dirs_with_dated_children):
    parts = path.split(os.sep)
    name = parts[-1]
    if DATED.search(name):
        return "dated-has-dated-below" if path in all_dirs_with_dated_children else "session"
    if any(DATED.search(p) for p in parts[:-1]):
        return "inside-a-dated-folder"
    return "undated"


for root in roots:
    photo_dirs, det_dirs = survey(root)
    # Folders that have a dated folder somewhere below them.
    has_dated_below = set()
    for d in list(photo_dirs) + list(det_dirs):
        parts = d.split(os.sep)
        for i in range(len(parts) - 1, 0, -1):
            if DATED.search(parts[i]):
                for j in range(1, i):
                    has_dated_below.add(os.sep.join(parts[:j]))
                break
    for label, dirs in (("photo folders", photo_dirs), ("detection folders", det_dirs)):
        counts, files, examples = Counter(), Counter(), defaultdict(list)
        for d, n in dirs.items():
            k = kind(d, has_dated_below)
            counts[k] += 1
            files[k] += n
            if len(examples[k]) < 4:
                examples[k].append(os.path.relpath(d, root))
        print(f"\n== {root} — {label}")
        for k in counts:
            print(f"  {k}: {counts[k]} folders, {files[k]} files; e.g. {examples[k]}")
