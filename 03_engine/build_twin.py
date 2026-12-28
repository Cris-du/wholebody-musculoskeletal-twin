# -*- coding: utf-8 -*-
"""
全身肌肉骨骼数字孪生编译与全量 669 肌束生物力学计算引擎 (V2 - 100% Z-Anatomy 全复刻 + 男女双模型)
功能：
1. 读取 02_profiles/my_body.json 与 poses/*.json，执行从足底 -> 下肢 -> 骨盆 -> L5..L1 -> T12..T1 -> 肩臂 -> C7..C1 -> 颅骨/下颌的 3D 链式正运动学；
2. 读取 Z-Anatomy 全量解剖目录（277+ 骨骼/软骨 + 669 块独立骨骼肌），针对男性(Male)与女性(Female)两套解剖模型分别计算全部 669 块肌肉的：
   - 标准中立长度 L0 vs 当前姿态长度 L1
   - 相对缩短/拉长率 ΔL%（负=缩短紧绷红，正=被拉长蓝）
   - 重力与不对称静力代偿紧张度（0~100，识别“长而紧”加班肌）
3. 导出各骨骼节段相对中立位的刚体变换增量（供 Three.js 实时驱动 277+ 骨骼与 669 真实立体肌肉无缝 3D 形变）；
4. 同步双写 04_viewer/public/data/ 与 04_viewer/dist/data/，生成 全量肌肉分析报告。
"""

import json
import math
import sys
from datetime import datetime
from pathlib import Path
from typing import Dict, List

import numpy as np

ENGINE_DIR = Path(__file__).resolve().parent.parent / "03_engine"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
from anatomy_attachments import classify_anatomy_layer, fix_muscle_attachments, sanitize_muscle_segments

ROOT = Path(__file__).resolve().parent.parent
PROFILE_PATH = ROOT / "02_profiles" / "my_body.json"
if not PROFILE_PATH.is_file():
    PROFILE_PATH = PROFILE_PATH.with_name("my_body.example.json")
POSES_DIR = ROOT / "02_profiles" / "poses"
CATALOG_PATH = ROOT / "_runtime" / "assets" / "z_anatomy" / "zanatomy_catalog.json"
VIEWER_DATA_DIR = ROOT / "04_viewer" / "public" / "data"
VIEWER_DIST_DATA_DIR = ROOT / "04_viewer" / "dist" / "data"
OUTPUT_REPORT_DIR = ROOT / "05_outputs" / "reports"
SIMTK_DIR = ROOT / "_runtime" / "assets" / "simtk"


# ============================================================
# 标准右手解剖坐标系旋转（+X左, +Y上, +Z前）
# ============================================================
def rot_x(deg: float) -> np.ndarray:
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]], dtype=float)


def rot_y(deg: float) -> np.ndarray:
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], dtype=float)


def rot_z(deg: float) -> np.ndarray:
    r = math.radians(deg)
    c, s = math.cos(r), math.sin(r)
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], dtype=float)


def euler_anat(flex_deg: float = 0.0, lat_deg: float = 0.0, ax_deg: float = 0.0) -> np.ndarray:
    return rot_x(flex_deg) @ rot_z(lat_deg) @ rot_y(ax_deg)


def mat_to_quat(R: np.ndarray) -> List[float]:
    tr = float(np.trace(R))
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (R[2, 1] - R[1, 2]) / s
        y = (R[0, 2] - R[2, 0]) / s
        z = (R[1, 0] - R[0, 1]) / s
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        s = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2.0
        w = (R[2, 1] - R[1, 2]) / s
        x = 0.25 * s
        y = (R[0, 1] + R[1, 0]) / s
        z = (R[0, 2] + R[2, 0]) / s
    elif R[1, 1] > R[2, 2]:
        s = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2.0
        w = (R[0, 2] - R[2, 0]) / s
        x = (R[0, 1] + R[1, 0]) / s
        y = 0.25 * s
        z = (R[1, 2] + R[2, 1]) / s
    else:
        s = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2.0
        w = (R[1, 0] - R[0, 1]) / s
        x = (R[0, 2] + R[2, 0]) / s
        y = (R[1, 2] + R[2, 1]) / s
        z = 0.25 * s
    n = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
    return [round(x / n, 6), round(y / n, 6), round(z / n, 6), round(w / n, 6)]


