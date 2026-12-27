# -*- coding: utf-8 -*-
"""
将 MakeHuman CC0 高精度一体化人体+亚洲男女精细五官人脸网格（base.obj + asian_male/female_young.target + eyes_highpoly.obj）
精准对齐到 Z-Anatomy 317骨骼 + 669肌肉 坐标系，并导出光滑高精度的 male_skin.glb 与 female_skin.glb！
"""

import json
import shutil
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

ROOT_DIR = Path(__file__).resolve().parent.parent
MH_DIR = ROOT_DIR / "_runtime" / "assets" / "makehuman"
CATALOG_PATH = ROOT_DIR / "_runtime" / "assets" / "z_anatomy" / "zanatomy_catalog.json"
OUT_DIRS = [
    ROOT_DIR / "04_viewer" / "public" / "models",
    ROOT_DIR / "04_viewer" / "dist" / "models",
]


def load_obj_verts_and_faces(path: Path, only_group: str = None):
    """读取 OBJ 全部顶点；若指定 only_group（如 'body'），仅保留该群组面片，过滤掉 helper-hair/skirt/joint-* 辅助几何！"""
    verts = []
    faces = []
    group_vert_sets = {}
    curr_group = ""
    with path.open("r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            if line.startswith("v "):
                parts = line.split()
                verts.append([float(parts[1]), float(parts[2]), float(parts[3])])
            elif line.startswith("g "):
                curr_group = line[2:].strip()
            elif line.startswith("f "):
                parts = line.split()[1:]
                idx = [int(p.split("/")[0]) - 1 for p in parts]
                if len(idx) >= 3:
                    if curr_group in ("helper-l-eye", "helper-r-eye"):
                        group_vert_sets.setdefault(curr_group, set()).update(idx)
                    if only_group is None or curr_group == only_group:
                        faces.append(idx)
    return np.array(verts, dtype=np.float64), faces, group_vert_sets


def compact_mesh(verts: np.ndarray, faces: list):
    """裁剪仅被有效面片引用的顶点并重排面索引，剔除全部未用的 helper/joint 孤立顶点"""
    used = sorted({vi for f in faces for vi in f})
    remap = {old: new for new, old in enumerate(used)}
    new_verts = verts[used]
    new_faces = [[remap[vi] for vi in f] for f in faces]
    return new_verts, new_faces


def apply_target(verts: np.ndarray, target_path: Path, weight: float = 1.0) -> np.ndarray:
    out = verts.copy()
    if not target_path.exists():
        return out
    with target_path.open("r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split()
            if len(parts) >= 4:
                try:
                    idx = int(parts[0])
                    if 0 <= idx < len(out):
                        out[idx, 0] += float(parts[1]) * weight
                        out[idx, 1] += float(parts[2]) * weight
                        out[idx, 2] += float(parts[3]) * weight
                except ValueError:
                    pass
    return out


def lower_arms_to_natural_pose(v_t: np.ndarray, target_height: float) -> np.ndarray:
    """将 MakeHuman 默认 40° A-Pose 双臂与双腿平滑贴合至 Z-Anatomy 自然下垂并拢站姿"""
    p = v_t.copy()
    s = target_height / 1.75
    for sign in (1.0, -1.0):
        sh = np.array([sign * 0.175 * s, 1.405 * s, -0.025 * s], dtype=np.float64)
        ax_x = p[:, 0] * sign
        in_arm_zone = (ax_x > 0.155 * s) & (p[:, 1] > (1.30 * s - np.maximum(0.0, ax_x - 0.16 * s) * 1.65)) & (p[:, 1] > 0.72 * s)
        if np.any(in_arm_zone):
            t_sh = np.clip((ax_x - 0.155 * s) / (0.075 * s), 0.0, 1.0)
            w_sh = np.where(in_arm_zone, t_sh * t_sh * (3.0 - 2.0 * t_sh), 0.0)
            rel = p - sh
            arm_dist = np.linalg.norm(rel, axis=1)
            t_el = np.clip((arm_dist - 0.25 * s) / (0.10 * s), 0.0, 1.0) * w_sh
            w_el = t_el * t_el * (3.0 - 2.0 * t_el)
            el_center = sh + np.array([sign * 0.185 * s, -0.205 * s, 0.035 * s])
            ang_el = np.radians(-20.0) * w_el
            rel_el = p - el_center
            ce, se = np.cos(ang_el), np.sin(ang_el)
            p[:, 1] = np.where(w_el > 0, el_center[1] + rel_el[:, 1] * ce - rel_el[:, 2] * se, p[:, 1])
            p[:, 2] = np.where(w_el > 0, el_center[2] + rel_el[:, 1] * se + rel_el[:, 2] * ce, p[:, 2])

            rel2 = p - sh
            ang_z = np.radians(-37.5 * sign) * w_sh
            cz, sz = np.cos(ang_z), np.sin(ang_z)
            p[:, 0] = np.where(w_sh > 0, sh[0] + rel2[:, 0] * cz - rel2[:, 1] * sz, p[:, 0])
            p[:, 1] = np.where(w_sh > 0, sh[1] + rel2[:, 0] * sz + rel2[:, 1] * cz, p[:, 1])
            p[:, 2] = np.where(w_sh > 0, p[:, 2] - 0.024 * s * w_sh, p[:, 2])

        hip = np.array([sign * 0.095 * s, 0.89 * s, 0.0], dtype=np.float64)
        in_leg = (p[:, 0] * sign > 0.005 * s) & (p[:, 1] < 0.86 * s)
        if np.any(in_leg):
            t_lg = np.clip((0.86 * s - p[:, 1]) / (0.14 * s), 0.0, 1.0)
            w_lg = np.where(in_leg, t_lg * t_lg * (3.0 - 2.0 * t_lg), 0.0)
            rel_l = p - hip
            ang_l = np.radians(-4.2 * sign) * w_lg
            cl, sl = np.cos(ang_l), np.sin(ang_l)
            p[:, 0] = np.where(w_lg > 0, hip[0] + rel_l[:, 0] * cl - rel_l[:, 1] * sl, p[:, 0])
            p[:, 1] = np.where(w_lg > 0, hip[1] + rel_l[:, 0] * sl + rel_l[:, 1] * cl, p[:, 1])

    p[:, 1] -= float(p[:, 1].min())
    return p


def align_mh_to_zanatomy(verts_mh_yup: np.ndarray, eyes_mh_yup: np.ndarray, target_height: float, skull_center_three: list):
    """
    MakeHuman 原始坐标为 Y-up，单位分米(dm)，正面朝 +Z，左右居中 X=0。
    精准缩放到 target_height，使脚底严格踩 Y=0，并将头部/身体前后 Z 中心微调贴合 Z-Anatomy 颅骨与躯干！
    返回规范化后的 Blender Z-up 坐标 (x, -z_three, y_three) 以便 Blender glTF export_yup=True 精准输出 Three.js Y-up！
    """
    v = verts_mh_yup.copy()
    e = eyes_mh_yup.copy()

    min_y = float(v[:, 1].min())
    max_y = float(v[:, 1].max())
    raw_h = max(max_y - min_y, 1e-4)
    scale = target_height / raw_h

    cx = 0.5 * (float(v[:, 0].min()) + float(v[:, 0].max()))

    def norm_yup(arr):
        p = arr.copy()
        p[:, 0] = (p[:, 0] - cx) * scale
        p[:, 1] = (p[:, 1] - min_y) * scale
        p[:, 2] = p[:, 2] * scale
        return p

    v_t = norm_yup(v)
    e_t = norm_yup(e)

    # 微调前后 Z 与上下 Y，使 MakeHuman 皮肤严丝合缝完整包覆 Z-Anatomy 颅骨与躯干（绝不压扁额头、零穿模！）
    head_mask = v_t[:, 1] > target_height * 0.865
    mh_head_z = float(v_t[head_mask, 2].mean())
    mh_head_y = float(v_t[head_mask, 1].mean())
    za_head_z = float(skull_center_three[2])
    za_head_y = float(skull_center_three[1])
    dz = (za_head_z + 0.014) - mh_head_z
    dy = (za_head_y + 0.004) - mh_head_y
    v_t[:, 2] += dz
    e_t[:, 2] += dz
    w_top = np.clip((v_t[:, 1] - target_height * 0.45) / (target_height * 0.45), 0.0, 1.0)
    v_t[:, 1] += dy * w_top
    e_t[:, 1] += dy

    # 整体略微外扩 5.5% 以自然包覆肌肉与皮下脂肪厚度
    cz_h = float(v_t[head_mask, 2].mean())
    v_t[:, 0] *= 1.055
    v_t[:, 2] = cz_h + (v_t[:, 2] - cz_h) * 1.055
    e_t[:, 0] *= 1.055
    e_t[:, 2] = cz_h + (e_t[:, 2] - cz_h) * 1.055
    v_t = lower_arms_to_natural_pose(v_t, target_height)

    # 转换到 Blender Z-up：(x, y_blender = -z_three, z_blender = y_three)
    def three_to_blender(arr):
        b = np.empty_like(arr)
        b[:, 0] = arr[:, 0]
        b[:, 1] = -arr[:, 2]
        b[:, 2] = arr[:, 1]
        return b

    return three_to_blender(v_t), three_to_blender(e_t), v_t


def make_material(name, rgba, rough=0.46, metal=0.0):
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
    return m


def build_and_export(gender: str, base_v, base_f, eye_groups, eyes_v, eyes_f, target_file: Path, target_h: float, skull_center):
    bpy.ops.wm.read_factory_settings(use_empty=True)

    # 应用亚洲年轻男/女形态变形（在完整顶点集上精准应用 .target 索引）
    v_morphed_all = apply_target(base_v, target_file, weight=0.92)

    # 仅保留纯净的 g body 皮肤面片与顶点（彻底删除 helper-hair / helper-skirt / joint-* 杂物！）
    v_body, body_faces = compact_mesh(v_morphed_all, base_f)

    # 用 helper-l-eye / helper-r-eye 变形后的真实眼眶中心精准对齐双侧高精眼球！
    eyes_aligned = eyes_v.copy()
    l_eye_idx = sorted(eye_groups.get("helper-l-eye", []))
    r_eye_idx = sorted(eye_groups.get("helper-r-eye", []))
    if l_eye_idx and r_eye_idx:
        target_l = v_morphed_all[l_eye_idx].mean(axis=0)
        target_r = v_morphed_all[r_eye_idx].mean(axis=0)
        mask_l = eyes_v[:, 0] >= 0
        mask_r = eyes_v[:, 0] < 0
        if np.any(mask_l):
            eyes_aligned[mask_l] += (target_l - eyes_v[mask_l].mean(axis=0))
        if np.any(mask_r):
            eyes_aligned[mask_r] += (target_r - eyes_v[mask_r].mean(axis=0))

    v_bl, e_bl, v_three = align_mh_to_zanatomy(v_body, eyes_aligned, target_h, skull_center)

    # 1. 构建高精度一体化人体+人脸网格（支持唇色/眉部/肤色顶点色微妙增强立体五官辨识度！）
    skin_mesh = bpy.data.meshes.new(f"{gender}_skin_mesh")
    skin_mesh.from_pydata(v_bl.tolist(), [], body_faces)
    skin_mesh.update()
    skin_obj = bpy.data.objects.new(f"{gender}_skin_shell", skin_mesh)
    bpy.context.scene.collection.objects.link(skin_obj)

    # 平滑着色
    skin_mesh.polygons.foreach_set("use_smooth", [True] * len(skin_mesh.polygons))

    # 赋予自然温润亚洲肤色顶点色（防高光过曝发白，眉眼鼻唇层次立体清晰！）
    vcol = skin_mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
    base_rgb = np.array([0.78, 0.59, 0.48] if gender == "male" else [0.85, 0.68, 0.58])
    lip_rgb = np.array([0.66, 0.36, 0.36] if gender == "male" else [0.76, 0.38, 0.42])
    brow_rgb = np.array([0.18, 0.14, 0.12])
    hair_rgb = np.array([0.14, 0.12, 0.12])

    # 估算人脸五官在 Three.js Y-up 中的精确相对高度（基于眼珠中心）
    e_three_y = float(e_bl[:, 2].mean())
    e_three_z = float(-e_bl[:, 1].mean())
    s = target_h / 1.75

    vert_colors = np.tile(base_rgb, (len(v_three), 1))
    vx, vy, vz = v_three[:, 0], v_three[:, 1], v_three[:, 2]

    # 自然眉毛色带（位于眼球中心上方 ~1.8cm）
    brow_w = (
        np.exp(-((vy - (e_three_y + 0.017 * s)) / (0.0052 * s)) ** 2)
        * np.exp(-((np.abs(vx) - 0.031 * s) / (0.017 * s)) ** 2)
        * (vz > e_three_z - 0.010 * s)
    )
    # 嘴唇柔和自然唇色（位于眼球中心下方 ~5.5cm）
    lip_w = (
        np.exp(-((vy - (e_three_y - 0.056 * s)) / (0.0085 * s)) ** 2)
        * np.exp(-(vx / (0.023 * s)) ** 2)
        * (vz > e_three_z + 0.005 * s)
    )
    # 眼线/睫毛柔和立体阴影
    lash_w = (
        np.exp(-((vy - (e_three_y + 0.001 * s)) / (0.0032 * s)) ** 2)
        * np.exp(-((np.abs(vx) - 0.031 * s) / (0.011 * s)) ** 2)
        * (vz > e_three_z - 0.005 * s)
    )
    # 极简贴头皮柔和深色发际阴影（让头顶自然像真人而不是光头假人！）
    hair_line_y = e_three_y + 0.052 * s + np.maximum(0.0, (vz - e_three_z + 0.02 * s)) * 0.35
    hair_w = np.clip((vy - hair_line_y) / (0.020 * s), 0.0, 1.0) * (vy > e_three_y - 0.03 * s)
    back_hair_w = np.clip((-vz + (e_three_z - 0.045 * s)) / (0.025 * s), 0.0, 1.0) * np.clip((vy - (e_three_y - 0.045 * s)) / (0.02 * s), 0.0, 1.0)
    hair_total = np.maximum(hair_w, back_hair_w * 0.92)

    for c_i in range(3):
        vert_colors[:, c_i] = vert_colors[:, c_i] * (1.0 - 0.72 * brow_w) + brow_rgb[c_i] * (0.72 * brow_w)
        vert_colors[:, c_i] = vert_colors[:, c_i] * (1.0 - 0.62 * lip_w) + lip_rgb[c_i] * (0.62 * lip_w)
        vert_colors[:, c_i] = vert_colors[:, c_i] * (1.0 - 0.50 * lash_w) + brow_rgb[c_i] * (0.50 * lash_w)
        vert_colors[:, c_i] = vert_colors[:, c_i] * (1.0 - 0.85 * hair_total) + hair_rgb[c_i] * (0.85 * hair_total)

    # 写入 corner color
    loops = skin_mesh.loops
    col_flat = np.ones((len(loops), 4), dtype=np.float32)
    v_idx = np.empty(len(loops), dtype=np.int32)
    loops.foreach_get("vertex_index", v_idx)
    col_flat[:, :3] = vert_colors[v_idx]
    vcol.data.foreach_set("color", col_flat.ravel())

    mat_skin = make_material(f"MatSkin_{gender}", (1.0, 1.0, 1.0, 1.0), rough=0.48)
    skin_mesh.materials.append(mat_skin)

    # 2. 构建高精度真实双眼球（带洁白巩膜 + 深棕亚洲虹膜与瞳孔顶点色）
    eye_mesh = bpy.data.meshes.new(f"{gender}_eyes_mesh")
    eye_mesh.from_pydata(e_bl.tolist(), [], eyes_f)
    eye_mesh.update()
    eye_obj = bpy.data.objects.new(f"{gender}_eyes_shell", eye_mesh)
    bpy.context.scene.collection.objects.link(eye_obj)
    eye_mesh.polygons.foreach_set("use_smooth", [True] * len(eye_mesh.polygons))

    ecol = eye_mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
    # 判断每侧眼球顶点距离前方瞳孔中心半径：内圈黑瞳孔、中圈深棕虹膜、外圈洁白眼白
    ey_pts_t = np.column_stack([e_bl[:, 0], e_bl[:, 2], -e_bl[:, 1]])
    eye_vc = np.tile(np.array([0.95, 0.96, 0.98]), (len(ey_pts_t), 1))
    for side_sign in (1.0, -1.0):
        smask = (ey_pts_t[:, 0] * side_sign) > 0
        if not np.any(smask):
            continue
        sub = ey_pts_t[smask]
        front_z = sub[:, 2].max()
        cx_e = sub[:, 0].mean()
        cy_e = sub[:, 1].mean()
        rad = np.hypot(ey_pts_t[:, 0] - cx_e, ey_pts_t[:, 1] - cy_e)
        front_m = smask & (ey_pts_t[:, 2] > front_z - 0.006 * s)
        iris_m = front_m & (rad < 0.0062 * s)
        pupil_m = front_m & (rad < 0.0028 * s)
        eye_vc[iris_m] = np.array([0.22, 0.14, 0.10])
        eye_vc[pupil_m] = np.array([0.04, 0.04, 0.05])

    eloops = eye_mesh.loops
    ev_idx = np.empty(len(eloops), dtype=np.int32)
    eloops.foreach_get("vertex_index", ev_idx)
    ecol_flat = np.ones((len(eloops), 4), dtype=np.float32)
    ecol_flat[:, :3] = eye_vc[ev_idx]
    ecol.data.foreach_set("color", ecol_flat.ravel())

    mat_eye = make_material(f"MatEye_{gender}", (1.0, 1.0, 1.0, 1.0), rough=0.12)
    eye_mesh.materials.append(mat_eye)

    # 导出 GLB（自动带顶点色 + 平滑法线，总大小仅 ~1.2 MB！）
    bpy.ops.object.select_all(action="SELECT")
    out_primary = OUT_DIRS[0] / f"{gender}_skin.glb"
    out_primary.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(out_primary),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_normals=True,
        export_vertex_color="ACTIVE",
        export_texcoords=False,
        export_animations=False,
    )
    sz = out_primary.stat().st_size / (1024 * 1024)
    print(f"[EXPORT MH SKIN] {gender}_skin.glb | verts={len(v_bl)} + eyes={len(e_bl)} | size={sz:.2f} MB", flush=True)
    for d in OUT_DIRS[1:]:
        if d.parent.exists():
            d.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_primary, d / f"{gender}_skin.glb")


