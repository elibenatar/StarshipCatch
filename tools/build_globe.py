#!/usr/bin/env python3
"""Builds public/terrain/globe.jpg, the Earth away from Starbase, from 45 N to 45 S.

usage: build_globe.py <three-globe>/example/img <world-atlas>/land-10m.json out.jpg
Imagery: NASA Blue Marble and city lights (public domain, as packaged with three-globe, MIT).
Coastlines: Natural Earth 1:10m (public domain, as packaged with world-atlas).
Top half: land colour. Bottom half: red = water, green = city lights, blue = how pale the sea is.
"""
import json, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

Image.MAX_IMAGE_PIXELS = None
W, H = 8192, 2048
img, coast, out = sys.argv[1:4]


def band(name, size=(W, H), mode='RGB'):
    a = Image.open(f'{img}/{name}').convert(mode)
    w, h = a.size
    return a.crop((0, round(h * .25), w, round(h * .75))).resize(size, Image.LANCZOS)


def rings(path):
    t = json.load(open(path)); (sx, sy), (tx, ty) = t['transform']['scale'], t['transform']['translate']; arcs = []
    for a in t['arcs']:
        p = np.cumsum(np.array(a, float), 0); arcs.append(p * [sx, sy] + [tx, ty])
    for g in t['objects']['land']['geometries']:
        for poly in (g['arcs'] if g['type'] == 'MultiPolygon' else [g['arcs']]):
            yield [np.concatenate([arcs[i] if i >= 0 else arcs[~i][::-1] for i in r]) for r in poly]


def blur(x, r):
    # running mean, both ways, wrapping round the globe east to west
    for axis, mode in ((1, 'wrap'), (0, 'edge')):
        pad = [(0, 0), (0, 0)]; pad[axis] = (r + 1, r)
        c = np.cumsum(np.pad(x, pad, mode=mode).astype(np.float64), axis); k = 2 * r + 1
        x = (np.take(c, range(k, c.shape[axis]), axis) - np.take(c, range(0, c.shape[axis] - k), axis)) / k
    return x.astype(np.float32)


# land drawn at twice the size, then reduced, so the shore is smooth
S = 2; m = Image.new('L', (W * S, H * S), 0); d = ImageDraw.Draw(m)
xy = lambda r: [((lo + 180) / 360 * W * S, (45 - la) / 90 * H * S) for lo, la in r]
for poly in rings(coast):
    d.polygon(xy(poly[0]), fill=255)
    for hole in poly[1:]: d.polygon(xy(hole), fill=0)
land = np.asarray(m.resize((W, H), Image.BOX), np.float32) / 255
lakes = np.asarray(band('earth-water.png', mode='L').filter(ImageFilter.GaussianBlur(3)), np.float32) / 255
land *= 1 - np.clip((lakes - .72) / .2, 0, 1)

day = band('earth-blue-marble.jpg', (4096, 1024)); a = np.asarray(day, np.float32)
lo = np.asarray(Image.fromarray((land * 255).astype(np.uint8)).resize((4096, 1024), Image.BOX), np.float32) / 255
# carry land colour out past the shore, so no sea bleeds into the coast when it is enlarged
sure = ((blur(lo, 1) > .985) & (a[..., 2] < a[..., 0] * 1.12 + 6)).astype(np.float32); # its own shore is a pixel or so out
fill = a * sure[..., None]; wt = sure.copy()
for r in (2, 5, 12, 30):
    b = lambda x: blur(x, r)
    bw = b(sure); bc = np.stack([b(a[..., i] * sure) for i in range(3)], -1)
    need = (wt < .01) & (bw > .02); fill[need] = (bc / np.maximum(bw, 1e-3)[..., None])[need]; wt[need] = 1
fill[wt < .01] = (90, 96, 60)
col = np.asarray(Image.fromarray(np.clip(fill, 0, 255).astype(np.uint8)).resize((W, H), Image.LANCZOS))

sea = np.clip((a.max(-1) - 14) / 130, 0, 1) * (1 - np.clip(lo * 1.6, 0, 1)); sea = np.asarray(Image.fromarray(sea).resize((W, H), Image.BICUBIC))
n = np.asarray(band('earth-night.jpg'), np.float32); glow = np.clip((n[..., 0] - .42 * n[..., 2] - 16) / 150, 0, 1) ** .8
aux = np.stack([1 - land, glow, np.clip(sea, 0, 1)], -1)
Image.fromarray(np.concatenate([col, (aux * 255).astype(np.uint8)], 0)).save(out, quality=84, subsampling=0, optimize=True)