def build_neutral_profile(base_profile: dict) -> dict:
    return {
        "meta": {"profile_id": "standard_neutral", "display_name": "标准理想中立态（基准零点）", "clinical_notes": "左右完全对称、生理曲度正常的参考基准姿态。"},
        "anthropometry": dict(base_profile["anthropometry"]),
        "face_and_jaw": {
            "cranial_roll_deg": 0.0, "cranial_yaw_deg": 0.0, "cranial_pitch_deg": 0.0,
            "head_forward_shift_mm": 0.0, "mandible_shift_x_mm": 0.0, "mandible_shift_z_mm": 0.0,
            "mandible_roll_deg": 0.0, "mandible_yaw_deg": 0.0, "jaw_open_deg": 0.0,
            "masseter_volume_left": 1.0, "masseter_volume_right": 1.0, "cheek_asymmetry_mm": 0.0,
            "eye_roll_deg": 0.0, "mouth_roll_deg": 0.0, "nose_deviation_deg": 0.0,
        },
        "cervical": {
            "C1": {"lateral_bend_deg": 0.0, "flexion_deg": -2.0, "axial_rot_deg": 0.0},
            "C2": {"lateral_bend_deg": 0.0, "flexion_deg": -2.5, "axial_rot_deg": 0.0},
            "C3": {"lateral_bend_deg": 0.0, "flexion_deg": -2.8, "axial_rot_deg": 0.0},
            "C4": {"lateral_bend_deg": 0.0, "flexion_deg": -2.8, "axial_rot_deg": 0.0},
            "C5": {"lateral_bend_deg": 0.0, "flexion_deg": -2.5, "axial_rot_deg": 0.0},
            "C6": {"lateral_bend_deg": 0.0, "flexion_deg": -2.2, "axial_rot_deg": 0.0},
            "C7": {"lateral_bend_deg": 0.0, "flexion_deg": -1.8, "axial_rot_deg": 0.0},
        },
        "thoracic": {
            "T1":  {"lateral_bend_deg": 0.0, "flexion_deg": 1.6, "axial_rot_deg": 0.0},
            "T2":  {"lateral_bend_deg": 0.0, "flexion_deg": 2.2, "axial_rot_deg": 0.0},
            "T3":  {"lateral_bend_deg": 0.0, "flexion_deg": 2.8, "axial_rot_deg": 0.0},
            "T4":  {"lateral_bend_deg": 0.0, "flexion_deg": 3.0, "axial_rot_deg": 0.0},
            "T5":  {"lateral_bend_deg": 0.0, "flexion_deg": 3.2, "axial_rot_deg": 0.0},
            "T6":  {"lateral_bend_deg": 0.0, "flexion_deg": 3.0, "axial_rot_deg": 0.0},
            "T7":  {"lateral_bend_deg": 0.0, "flexion_deg": 2.6, "axial_rot_deg": 0.0},
            "T8":  {"lateral_bend_deg": 0.0, "flexion_deg": 2.2, "axial_rot_deg": 0.0},
            "T9":  {"lateral_bend_deg": 0.0, "flexion_deg": 1.8, "axial_rot_deg": 0.0},
            "T10": {"lateral_bend_deg": 0.0, "flexion_deg": 1.2, "axial_rot_deg": 0.0},
            "T11": {"lateral_bend_deg": 0.0, "flexion_deg": 0.8, "axial_rot_deg": 0.0},
            "T12": {"lateral_bend_deg": 0.0, "flexion_deg": 0.4, "axial_rot_deg": 0.0},
        },
        "lumbar": {
            "L1": {"lateral_bend_deg": 0.0, "flexion_deg": -2.5, "axial_rot_deg": 0.0},
            "L2": {"lateral_bend_deg": 0.0, "flexion_deg": -4.0, "axial_rot_deg": 0.0},
            "L3": {"lateral_bend_deg": 0.0, "flexion_deg": -5.5, "axial_rot_deg": 0.0},
            "L4": {"lateral_bend_deg": 0.0, "flexion_deg": -7.0, "axial_rot_deg": 0.0},
            "L5": {"lateral_bend_deg": 0.0, "flexion_deg": -8.0, "axial_rot_deg": 0.0},
        },
        "shoulders": {
            "left":  {"elevation_mm": 0.0, "protraction_mm": 0.0, "internal_rot_deg": 0.0, "winging_deg": 0.0, "abduction_deg": 4.0},
            "right": {"elevation_mm": 0.0, "protraction_mm": 0.0, "internal_rot_deg": 0.0, "winging_deg": 0.0, "abduction_deg": 4.0},
        },
        "pelvis": {"anterior_tilt_deg": 0.0, "lateral_tilt_deg": 0.0, "axial_rot_deg": 0.0, "lateral_shift_mm": 0.0},
        "lower_limbs": {
            "left":  {"leg_length_diff_mm": 0.0, "hip_flex_deg": 0.0, "hip_add_deg": 0.0, "hip_rot_deg": 0.0, "knee_varus_deg": 0.0, "knee_flex_deg": 0.0, "ankle_eversion_deg": 0.0},
            "right": {"leg_length_diff_mm": 0.0, "hip_flex_deg": 0.0, "hip_add_deg": 0.0, "hip_rot_deg": 0.0, "knee_varus_deg": 0.0, "knee_flex_deg": 0.0, "ankle_eversion_deg": 0.0},
        },
    }