def main():
    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    # 取 Z-Anatomy 颅骨几何中心作为对齐基准
    skull_m = [b["center_male"] for b in cat["bones"].values() if b["segment"] == "skull"]
    skull_f = [b["center_female"] for b in cat["bones"].values() if b["segment"] == "skull"]
    c_skull_m = np.mean(skull_m, axis=0).tolist() if skull_m else [0.0, 1.65, 0.01]
    c_skull_f = np.mean(skull_f, axis=0).tolist() if skull_f else [0.0, 1.55, 0.01]

    base_v, base_f, eye_groups = load_obj_verts_and_faces(MH_DIR / "base.obj", only_group="body")
    eyes_v, eyes_f, _ = load_obj_verts_and_faces(MH_DIR / "eyes_highpoly.obj", only_group=None)
    print(f"[LOADED MAKEHUMAN PURE BODY] total_verts={len(base_v)}, body_faces={len(base_f)}, eyes_verts={len(eyes_v)}")

    build_and_export("male", base_v, base_f, eye_groups, eyes_v, eyes_f, MH_DIR / "asian_male_young.target", 1.75, c_skull_m)
    build_and_export("female", base_v, base_f, eye_groups, eyes_v, eyes_f, MH_DIR / "asian_female_young.target", 1.64, c_skull_f)
    print("[ALL DONE] MakeHuman 高精度亚洲男/女人脸与一体皮肤壳已全部替换导出！")


if __name__ == "__main__":
    main()

