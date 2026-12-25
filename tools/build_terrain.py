"""Builds the game's terrain textures from open satellite data.

Sources (both read straight from public AWS buckets, no credentials):
  * Copernicus Sentinel-2 L2A surface reflectance (sentinel-cogs), a clear 2026 pass over Starbase
  * ESA WorldCover 2021 Sentinel-2 RGBNIR annual composite and land-cover map (CC BY 4.0)

Every level is an azimuthal-equidistant projection centred on the Pad 2 tower, so the ground
shader can turn a point on the globe into a texture coordinate with one asin().

  pip install rasterio numpy pillow && python tools/build_terrain.py public/terrain
"""
import concurrent.futures as cf
import math
import os
import sys

import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_bounds as tf_bounds
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds

LAT0, LON0 = 25.9973, -97.1579
CRS = f"+proj=aeqd +lat_0={LAT0} +lon_0={LON0} +ellps=WGS84 +units=m"
ALBEDO_MAX = 0.6  # encoded value 1.0 == this albedo; the shader decodes with the same constant
S2 = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/14/R/PP/2026/3/S2A_14RPP_20260313_0_L2A/"
WC = "https://esa-worldcover-s2.s3.amazonaws.com/rgbnir/2021/N{lat:02d}/ESA_WorldCover_10m_2021_v200_N{lat:02d}W{lon:03d}_S2RGBNIR.tif"
WCMAP = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_N{lat:02d}W{lon:03d}_Map.tif"

os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
                  GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="1")


def warp(url, box, n, bands, resampling):
    """Resample `bands` of `url` onto the part of the n x n grid (covering box=(x0, y0, x1, y1))
    that the file overlaps. Returns (row, col, array), or None where there is no tile."""
    try:
        # read the coarsest overview that is still finer than the output grid
        factor = (box[2] - box[0]) / n / 10
        level = int(math.floor(math.log2(factor))) - 2 if factor >= 8 else -1
        opts = {"OVERVIEW_LEVEL": level} if level >= 0 else {}
        with rasterio.open(url, **opts) as d:
            x0, y0, x1, y1 = transform_bounds(d.crs, CRS, *d.bounds, densify_pts=21)
            px = (box[2] - box[0]) / n
            c0, c1 = (int(np.clip(f, 0, n)) for f in (math.floor((x0 - box[0]) / px), math.ceil((x1 - box[0]) / px)))
            r0, r1 = (int(np.clip(f, 0, n)) for f in (math.floor((box[3] - y1) / px), math.ceil((box[3] - y0) / px)))
            if c1 <= c0 or r1 <= r0:
                return None
            sub = (box[0] + c0 * px, box[3] - r1 * px, box[0] + c1 * px, box[3] - r0 * px)
            with WarpedVRT(d, crs=CRS, transform=tf_bounds(*sub, c1 - c0, r1 - r0), width=c1 - c0, height=r1 - r0,
                           resampling=resampling, src_nodata=0, nodata=0) as v:
                return r0, c0, v.read(bands)
    except rasterio.errors.RasterioIOError as e:
        if "404" in str(e) or "not recognized" in str(e) or "does not exist" in str(e):
            return None  # open ocean has no tile
        raise


def latlon_range(box):
    x0, y0, x1, y1 = box
    k = 111320.0
    lat0, lat1 = LAT0 + y0 / k - 0.3, LAT0 + y1 / k + 0.3
    c = math.cos(math.radians(max(abs(lat0), abs(lat1))))
    return lat0, lat1, LON0 + x0 / (k * c) - 0.3, LON0 + x1 / (k * c) + 0.3


def worldcover(box, n):
    lat0, lat1, lon0, lon1 = latlon_range(box)
    rgbn = np.zeros((4, n, n), np.float32)
    urls = [WC.format(lat=la, lon=-lo) for la in range(math.floor(lat0), math.floor(lat1) + 1)
            for lo in range(math.floor(lon0), math.floor(lon1) + 1)]
    with cf.ThreadPoolExecutor(16) as ex:
        for a in ex.map(lambda u: warp(u, box, n, [1, 2, 3, 4], Resampling.average), urls):
            if a is not None:
                r, c, d = a
                m = d[0] > 0
                rgbn[:, r:r + d.shape[1], c:c + d.shape[2]][:, m] = d[:, m]
    return rgbn / 10000.0


def landcover(box, n, over=4):
    """Fraction of water and of built-up land per texel."""
    lat0, lat1, lon0, lon1 = latlon_range(box)
    la0, lo0 = math.floor(lat0 / 3) * 3, math.floor(lon0 / 3) * 3
    urls = [WCMAP.format(lat=la, lon=-lo) for la in range(la0, math.floor(lat1) + 1, 3)
            for lo in range(lo0, math.floor(lon1) + 1, 3)]
    m = n * over
    cls = np.zeros((m, m), np.uint8)
    with cf.ThreadPoolExecutor(12) as ex:
        for a in ex.map(lambda u: warp(u, box, m, [1], Resampling.nearest), urls):
            if a is not None:
                r, c, d = a
                part = cls[r:r + d.shape[1], c:c + d.shape[2]]
                part[d[0] > 0] = d[0][d[0] > 0]
    f = lambda c: c.reshape(n, over, n, over).mean((1, 3)).astype(np.float32)
    return f((cls == 80) | (cls == 0)), f(cls == 50)