def apply_pose_deltas(base_profile: dict, neutral_profile: dict, pose_spec: dict) -> dict:
    out = json.loads(json.dumps(base_profile))
    out["meta"]["profile_id"] = pose_spec["pose_id"]
    out["meta"]["display_name"] = pose_spec["display_name"]
    out["meta"]["clinical_notes"] = pose_spec.get("description", "")
    d = pose_spec.get("deltas", {})

    if "face_and_jaw" in d:
        for k, v in d["face_and_jaw"].items():
            if k in out["face_and_jaw"]:
                out["face_and_jaw"][k] = float(out["face_and_jaw"][k]) + float(v)

    def blend_spine(section: str, scale_key: str, over_lat_key: str = "", lordosis_key: str = ""):
        alpha = float(d.get(scale_key, 0.0))
        over_lat = float(d.get(over_lat_key, 0.0)) if over_lat_key else 0.0
        add_flex = float(d.get(lordosis_key, 0.0)) if lordosis_key else 0.0
        if alpha != 0.0 or over_lat != 0.0 or add_flex != 0.0:
            for seg, vals in out[section].items():
                nvals = neutral_profile[section][seg]
                for axis in ("lateral_bend_deg", "flexion_deg", "axial_rot_deg"):
                    vals[axis] = vals[axis] * (1.0 - alpha) + nvals[axis] * alpha
                vals["lateral_bend_deg"] += over_lat
                vals["flexion_deg"] += add_flex

    blend_spine("cervical", "cervical_scale_to_neutral", "", "cervical_lordosis_add_deg")
    blend_spine("thoracic", "thoracic_scale_to_neutral", "thoracic_overcorrect_lateral_deg")
    blend_spine("lumbar", "lumbar_scale_to_neutral", "lumbar_overcorrect_lateral_deg")

    if "shoulders" in d:
        for side in ("left", "right"):
            if side in d["shoulders"]:
                for k, v in d["shoulders"][side].items():
                    out["shoulders"][side][k] = float(out["shoulders"][side].get(k, 0.0)) + float(v)
    if "pelvis" in d:
        for k, v in d["pelvis"].items():
            out["pelvis"][k] = float(out["pelvis"].get(k, 0.0)) + float(v)
    return out


