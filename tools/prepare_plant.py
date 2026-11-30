"""Prepare one plant for the "Example analysis" page.

Input: a plant folder from the pipeline, laid out as
    <plant_dir>/<YYYYMMDD>/reconstruction/*.ply      pot-frame mesh (z up), one per date
    <plant_dir>/<YYYYMMDD>/videos/{Low,Medium,High}.mp4   (first and last date at least)

Output, in assets/plants/<id>/:
    meshes/<YYYYMMDD>.glb       decimated mesh with vertex colours, y up (glTF convention)
    videos/<YYYYMMDD>_<cam>.mp4 H.264 clip cropped around the plant, no audio
    videos/<YYYYMMDD>_<cam>.jpg poster frame
and the plant's entry in assets/plants/plants.json (replaced if the id already exists).

Videos are cropped around the plant to keep the files small and bystanders out of frame.
Check the result before publishing: people walking behind the plant can still be in view.
Clips cut by hand afterwards to remove recognisable bystanders (times in the clip as cut so far):
  P226  20261026_Low 15.0-17.6 s; 20261111_Low and _Medium first 2.4 s
  P225  20261026_Low 16.4-24.6 s; 20261111_Low 16.4-21.6 s; 20261111_Medium 17.4-20.6 s
  P227  20261026_Low 6.4-10.6 s; 20261111_Low 0-1.8 s and from 27.4 s, then 0-1.5 s;
        20261111_Medium 0-1.4 s and from 26.4 s
  P228  20261026_Low 4.4-7.6 s, then 3.4-4.8 s; 20261111_Low and _Medium from 23.4 s

Usage (NJF conda env, which has pymeshlab and trimesh; ffmpeg on PATH):
    python tools/prepare_plant.py C:/path/P226T2LYNXIMGWW --id P226 --acquisition daily
"""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np

SITE = Path(__file__).resolve().parent.parent
CAMERAS = ["Low", "Medium", "High"]
# crop box per camera as fractions of the frame (x0, y0, x1, y1): the plant stays near the
# horizontal centre of every frame because the cameras orbit around it
CROPS = {"Low": (0.25, 0.0, 0.75, 1.0), "Medium": (0.25, 0.0, 0.75, 1.0), "High": (0.30, 0.22, 0.70, 0.82)}
VIDEO_HEIGHT = 720


def log(msg):
    print(f"[prepare_plant] {msg}", flush=True)


def convert_mesh(src: Path, dst: Path, faces: int) -> dict:
    import pymeshlab
    import trimesh

    ms = pymeshlab.MeshSet()
    ms.load_new_mesh(str(src))
    n0 = ms.current_mesh().face_number()
    ms.meshing_decimation_quadric_edge_collapse(targetfacenum=faces, preservenormal=True, planarquadric=True, autoclean=True)
    m = ms.current_mesh()
    v = m.vertex_matrix().astype(np.float32)
    f = m.face_matrix()
    c = (np.clip(m.vertex_color_matrix(), 0, 1) * 255).round().astype(np.uint8)
    v = np.stack([v[:, 0], v[:, 2], -v[:, 1]], 1)  # pot frame z up -> y up
    dst.parent.mkdir(parents=True, exist_ok=True)
    trimesh.Trimesh(v, f, vertex_colors=c, process=False).export(dst)
    log(f"{src.name}: {n0} -> {len(f)} faces, {dst.stat().st_size / 1e6:.2f} MB")
    return {"height": float(v[:, 1].max())}


def convert_video(src: Path, dst: Path, cam: str):
    x0, y0, x1, y1 = CROPS[cam]
    crop = f"crop=iw*{x1 - x0}:ih*{y1 - y0}:iw*{x0}:ih*{y0},scale=-2:{VIDEO_HEIGHT}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf", crop, "-an", "-c:v", "libx264", "-preset", "slow",
                    "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dst)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1", "-i", str(dst), "-frames:v", "1", "-q:v", "4",
                    str(dst.with_suffix(".jpg"))], check=True)
    log(f"{src.parent.parent.name} {cam}: {dst.stat().st_size / 1e6:.2f} MB")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("plant_dir", type=Path)
    ap.add_argument("--id", required=True, help="short id shown on the site, e.g. P226")
    ap.add_argument("--acquisition", required=True, choices=["daily", "weekly"])
    ap.add_argument("--faces", type=int, default=50000, help="faces per decimated mesh")
    ap.add_argument("--skip-videos", action="store_true")
    a = ap.parse_args()

    out = SITE / "assets" / "plants" / a.id
    days = []
    for d in sorted(p for p in a.plant_dir.iterdir() if p.is_dir() and p.name.isdigit()):
        plys = sorted((d / "reconstruction").glob("*.ply"))
        if not plys:
            continue
        info = convert_mesh(plys[0], out / "meshes" / f"{d.name}.glb", a.faces)
        day = {"date": f"{d.name[:4]}-{d.name[4:6]}-{d.name[6:]}", "mesh": f"{a.id}/meshes/{d.name}.glb", **info}
        if (d / "videos").is_dir():
            day["videos"] = {}
            for cam in CAMERAS:
                src = d / "videos" / f"{cam}.mp4"
                if src.exists():
                    if not a.skip_videos:
                        convert_video(src, out / "videos" / f"{d.name}_{cam}.mp4", cam)
                    day["videos"][cam] = f"{a.id}/videos/{d.name}_{cam}.mp4"
        days.append(day)

    index = SITE / "assets" / "plants" / "plants.json"
    data = json.loads(index.read_text("utf-8")) if index.exists() else {"plants": []}
    data["plants"] = [p for p in data["plants"] if p["id"] != a.id]
    data["plants"].append({"id": a.id, "code": a.plant_dir.name, "acquisition": a.acquisition, "days": days})
    data["plants"].sort(key=lambda p: p["id"])
    index.write_text(json.dumps(data, indent=1) + "\n", "utf-8")
    log(f"{a.id}: {len(days)} dates written to {index.relative_to(SITE)}")


if __name__ == "__main__":
    main()