def save(out, name, rgb, water, city, q):
    enc = np.clip(np.clip(rgb, 0, None) / ALBEDO_MAX, 0, 1) ** (1 / 2.2)
    Image.fromarray((np.moveaxis(enc, 0, -1) * 255 + 0.5).astype(np.uint8)).save(
        f"{out}/{name}.jpg", quality=q, subsampling=0, optimize=True, progressive=True)
    mask = np.stack([water, city, np.zeros_like(water)], -1)
    Image.fromarray((np.clip(mask, 0, 1) * 255 + 0.5).astype(np.uint8)).save(
        f"{out}/{name}_mask.jpg", quality=86, subsampling=0, optimize=True)
    print(name, [os.path.getsize(f"{out}/{name}{s}.jpg") // 1024 for s in ("", "_mask")], "KB", flush=True)


def box_at(cx, cy, half):
    return (cx - half, cy - half, cx + half, cy + half)


def sea_fill(rgb, water, tint=(0.016, 0.043, 0.058)):
    """Imagery stops a few km offshore, in square tiles. Rebuild the sea as a smooth field that keeps
    the coastal colour where there is data and relaxes to a deep-Gulf reflectance elsewhere."""
    sea = water > 0.6
    known = ((rgb[0] > 0.0005) & (water > 0.95)).astype(np.float32)
    for i, t in enumerate(tint):
        vals, wts = [rgb[i] * known], [known]
        while vals[-1].shape[0] > 8:
            v, w = vals[-1], wts[-1]
            m = v.shape[0] // 2
            vals.append(v.reshape(m, 2, m, 2).mean((1, 3)))
            wts.append(w.reshape(m, 2, m, 2).mean((1, 3)))
        out = np.full(vals[-1].shape, t, np.float32)
        for lvl in range(len(vals) - 1, 2, -1):  # stop at 8 px so tile edges and noise wash out
            v, w = vals[lvl], wts[lvl]
            prior = 0.12
            out = (v + prior * out) / (w + prior)
            out = np.asarray(Image.fromarray(out.astype(np.float32), mode="F").resize((out.shape[0] * 2,) * 2, Image.BILINEAR))
        out = np.asarray(Image.fromarray(out.astype(np.float32), mode="F").resize(rgb[i].shape[::-1], Image.BICUBIC))
        rgb[i][sea] = out[sea]
        rgb[i][rgb[i] <= 0.0005] = t
    return rgb


# A winter pass with the flats flooded and the marsh green, for the Extreme setting
S2X = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/14/R/PP/2026/12/S2B_14RPP_20261221_0_L2A/"


def extreme(out):
    b, n = box_at(0, 0, 10240), 2048
    r, g, bl, nir, swir = [warp(S2X + f"{x}.tif", b, n, [1], Resampling.cubic)[2][0].astype(np.float32) / 10000.0
                           for x in ("B04", "B03", "B02", "B08", "B11")]
    ndwi = (g - nir) / np.maximum(g + nir, 1e-3)
    wet = (g - swir) / np.maximum(g + swir, 1e-3)  # short-wave infrared is absorbed by any film of water
    ndvi = (nir - r) / np.maximum(nir + r, 1e-3)
    _, city = landcover(b, n, 1)
    save(out, "x0", np.stack([r, g, bl]), np.clip(ndwi / 0.18, 0, 1), city, 90)
    aux = np.stack([np.clip(wet * 0.5 + 0.5, 0, 1), np.clip(ndvi / 0.7, 0, 1), np.zeros_like(wet)], -1)
    Image.fromarray((aux * 255 + 0.5).astype(np.uint8)).save(f"{out}/x0_aux.jpg", quality=88, subsampling=0, optimize=True)


def main(out, levels):
    if levels == "x":
        return extreme(out)
    os.makedirs(out, exist_ok=True)
    # L0: 20 km around the pad, native 10 m, one clear pass so the current pads are visible
    b, n = box_at(0, 0, 10240), 2048
    r, g, bl, nir = [warp(S2 + f"{x}.tif", b, n, [1], Resampling.cubic)[2][0].astype(np.float32) / 10000.0 for x in ("B04", "B03", "B02", "B08")]
    ndwi = (g - nir) / np.maximum(g + nir, 1e-3)
    water = np.clip((ndwi - 0.0) / 0.18, 0, 1)
    _, city = landcover(b, n, 1)
    l0 = np.stack([r, g, bl])
    if "0" in levels:
        save(out, "l0", l0, water, city, 90)

    # L1: 164 km, 40 m, cloud-free annual composite, colour-matched to L0 where they overlap
    b, n = box_at(0, 0, 81920), 4096
    a = worldcover(b, n)
    water, city = landcover(b, n, 2)
    a = sea_fill(a, water)
    c = n // 2
    k = 256
    small = np.stack([np.asarray(Image.fromarray(x, mode="F").resize((2 * k, 2 * k), Image.BOX)) for x in l0])
    land = water[c - k:c + k, c - k:c + k] < 0.5
    gain = [float(np.median(small[i][land]) / np.median(a[i, c - k:c + k, c - k:c + k][land])) for i in range(3)]
    gain = [float(np.mean(gain))] * 3  # match brightness only: the passes differ in season, not in sensor
    print("L1 land gain", gain)
    lw = 1 - water
    for i in range(3):
        a[i] *= 1 + (gain[i] - 1) * lw
    if "1" in levels:
        save(out, "l1", a[:3], water, city, 86)
    if "2" not in levels:
        return

    # L2: 1311 km, 320 m, shifted west so it covers the ship's whole entry corridor
    b, n = box_at(-300000, 0, 655360), 4096
    a = worldcover(b, n)
    water, city = landcover(b, n, 2)
    a = sea_fill(a, water)
    lw = 1 - water
    for i in range(3):
        a[i] *= 1 + (gain[i] - 1) * lw
    save(out, "l2", a[:3], water, city, 86)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "public/terrain", sys.argv[2] if len(sys.argv) > 2 else "012")