def solve_skeleton(profile: dict, gender: str = "male") -> Dict[str, dict]:
    """按档案真实身高（默认男性使用 profile.height_cm，女性按比例换算）求解全身 40+ 刚体骨骼节段位姿"""
    is_fem = (gender == "female")
    base_h = float(profile["anthropometry"].get("height_cm", 175.0)) / 100.0
    H = base_h * (1.64 / 1.75) if is_fem else base_h
    s = H / 1.75
    pelvis_w = float(profile["anthropometry"].get("pelvis_width_cm", 30.0)) / 100.0 * (1.06 if is_fem else 1.0)
    shoulder_w = float(profile["anthropometry"].get("shoulder_width_cm", 43.0)) / 100.0 * (0.88 if is_fem else 1.0)

    bones: Dict[str, dict] = {}

    pel = profile["pelvis"]
    pelvis_y = 0.94 * s
    pelvis_pos = np.array([pel["lateral_shift_mm"] / 1000.0, pelvis_y, 0.0], dtype=float)
    pelvis_R = euler_anat(pel["anterior_tilt_deg"], pel["lateral_tilt_deg"], pel["axial_rot_deg"])
    bones["pelvis"] = {"pos": pelvis_pos, "R": pelvis_R}

    sacrum_pos = pelvis_pos + pelvis_R @ np.array([0.0, 0.042 * s, -0.048 * s])
    bones["sacrum"] = {"pos": sacrum_pos, "R": pelvis_R}

    spine_order = (
        [("L5", "lumbar", 0.036), ("L4", "lumbar", 0.036), ("L3", "lumbar", 0.036), ("L2", "lumbar", 0.035), ("L1", "lumbar", 0.034)]
        + [(f"T{i}", "thoracic", 0.029 if i >= 7 else 0.025) for i in range(12, 0, -1)]
        + [(f"C{i}", "cervical", 0.019) for i in range(7, 0, -1)]
    )

    curr_pos = sacrum_pos + pelvis_R @ np.array([0.0, 0.022 * s, 0.012 * s])
    sacral_base_tilt = (16.5 if is_fem else 15.0) + pel["anterior_tilt_deg"] * 0.55
    curr_R = euler_anat(sacral_base_tilt, pel["lateral_tilt_deg"] * 0.35, pel["axial_rot_deg"] * 0.4)

    fj = profile["face_and_jaw"]
    head_fwd_per_c = (fj.get("head_forward_shift_mm", 0.0) / 1000.0) / 7.0

    for seg_name, group_key, seg_h in spine_order:
        ang = profile[group_key][seg_name]
        fem_lordosis = -0.4 if (is_fem and group_key == "lumbar") else 0.0
        local_R = euler_anat(ang["flexion_deg"] + fem_lordosis, ang["lateral_bend_deg"], ang["axial_rot_deg"])
        curr_R = curr_R @ local_R
        step_vec = np.array([0.0, seg_h * s, 0.0])
        if group_key == "cervical":
            step_vec[2] += head_fwd_per_c
        curr_pos = curr_pos + curr_R @ step_vec
        bones[seg_name] = {"pos": curr_pos.copy(), "R": curr_R.copy()}

    t3_p = bones["T3"]["pos"]
    t8_p = bones["T8"]["pos"]
    sternum_pos = 0.5 * (t3_p + t8_p) + bones["T5"]["R"] @ np.array([0.0, 0.01 * s, 0.140 * s])
    bones["sternum"] = {"pos": sternum_pos, "R": bones["T5"]["R"].copy()}

    c1 = bones["C1"]
    skull_R = c1["R"] @ euler_anat(fj["cranial_pitch_deg"], fj["cranial_roll_deg"], fj["cranial_yaw_deg"])
    skull_pos = c1["pos"] + skull_R @ np.array([0.0, 0.088 * s, 0.015 * s])
    bones["skull"] = {"pos": skull_pos, "R": skull_R}

    tmj_center = skull_pos + skull_R @ np.array([0.0, -0.028 * s, 0.018 * s])
    jaw_R = skull_R @ euler_anat(fj["jaw_open_deg"], fj["mandible_roll_deg"], fj["mandible_yaw_deg"])
    jaw_shift = np.array([fj["mandible_shift_x_mm"] / 1000.0, 0.0, fj["mandible_shift_z_mm"] / 1000.0])
    mandible_pos = tmj_center + jaw_R @ np.array([0.0, -0.048 * s, 0.042 * s]) + skull_R @ jaw_shift
    bones["mandible"] = {"pos": mandible_pos, "R": jaw_R}

    t1 = bones["T1"]
    t4 = bones["T4"]
    half_sh = shoulder_w * 0.5
    for side, sign in (("left", 1.0), ("right", -1.0)):
        sh = profile["shoulders"][side]
        elev = sh["elevation_mm"] / 1000.0
        prot = sh["protraction_mm"] / 1000.0
        wing = sh["winging_deg"]
        irot = sh["internal_rot_deg"]
        abd = sh.get("abduction_deg", 4.0)

        clav_origin = t1["pos"] + t1["R"] @ np.array([sign * 0.018 * s, 0.006 * s, 0.105 * s])
        acromion = t1["pos"] + t1["R"] @ np.array([sign * (half_sh * 0.92), 0.015 * s + elev, 0.012 * s + prot])
        clav_mid = 0.5 * (clav_origin + acromion)
        # +X(左, sign=+1) 锁骨抬高需绕 +Z 正转；-X(右, sign=-1) 锁骨抬高需绕 +Z 负转
        clav_tilt_z = sign * math.degrees(math.atan2(elev, half_sh * 0.85))
        clav_R = t1["R"] @ euler_anat(0.0, clav_tilt_z, -sign * math.degrees(math.atan2(prot, half_sh * 0.85)))
        bones[f"clavicle_{side}"] = {"pos": clav_mid, "R": clav_R, "start": clav_origin, "end": acromion}

        scap_pos = t4["pos"] + t4["R"] @ np.array([sign * (half_sh * 0.62), 0.032 * s + elev, -0.058 * s + prot * 0.5])
        scap_R = t4["R"] @ euler_anat(wing * 0.6, clav_tilt_z * 0.6, sign * (wing + prot * 120.0))
        bones[f"scapula_{side}"] = {"pos": scap_pos, "R": scap_R}

        sh_joint = acromion + t1["R"] @ np.array([sign * 0.016 * s, -0.032 * s, 0.0])
        # 肱骨沿 -Y 向下，外展(abduction>0) 需向 +X(左)/-X(右) 偏开，故为 +sign * abd
        hum_R = t1["R"] @ euler_anat(prot * 180.0, sign * abd, -sign * irot)
        elbow = sh_joint + hum_R @ np.array([0.0, -0.305 * s, 0.0])
        bones[f"humerus_{side}"] = {"pos": 0.5 * (sh_joint + elbow), "R": hum_R, "start": sh_joint, "end": elbow}

        fa_R = hum_R @ rot_x(-8.0)
        wrist = elbow + fa_R @ np.array([0.0, -0.255 * s, 0.0])
        bones[f"forearm_{side}"] = {"pos": 0.5 * (elbow + wrist), "R": fa_R, "start": elbow, "end": wrist}

        hand_end = wrist + fa_R @ np.array([0.0, -0.155 * s, 0.0])
        bones[f"hand_{side}"] = {"pos": 0.5 * (wrist + hand_end), "R": fa_R, "start": wrist, "end": hand_end}

    hip_x = pelvis_w * (0.39 if is_fem else 0.375)
    q_extra = 2.2 if is_fem else 0.0
    for side, sign in (("left", 1.0), ("right", -1.0)):
        ll = profile["lower_limbs"][side]
        hip_joint = pelvis_pos + pelvis_R @ np.array([sign * hip_x, -0.052 * s, 0.008 * s])
        fem_len = (0.435 * s) + (ll["leg_length_diff_mm"] / 1000.0) * 0.55
        tib_len = (0.405 * s) + (ll["leg_length_diff_mm"] / 1000.0) * 0.45

        fem_R = euler_anat(ll["hip_flex_deg"], sign * (ll["hip_add_deg"] + q_extra - ll["knee_varus_deg"] * 0.45), -sign * ll["hip_rot_deg"])
        knee = hip_joint + fem_R @ np.array([0.0, -fem_len, 0.0])
        bones[f"femur_{side}"] = {"pos": 0.5 * (hip_joint + knee), "R": fem_R, "start": hip_joint, "end": knee}

        tib_R = fem_R @ euler_anat(-ll["knee_flex_deg"], sign * (ll["knee_varus_deg"] * 0.9 - q_extra * 0.8), 0.0)
        ankle = knee + tib_R @ np.array([0.0, -tib_len, 0.0])
        bones[f"tibia_{side}"] = {"pos": 0.5 * (knee + ankle), "R": tib_R, "start": knee, "end": ankle}

        foot_R = tib_R @ rot_z(sign * ll["ankle_eversion_deg"])
        heel = ankle + foot_R @ np.array([0.0, -0.055 * s, -0.045 * s])
        toe = ankle + foot_R @ np.array([0.0, -0.058 * s, 0.165 * s])
        bones[f"foot_{side}"] = {"pos": 0.5 * (heel + toe), "R": foot_R, "start": heel, "end": toe, "ankle": ankle}

    return bones


