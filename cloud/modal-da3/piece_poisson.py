"""Rebuilds each furniture piece of a fused room mesh as one smooth, closed surface (screened Poisson).

python piece_poisson.py in.ply pieces.json out.ply

in.ply: the fused mesh (vertices, normals, colours 0-255, triangles), room shell and pieces together, world coordinates.
pieces.json: {"floorY", "walls": [[ax, az, nx, nz], ...] (inward normals), "pieces": [{"tris": [...], "x", "z",
"rotation", "width", "depth", "height"}]} with x/z/width/depth as scanObjects gives them (world coordinates).

Each piece's triangles are replaced by a Poisson surface of points sampled from them: small holes close, torn edges
become smooth, and the sides and back no photo saw are closed with a smooth surface rather than flat panels. The new
surface is cut to the piece's box (a little wider), never below the floor or through a wall, and takes the colour of
the nearest scanned point. A piece whose rebuild looks wrong (empty, or far larger than it was) keeps its own triangles.
Prints a JSON summary.
"""
import json
import sys

import numpy as np
import open3d as o3d

MIN_TRIS = 300           # smaller pieces stay as scanned
POINTS_PER_M2 = 60000    # sample density on the scanned surface (~4 mm apart)
MAX_POINTS = 250000
DEPTH = 8                # octree depth over the piece's box
DENSITY_TRIM = 0.03      # drop the least supported 3% of the surface (balloons far from any point)
BOX_MARGIN = 0.04        # the rebuilt surface may reach this far outside the piece's box
WALL_GAP = 0.01          # and must stay this far in front of a wall
MAX_GROWTH = 3.0         # a rebuild with more than this many times the piece's area is rejected
KEEP_TRIS_FACTOR = 1.3   # decimate to about this many times the piece's own triangle count


def main(in_ply, pieces_json, out_ply):
    mesh = o3d.io.read_triangle_mesh(in_ply)
    V = np.asarray(mesh.vertices)
    F = np.asarray(mesh.triangles)
    C = np.asarray(mesh.vertex_colors) if mesh.has_vertex_colors() else np.full((len(V), 3), 0.6)
    spec = json.load(open(pieces_json, encoding="utf-8"))
    floor_y = float(spec["floorY"])
    walls = np.array(spec.get("walls") or [], dtype=np.float64).reshape(-1, 4)

    remove = np.zeros(len(F), dtype=bool)
    new_v, new_f, new_c = [], [], []
    v_base = len(V)
    report = []
    for p in spec["pieces"]:
        tris = np.asarray(p["tris"], dtype=np.int64)
        entry = {"tris": int(len(tris))}
        report.append(entry)
        if len(tris) < MIN_TRIS:
            entry["kept"] = "small"
            continue
        sub = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(V), o3d.utility.Vector3iVector(F[tris]))
        sub.vertex_colors = o3d.utility.Vector3dVector(C)
        sub.remove_unreferenced_vertices()
        sub.compute_triangle_normals()
        sub.compute_vertex_normals()
        area = sub.get_surface_area()
        n_pts = int(min(MAX_POINTS, max(5000, area * POINTS_PER_M2)))
        pcd = sub.sample_points_uniformly(number_of_points=n_pts, use_triangle_normal=True)
        rec, dens = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(pcd, depth=DEPTH, scale=1.15, linear_fit=False)
        dens = np.asarray(dens)
        if len(dens) == 0:
            entry["kept"] = "empty"
            continue
        rec.remove_vertices_by_mask(dens < np.quantile(dens, DENSITY_TRIM))

        # Cut to the piece's box, above the floor and in front of the walls
        rv = np.asarray(rec.vertices)
        c, s = np.cos(p["rotation"]), np.sin(p["rotation"])
        dx, dz = rv[:, 0] - p["x"], rv[:, 2] - p["z"]
        u = dx * c - dz * s
        w = dx * s + dz * c
        out = (np.abs(u) > p["width"] / 2 + BOX_MARGIN) | (np.abs(w) > p["depth"] / 2 + BOX_MARGIN)
        out |= (rv[:, 1] < floor_y + 0.003) | (rv[:, 1] > floor_y + p["height"] + BOX_MARGIN)
        for ax, az, nx, nz in walls:
            out |= (rv[:, 0] - ax) * nx + (rv[:, 2] - az) * nz < WALL_GAP
        rec.remove_vertices_by_mask(out)
        rec.remove_degenerate_triangles()
        rec.remove_unreferenced_vertices()
        # Loose crumbs of the rebuild go
        if len(rec.triangles):
            labels, counts, _ = rec.cluster_connected_triangles()
            labels, counts = np.asarray(labels), np.asarray(counts)
            rec.remove_triangles_by_mask(counts[labels] < max(50, 0.02 * counts.max()))
            rec.remove_unreferenced_vertices()
        if len(rec.triangles) == 0:
            entry["kept"] = "cut away"
            continue
        if rec.get_surface_area() > MAX_GROWTH * area:
            entry["kept"] = f"grew {rec.get_surface_area() / area:.1f}x"
            continue
        target = int(max(len(tris) * KEEP_TRIS_FACTOR, 500))
        if len(rec.triangles) > target:
            rec = rec.simplify_quadric_decimation(target_number_of_triangles=target)
        # Colour of the nearest scanned point
        tree = o3d.geometry.KDTreeFlann(pcd)
        pc = np.asarray(pcd.colors)
        rv = np.asarray(rec.vertices)
        cols = np.empty((len(rv), 3))
        for i, q in enumerate(rv):
            _, idx, _ = tree.search_knn_vector_3d(q, 1)
            cols[i] = pc[idx[0]]
        remove[tris] = True
        new_v.append(rv)
        new_c.append(cols)
        new_f.append(np.asarray(rec.triangles) + v_base)
        v_base += len(rv)
        entry["rebuilt"] = int(len(rec.triangles))
        entry["areaGrowth"] = round(rec.get_surface_area() / area, 2)

    allV = np.vstack([V] + new_v) if new_v else V
    allC = np.vstack([C] + new_c) if new_c else C
    allF = np.vstack([F[~remove]] + new_f) if new_f else F
    outm = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(allV), o3d.utility.Vector3iVector(allF))
    outm.vertex_colors = o3d.utility.Vector3dVector(np.clip(allC, 0, 1))
    outm.remove_unreferenced_vertices()
    outm.compute_vertex_normals()
    o3d.io.write_triangle_mesh(out_ply, outm, write_ascii=False)
    print(json.dumps({"pieces": report, "removedTris": int(remove.sum()), "addedTris": int(sum(len(f) for f in new_f))}))


if __name__ == "__main__":
    main(*sys.argv[1:4])