def compute_bone_deltas(bones_neutral: Dict[str, dict], bones_target: Dict[str, dict]) -> Dict[str, dict]:
    """
    计算每个骨骼节段相对中立态的增量刚体变换 (dR, dT) 与中立锚点 p0：
    任一中立世界点 X0 变换后的世界点为：X1 = p1 + dR @ (X0 - p0)
    """
    out = {}
    for seg, bn in bones_neutral.items():
        bt = bones_target[seg]
        dR = bt["R"] @ bn["R"].T
        out[seg] = {
            "p0": [round(float(v), 5) for v in bn["pos"]],
            "p1": [round(float(v), 5) for v in bt["pos"]],
            "dq": mat_to_quat(dR),
            "dR": dR,
        }
    return out


def eval_all_zanatomy_muscles(catalog: dict, deltas: Dict[str, dict], profile: dict, gender: str, bones_neutral: Dict[str, dict]) -> Dict[str, dict]:
    """
    对 Z-Anatomy 全部 669 块独立真实肌肉计算精确 3D 缩短/拉长率 ΔL% 与重力代偿紧张度！
    """
    anchor_key = "anchors_female" if gender == "female" else "anchors_male"
    fj = profile["face_and_jaw"]
    pel = profile["pelvis"]
    head_fwd = float(fj.get("head_forward_shift_mm", 0.0))

    results = {}
    for mid, m in catalog["muscles"].items():
        anc = m[anchor_key]
        p0_s = np.array(anc["start"], dtype=float)
        p0_e = np.array(anc["end"], dtype=float)
        l0 = float(np.linalg.norm(p0_e - p0_s))
        if l0 < 1e-4:
            l0 = 0.01

        seg_s, seg_m, seg_e = sanitize_muscle_segments(
            m["name_en"], m["side"], m["seg_start"], m["seg_mid"], m["seg_end"], p0_s, p0_e, bones_neutral
        )
        ds = deltas.get(seg_s, deltas["pelvis"])
        de = deltas.get(seg_e, deltas["pelvis"])

        # 用两端的真实骨骼增量刚体变换分别计算变形后的起止点
        p1_s = np.array(ds["p1"]) + ds["dR"] @ (p0_s - np.array(ds["p0"]))
        p1_e = np.array(de["p1"]) + de["dR"] @ (p0_e - np.array(de["p0"]))
        l1 = float(np.linalg.norm(p1_e - p1_s))

        delta_pct = (l1 - l0) / l0 * 100.0
        low_en = m["name_en"].lower()

        # 识别非主动收缩的滑囊/腱鞘/支持带等附属解剖结构：3D模型保留100%完整，但压平虚假伸缩值避免霸占肌肉榜
        is_accessory = any(k in low_en for k in ("bursa", "retinaculum", "tendon sheath", "fibrous sheath", "aponeurosis", "fascia", "septum", "ligament", "tarsus", "tendinous ring"))
        if is_accessory:
            delta_pct *= 0.12

        # 对极短小微细肌（l0 < 30mm）做数值阻尼，防止跨两节段坐标差造成虚假 ±18% 爆表
        if l0 < 0.030:
            delta_pct *= (l0 / 0.030) * 0.55

        # 若为单节段内微细面部表情肌（起止在同一颅骨节点），按对应脸歪对称参数直接建模真实牵张/短缩
        if seg_s == seg_e and m["region"] == "face_jaw":
            sgn = 1.0 if m["side"] == "left" else (-1.0 if m["side"] == "right" else 0.0)
            if any(k in low_en for k in ("frontalis", "corrugator", "orbicularis oculi", "supercilii", "procerus")):
                delta_pct = -sgn * fj["eye_roll_deg"] * 1.4
            elif any(k in low_en for k in ("orbicularis oris", "levator labii", "depressor labii", "mentalis", "anguli", "zygomatic", "risorius", "buccinator")):
                delta_pct = -sgn * fj["mouth_roll_deg"] * 1.6 + sgn * fj["mandible_shift_x_mm"] * 0.65
            elif any(k in low_en for k in ("nasalis", "septi")):
                delta_pct = -sgn * fj["nose_deviation_deg"] * 1.3
            elif any(k in low_en for k in ("auricularis", "temporoparietalis")):
                delta_pct = -sgn * fj["cranial_roll_deg"] * 1.2

        # 咬肌/颞肌/翼外肌叠加临床脸歪与偏侧咀嚼权重（真实体现大小脸紧绷侧）
        if "masseter" in low_en or "temporalis" in low_en:
            vol = fj["masseter_volume_left"] if m["side"] == "left" else fj["masseter_volume_right"]
            delta_pct -= (vol - 1.0) * (24.0 if "masseter" in low_en else 12.0)

        # 限制合理生理变化区间
        delta_pct = max(-14.5, min(14.5, delta_pct))

        # 重力与代偿静力紧张度（0~100）
        tension = 50.0 + (-delta_pct * 4.2)
        locked_long_bonus = 0.0
        if any(k in low_en for k in ("trapezius", "rhomboid")) and delta_pct > 1.2:
            locked_long_bonus += 18.0 + delta_pct * 2.4
        if any(k in low_en for k in ("biceps femoris", "semitendinosus", "semimembranosus")) and pel["anterior_tilt_deg"] > 4.0 and delta_pct > 0.6:
            locked_long_bonus += 22.0 + pel["anterior_tilt_deg"] * 1.3
        if any(k in low_en for k in ("iliocostalis", "longissimus", "spinalis", "erector", "multifidus")) and delta_pct > 1.0:
            locked_long_bonus += 16.0 + delta_pct * 2.8
        if any(k in low_en for k in ("splenius", "semispinalis", "rectus capitis posterior", "obliquus capitis")) and head_fwd > 8.0:
            locked_long_bonus += head_fwd * 0.75

        tension = max(5.0, min(98.0, tension + locked_long_bonus))

        if delta_pct <= -2.2:
            st_code, st_zh = "short_tight", "显著缩短 · 偏紧（优先放松拉伸）"
        elif delta_pct <= -0.8:
            st_code, st_zh = "mild_short", "轻度缩短 · 偏紧"
        elif delta_pct >= 2.2 and locked_long_bonus >= 15.0:
            st_code, st_zh = "long_tight", "被拉长且代偿紧张（长而紧，先稳后练、慎猛拉）"
        elif delta_pct >= 2.2:
            st_code, st_zh = "long_weak", "显著拉长 · 偏弱（建议激活强化）"
        elif delta_pct >= 0.8:
            st_code, st_zh = "mild_long", "轻度拉长"
        else:
            st_code, st_zh = "balanced", "接近中立平衡"

        results[mid] = [
            round(delta_pct, 2),       # 0: delta_pct
            round(tension, 1),         # 1: tension_index
            round(l1 * 1000.0, 1),     # 2: length_mm
            round(l0 * 1000.0, 1),     # 3: neutral_mm
            st_code,                   # 4: status_code
            st_zh,                     # 5: status_zh
        ]
    return results


def build_auto_desc(m: dict) -> str:
    reg_zh = {
        "face_jaw": "面部/颅颌面", "neck": "颈部", "shoulder_arm": "肩带与上肢",
        "spine_core": "脊柱与胸腹核心", "pelvis_hip": "骨盆与髋部", "legs_feet": "下肢与足踝"
    }.get(m["region"], "全身")
    lay_zh = {"superficial": "表层", "mid": "中层", "deep": "深层"}.get(m["layer"], "中层")
    return f"TA2 标准解剖分件（{m['name_en']}），位于{reg_zh}{lay_zh}，跨越骨骼节段 {m['seg_start']} ↔ {m['seg_end']}，随全身力线与关节位姿实时伸缩。"


def generate_markdown_report(catalog: dict, male_metrics: dict, profile: dict, opensim_status: dict) -> str:
    OUTPUT_REPORT_DIR.mkdir(parents=True, exist_ok=True)
    rows = []
    for mid, m in catalog["muscles"].items():
        low_en = m["name_en"].lower()
        if any(k in low_en for k in ("bursa", "retinaculum", "tendon sheath", "fibrous sheath", "tendinous ring", "tarsus")):
            continue
        arr = male_metrics[mid]
        rows.append({"id": mid, **m, "delta_pct": arr[0], "tension_index": arr[1], "status_zh": arr[5]})

    top_short = sorted(rows, key=lambda r: r["delta_pct"])[:20]
    top_long = sorted(rows, key=lambda r: r["delta_pct"], reverse=True)[:20]

    region_zh = {"face_jaw": "面部/颅颌", "neck": "颈部", "shoulder_arm": "肩带/上肢", "spine_core": "脊柱/核心", "pelvis_hip": "骨盆/髋部", "legs_feet": "下肢/足踝"}
    layer_zh = {"superficial": "表层", "mid": "中层", "deep": "深层", "fascia": "筋膜/附属"}

    lines = [
        f"# 全身 100% 完整肌肉（共 {len(rows)} 块 TA2 独立骨骼肌）失衡分析报告",
        "",
        f"- **档案版本**：`{profile['meta']['profile_id']}`（生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')}）",
        f"- **解剖网格来源**：Z-Anatomy / BodyParts3D（CC BY-SA 4.0），含 **男性 + 女性双套完整模型**",
        f"- **底层求解环境**：`{opensim_status['engine_label']}`",
        "",
        "## 一、最明显缩短/紧张肌群 Top 20（优先放松与拉伸）",
        "| 排名 | 肌肉（中文） | 英文解剖名 | 区域 | 层级 | ΔL% | 紧张度 | 状态 |",
        "| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |",
    ]
    for i, r in enumerate(top_short, 1):
        lines.append(f"| {i} | **{r['name_zh']}** | {r['name_en']} | {region_zh[r['region']]} | {layer_zh[r['layer']]} | `{r['delta_pct']:+.2f}%` | {r['tension_index']} | {r['status_zh']} |")

    lines += [
        "",
        "## 二、最明显被拉长肌群 Top 20（警惕代偿或评估强化）",
        "| 排名 | 肌肉（中文） | 英文解剖名 | 区域 | 层级 | ΔL% | 紧张度 | 状态 |",
        "| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |",
    ]
    for i, r in enumerate(top_long, 1):
        lines.append(f"| {i} | **{r['name_zh']}** | {r['name_en']} | {region_zh[r['region']]} | {layer_zh[r['layer']]} | `{r['delta_pct']:+.2f}%` | {r['tension_index']} | {r['status_zh']} |")

    out_md = OUTPUT_REPORT_DIR / "muscle_balance_report.md"
    out_md.write_text("\n".join(lines), encoding="utf-8")
    return str(out_md)


def detect_opensim_status() -> dict:
    opensim_installed, opensim_ver = False, None
    try:
        import opensim as osim  # type: ignore
        opensim_installed = True
        opensim_ver = getattr(osim, "__version__", "4.x")
    except Exception:
        pass
    simtk_osim = list(SIMTK_DIR.rglob("*.osim")) if SIMTK_DIR.exists() else []
    label = f"OpenSim {opensim_ver} 就绪 + Z-Anatomy 100% 全量 669 肌束男女双模型求解器" if opensim_installed else "Z-Anatomy 100% 全量 669 肌束男女双模型求解器"
    return {"opensim_installed": opensim_installed, "opensim_version": opensim_ver, "simtk_ready": len(simtk_osim) > 0, "engine_label": label}


def main():
    if not PROFILE_PATH.exists() or not CATALOG_PATH.exists():
        print(f"[ERROR] 缺少个人档案或 Z-Anatomy 目录: {PROFILE_PATH} / {CATALOG_PATH}", file=sys.stderr)
        sys.exit(1)

    my_profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
    neutral_profile = build_neutral_profile(my_profile)
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    opensim_status = detect_opensim_status()

    # 收集所有要计算的姿态配置
    pose_profiles = [("neutral", neutral_profile), ("current", my_profile)]
    if POSES_DIR.exists():
        for pfile in sorted(POSES_DIR.glob("pose_*.json")):
            pspec = json.loads(pfile.read_text(encoding="utf-8"))
            pose_profiles.append((pspec["pose_id"], apply_pose_deltas(my_profile, neutral_profile, pspec)))

    from opensim_exercise_solver import OpenSimBiomechEngine, match_opensim_key
    engine = OpenSimBiomechEngine()
    simulated = {}
    for pid,p in pose_profiles:
        pel=p["pelvis"]
        row=dict(pelvis_tilt=-pel["anterior_tilt_deg"],pelvis_list=pel["lateral_tilt_deg"],
                 pelvis_rotation=pel["axial_rot_deg"])
        for coord,field,sign in [("lumbar_extension","flexion_deg",-1),("lumbar_bending","lateral_bend_deg",1),
                                 ("lumbar_rotation","axial_rot_deg",1)]:
            row[coord]=sign*sum(v[field]-neutral_profile[group][key][field] for group in ("lumbar","thoracic")
                                for key,v in p[group].items())
        for side in ("left","right"):
            leg=p["lower_limbs"][side]
            sh=p["shoulders"][side]
            values=dict(hip_flexion=leg["hip_flex_deg"],hip_adduction=leg["hip_add_deg"],
                        hip_rotation=leg["hip_rot_deg"],knee_angle=leg["knee_flex_deg"],
                        subtalar_angle=-leg["ankle_eversion_deg"],arm_add=-sh.get("abduction_deg",4),
                        arm_rot=sh["internal_rot_deg"],arm_flex=-sh["protraction_mm"]*.18,elbow_flex=8)
            row.update({k+"_"+side[0]:v for k,v in values.items()})
        simulated[pid]=engine.eval_frame_opensim(row)
    genders_out = {}
    bones_my_male = None
    male_current_metrics = None

    bones_neutral_male_ref = None
    for gender in ("male", "female"):
        bones_neutral = solve_skeleton(neutral_profile, gender=gender)
        if gender == "male":
            bones_neutral_male_ref = bones_neutral
        states_g = {}
        for pid, prof in pose_profiles:
            b_pose = solve_skeleton(prof, gender=gender)
            if gender == "male" and pid == "current":
                bones_my_male = b_pose
            deltas_raw = compute_bone_deltas(bones_neutral, b_pose)
            m_metrics = eval_all_zanatomy_muscles(catalog, deltas_raw, prof, gender=gender, bones_neutral=bones_neutral)
            if gender == "male" and pid == "current":
                male_current_metrics = m_metrics

            for mid,m in catalog["muscles"].items():
                key=match_opensim_key(m["name_en"],m["side"])
                om=simulated[pid].get(key)
                if om:
                    arr=m_metrics[mid]
                    arr[0]=om["delta_pct"]
                    arr[2:6]=[om["length_mm"],om["neutral_mm"],"opensim","OpenSim 4.5.2 · 肌腱单元长度"]
                    arr.append(dict(om,is_opensim=1,model_key=key))
            # 序列化给前端（去掉 numpy dR 仅留 p0/p1/dq）
            deltas_ser = {k: {"p0": v["p0"], "p1": v["p1"], "dq": v["dq"]} for k, v in deltas_raw.items()}
            states_g[pid] = {
                "id": pid,
                "name": prof["meta"].get("display_name", pid),
                "description": prof["meta"].get("clinical_notes", ""),
                "face_and_jaw": prof["face_and_jaw"],
                "bone_deltas": deltas_ser,
                "muscles": m_metrics,
            }
        genders_out[gender] = {"states": states_g}

    # 构建精简目录（全部 277+ 骨骼 + 669 肌肉）
    bones_cat = {
        bid: {"seg": b["segment"], "cart": b["is_cartilage"], "raw": b["raw_name"]}
        for bid, b in catalog["bones"].items()
    }
    muscles_cat = []
    for mid, m in catalog["muscles"].items():
        am = m["anchors_male"]
        af = m["anchors_female"]
        seg_s, seg_m, seg_e = sanitize_muscle_segments(
            m["name_en"], m["side"], m["seg_start"], m["seg_mid"], m["seg_end"],
            am["start"], am["end"], bones_neutral_male_ref
        )
        new_layer = classify_anatomy_layer(m["name_en"])
        muscles_cat.append({
            "id": mid,
            "name_zh": m["name_zh"],
            "name_en": m["name_en"],
            "group_key": m["group_key"],
            "side": m["side"],
            "region": m["region"],
            "layer": new_layer,
            "seg_start": seg_s,
            "seg_mid": seg_m,
            "seg_end": seg_e,
            "anc_m": [round(float(v), 4) for v in (*am["start"], *am["end"])],
            "anc_f": [round(float(v), 4) for v in (*af["start"], *af["end"])],
            "desc": build_auto_desc({**m, "seg_start": seg_s, "seg_end": seg_e}),
        })

    payload = {
        "schema_version": "2.0-zanatomy-dual",
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "profile_meta": my_profile["meta"],
        "anthropometry": my_profile["anthropometry"],
        "engine_status": opensim_status,
        "bones_catalog": bones_cat,
        "muscle_catalog": muscles_cat,
        "genders": genders_out,
    }

    VIEWER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    json_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    (VIEWER_DATA_DIR / "twin_data.json").write_text(json_text, encoding="utf-8")
    if VIEWER_DIST_DATA_DIR.parent.exists():
        VIEWER_DIST_DATA_DIR.mkdir(parents=True, exist_ok=True)
        (VIEWER_DIST_DATA_DIR / "twin_data.json").write_text(json_text, encoding="utf-8")

    report_path = generate_markdown_report(catalog, male_current_metrics, my_profile, opensim_status)

    print(f"[OK] V7 全量编译完成！骨骼={len(bones_cat)} 块 | 独立肌肉={len(muscles_cat)} 块 | 双性别(男+女) × {len(pose_profiles)} 套姿态")
    print(f"[OK] twin_data.json 大小: {len(json_text)/1024/1024:.2f} MB")
    print(f"[OK] 全量分析报告: {report_path}")


if __name__ == "__main__":
    main()
