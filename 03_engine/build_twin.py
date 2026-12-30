# -*- coding: utf-8 -*-
"""
全身肌肉骨骼数字孪生编译与生物力学计算引擎（男女双模型）
"""

import json
import math
import sys
import argparse
import os
from datetime import datetime
from pathlib import Path
from typing import Dict, List

import numpy as np

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))
from anatomy_attachments import prepare_catalog
from anatomy_zh_dict import bone_name_zh

ROOT = ENGINE_DIR.parent
PROFILE_PATH = ROOT / "02_profiles" / "my_body.example.json"
POSES_DIR = ROOT / "02_profiles" / "poses"
CATALOG_PATH = ROOT / "_runtime" / "assets" / "z_anatomy" / "zanatomy_catalog.json"
VIEWER_DATA_DIR = ROOT / "04_viewer" / "public" / "data"
VIEWER_DIST_DATA_DIR = ROOT / "04_viewer" / "dist" / "data"
OUTPUT_REPORT_DIR = ROOT / "05_outputs" / "reports"
ASSETS_DIR = Path(os.environ.get("TWIN_ASSETS", ROOT / "_runtime" / "assets")).resolve()
SIMTK_DIR = ASSETS_DIR / "simtk"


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


FEMALE_Q_EXTRA_DEG = 2.2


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
        scap_R = t4["R"] @ euler_anat(wing * 0.6, clav_tilt_z * 0.6, -sign * (wing + prot * 120.0))
        bones[f"scapula_{side}"] = {"pos": scap_pos, "R": scap_R}

        sh_joint = acromion + t1["R"] @ np.array([sign * 0.016 * s, -0.032 * s, 0.0])
        # 肱骨沿 -Y 向下，外展(abduction>0) 需向 +X(左)/-X(右) 偏开，故为 +sign * abd
        hum_R = t1["R"] @ euler_anat(-prot * 180.0, sign * abd, -sign * irot)
        elbow = sh_joint + hum_R @ np.array([0.0, -0.305 * s, 0.0])
        bones[f"humerus_{side}"] = {"pos": 0.5 * (sh_joint + elbow), "R": hum_R, "start": sh_joint, "end": elbow}

        fa_R = hum_R @ rot_x(-sh.get("elbow_flex_deg", 8.0))
        wrist = elbow + fa_R @ np.array([0.0, -0.255 * s, 0.0])
        bones[f"forearm_{side}"] = {"pos": 0.5 * (elbow + wrist), "R": fa_R, "start": elbow, "end": wrist}

        # Static stance has no independent radioulnar rotation.
        bones[f"ulna_{side}"] = dict(bones[f"forearm_{side}"])
        hand_end = wrist + fa_R @ np.array([0.0, -0.155 * s, 0.0])
        bones[f"hand_{side}"] = {"pos": 0.5 * (wrist + hand_end), "R": fa_R, "start": wrist, "end": hand_end}

    hip_x = pelvis_w * (0.39 if is_fem else 0.375)
    q_extra = FEMALE_Q_EXTRA_DEG if is_fem else 0.0
    for side, sign in (("left", 1.0), ("right", -1.0)):
        ll = profile["lower_limbs"][side]
        hip_joint = pelvis_pos + pelvis_R @ np.array([sign * hip_x, -0.052 * s, 0.008 * s])
        fem_len = (0.435 * s) + (ll["leg_length_diff_mm"] / 1000.0) * 0.55
        tib_len = (0.405 * s) + (ll["leg_length_diff_mm"] / 1000.0) * 0.45

        # The local long axis points down. Positive flexion advances the
        # knee, adduction moves it medially, varus moves it laterally.
        varus = ll["knee_varus_deg"]
        fem_coronal = sign * (-ll["hip_add_deg"] + .45 * varus - q_extra)
        fem_R = pelvis_R @ euler_anat(-ll["hip_flex_deg"], fem_coronal, -sign * ll["hip_rot_deg"])
        knee = hip_joint + fem_R @ np.array([0.0, -fem_len, 0.0])
        bones[f"femur_{side}"] = {"pos": 0.5 * (hip_joint + knee), "R": fem_R, "start": hip_joint, "end": knee}

        # Varus is a relative knee rotation. Q specifies the *resulting*
        # shin tilt. Cancel the inherited -Q before applying +0.8 Q.
        tib_coronal = sign * (-.9 * varus + q_extra + .8 * q_extra)
        tib_R = fem_R @ euler_anat(ll["knee_flex_deg"], tib_coronal, 0.0)
        ankle = knee + tib_R @ np.array([0.0, -tib_len, 0.0])
        bones[f"tibia_{side}"] = {"pos": 0.5 * (knee + ankle), "R": tib_R, "start": knee, "end": ankle}

        foot_R = tib_R @ rot_z(sign * ll["ankle_eversion_deg"])
        heel = ankle + foot_R @ np.array([0.0, -0.055 * s, -0.045 * s])
        toe = ankle + foot_R @ np.array([0.0, -0.058 * s, 0.165 * s])
        bones[f"foot_{side}"] = {"pos": 0.5 * (heel + toe), "R": foot_R, "start": heel, "end": toe, "ankle": ankle}

    return bones


# GLB coordinates in metres, ipsilateral positive lateral distance.
REST_JOINTS = {
    "male": dict(hip=[.078,.881,-.030], knee=[.088,.444,-.047], ankle=[.075,.068,-.049],
                 shoulder=[.180,1.415,-.043], elbow=[.228,1.128,-.044],
                 wrist=[.260,.880,0.], grip=[.278,.798,.044]),
    "female": dict(hip=[.060,.827,-.029], knee=[.068,.413,-.044], ankle=[.067,.064,-.046],
                   shoulder=[.146,1.325,-.038], elbow=[.190,1.055,-.036],
                   wrist=[.282,.825,-.003], grip=[.296,.747,.037]),
}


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


def mesh_joints(catalog, gender):
    """Read paired TMJ centres and vertebral landmarks from the neutral GLB catalogue."""
    centers = {b["raw_name"]: np.array(b["center_" + gender]) for b in catalog["bones"].values()}
    discs = [v for name, v in centers.items() if name.startswith("Articular disc of temporomandibular joint.")]
    if len(discs) != 2:
        raise ValueError("Expected both TMJ discs")
    points = {"tmj": np.mean(discs, axis=0), "sacrum": centers["Sacrum"],
              "C1": centers["Atlas (C1)"], "C2": centers["Axis (C2)"]}
    for name, v in centers.items():
        if name.startswith("Vertebra "):
            points[name.split()[-1]] = v
    return points


def jaw_transform(head, landmarks, fj):
    """Hinge at the paired disc midpoint. Shifts follow the skull axes."""
    pivot = landmarks["tmj"]
    shift = np.array([fj["mandible_shift_x_mm"], 0., fj["mandible_shift_z_mm"]]) * .001
    R = head["dR"]
    pos = head["p1"] + R @ (pivot - head["p0"] + shift)
    jaw = R @ euler_anat(fj["jaw_open_deg"], fj["mandible_roll_deg"], fj["mandible_yaw_deg"])
    return pivot, pos, jaw


def retarget_static(deltas, profile, gender, landmarks):
    """Transfer joint rotations to mesh pivots. A profile in metres and the two
    neutral GLBs have different heights. Do not rotate a mesh about a profile
    centre that is tens of millimetres away from the corresponding joint.
    """
    rest = REST_JOINTS[gender]
    def put(k, p0, p1, R):
        deltas[k] = dict(p0=p0.tolist(), p1=p1.tolist(), dR=R, dq=mat_to_quat(R))

    def child(k, parent, pivot, extra=0.):
        d = deltas[parent]
        end = d["p1"] + d["dR"] @ (pivot - d["p0"]) + extra
        put(k, pivot, end, deltas[k]["dR"])

    pelvis = np.array([0., *rest["hip"][1:]])
    shift = np.array([profile["pelvis"]["lateral_shift_mm"] * .001, 0., 0.])
    put("pelvis", pelvis, pelvis + shift, deltas["pelvis"]["dR"])
    child("sacrum", "pelvis", landmarks["sacrum"])
    parent = "sacrum"
    fj = profile["face_and_jaw"]
    for prefix, count in (("L", 5), ("T", 12), ("C", 7)):
        for i in range(count, 0, -1):
            key = prefix + str(i)
            forward = deltas[key]["dR"][:, 2] * fj["head_forward_shift_mm"] / 7000. if prefix == "C" else 0.
            child(key, parent, landmarks[key], forward)
            parent = key
    child("sternum", "T5", landmarks["T5"])
    child("skull", "C1", landmarks["C1"])
    put("mandible", *jaw_transform(deltas["skull"], landmarks, fj))
    for side, sign in (("left", 1.), ("right", -1.)):
        suffix = "_" + side
        def joint(name):
            return np.array(rest[name]) * [sign, 1., 1.]
        sh = profile["shoulders"][side]
        offset = deltas["T1"]["dR"] @ np.array([0., sh["elevation_mm"], sh["protraction_mm"]]) * .001
        # The acromion is the shared pivot of the shoulder girdle and humerus.
        for seg in ("clavicle", "scapula", "humerus"):
            child(seg + suffix, "T1", joint("shoulder"), offset)
        for seg in ("forearm", "ulna"):
            child(seg + suffix, "humerus" + suffix, joint("elbow"))
        child("hand" + suffix, "forearm" + suffix, joint("wrist"))
        child("femur" + suffix, "pelvis", joint("hip"))
        diff = profile["lower_limbs"][side]["leg_length_diff_mm"] / 1000.
        for seg, parent, start, end, fraction in (("tibia", "femur", "hip", "knee", .55),
                                                  ("foot", "tibia", "knee", "ankle", .45)):
            axis = deltas[parent + suffix]["dR"] @ (joint(end) - joint(start))
            child(seg + suffix, parent + suffix, joint(end), axis / np.linalg.norm(axis) * diff * fraction)
    return deltas


def rigid_lengths(m, deltas, gender):
    """Neutral and transformed anchor distances in metres, without gain or clipping."""
    a = m["anchors_" + gender]
    start, end = np.array(a["start"]), np.array(a["end"])
    ds, de = deltas[m["seg_start"]], deltas[m["seg_end"]]
    l0 = float(np.linalg.norm(end - start))
    if l0 <= 0.:
        raise ValueError("Coincident anchors: " + m["name_en"])
    u = ds["p1"] + ds["dR"] @ (start - ds["p0"])
    v = de["p1"] + de["dR"] @ (end - de["p0"])
    l1 = float(np.linalg.norm(v - u))
    if ds is de:
        if not math.isclose(l1, l0, rel_tol=1e-11, abs_tol=1e-12):
            raise ArithmeticError("Non-rigid segment: " + m["name_en"])
        l1 = l0
    return l0, l1


def static_opensim_row(p, neutral_profile):
    """OpenSim uses X forward, Y up and Z right. Protraction is in mm."""
    pel = p["pelvis"]
    row = dict(pelvis_tilt=-pel["anterior_tilt_deg"], pelvis_list=pel["lateral_tilt_deg"],
               pelvis_rotation=pel["axial_rot_deg"], pelvis_tz=-pel["lateral_shift_mm"] * .001)
    for coord, field, sign in (("lumbar_extension", "flexion_deg", -1),
                               ("lumbar_bending", "lateral_bend_deg", 1),
                               ("lumbar_rotation", "axial_rot_deg", 1)):
        row[coord] = sign * sum(v[field] - neutral_profile[g][key][field]
                                for g in ("lumbar", "thoracic") for key, v in p[g].items())
    for side in ("left", "right"):
        leg = p["lower_limbs"][side]
        sh = p["shoulders"][side]
        values = dict(hip_flexion=leg["hip_flex_deg"], hip_adduction=leg["hip_add_deg"],
                      hip_rotation=leg["hip_rot_deg"], knee_angle=leg["knee_flex_deg"],
                      subtalar_angle=-leg["ankle_eversion_deg"], arm_add=-sh.get("abduction_deg", 4),
                      arm_rot=sh["internal_rot_deg"], arm_flex=sh["protraction_mm"] * .18,
                      elbow_flex=sh.get("elbow_flex_deg", 8.))
        row.update({k + "_" + side[0]: v for k, v in values.items()})
    return row


def eval_all_zanatomy_muscles(catalog: dict, deltas: Dict[str, dict], profile: dict, gender: str, bones_neutral: Dict[str, dict]) -> Dict[str, dict]:
    """
    计算两端刚体锚点距离变化。历史紧张度是独立的显示指标，不参与 ΔL% 或 OpenSim 优化。
    """
    fj = profile["face_and_jaw"]
    pel = profile["pelvis"]
    head_fwd = float(fj.get("head_forward_shift_mm", 0.0))

    results = {}
    for mid, m in catalog["muscles"].items():
        l0, l1 = rigid_lengths(m, deltas, gender)
        if m["layer"] == "fascia":
            # Preserve the geometric distances for registration checks only.
            results[mid] = [0.0, 0.0, round(l1 * 1000.0, 1), round(l0 * 1000.0, 1),
                            "accessory", "非收缩附属结构"]
            continue
        delta_pct = (l1 - l0) / l0 * 100.0
        low_en = m["name_en"].lower()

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
    if m["layer"] == "fascia":
        return f"{reg_zh}附属结构。随关联骨段运动，未估算激活度或肌力。"
    if m["seg_start"] == m["seg_end"]:
        return f"{reg_zh} · 两端在模型内同属 {m['seg_start']}。"
    name = m["name_en"].lower()
    proxy = ""
    if any(k in name for k in ("bucinator", "buccinator", "mentalis", "depressor anguli",
                               "depressor labii", "risorius", "platysma")):
        proxy = "软组织端以相邻骨段代理，未模拟表情或皮肤张力。"
    elif any(k in name for k in ("digastric", "hyoid", "glossus", "arytenoid",
                                 "cricothyroid", "pharynge", "sternothyroid")):
        proxy = "舌骨或咽喉组织随邻近骨段运动，未求解独立吞咽或发声。"
    return f"{reg_zh} · 模型锚点 {m['seg_start']} ↔ {m['seg_end']}。{proxy}"


def generate_markdown_report(catalog: dict, male_metrics: dict, profile: dict, opensim_status: dict) -> str:
    OUTPUT_REPORT_DIR.mkdir(parents=True, exist_ok=True)
    rows = []
    for mid, m in catalog["muscles"].items():
        if m["layer"] == "fascia":
            continue
        arr = male_metrics[mid]
        rows.append({"id": mid, **m, "delta_pct": arr[0], "tension_index": arr[1], "status_zh": arr[5]})

    top_short = sorted(rows, key=lambda r: r["delta_pct"])[:20]
    top_long = sorted(rows, key=lambda r: r["delta_pct"], reverse=True)[:20]

    region_zh = {"face_jaw": "面部/颅颌", "neck": "颈部", "shoulder_arm": "肩带/上肢", "spine_core": "脊柱/核心", "pelvis_hip": "骨盆/髋部", "legs_feet": "下肢/足踝"}
    layer_zh = {"superficial": "表层", "mid": "中层", "deep": "深层", "fascia": "筋膜/附属"}

    lines = [
        f"# 骨骼肌几何指标（共 {len(rows)} 块 TA2 独立骨骼肌）演示报告",
        "",
        f"- **档案版本**：`{profile['meta']['profile_id']}`（生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')}）",
        f"- **解剖网格来源**：Z-Anatomy / BodyParts3D（CC BY-SA 4.0），含 **男性 + 女性双套完整模型**",
        f"- **底层求解环境**：`{opensim_status['engine_label']}`",
        "",
        "## 一、最明显缩短/紧张肌群 Top 20",
        "| 排名 | 肌肉（中文） | 英文解剖名 | 区域 | 层级 | ΔL% | 紧张度 | 状态 |",
        "| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |",
    ]
    for i, r in enumerate(top_short, 1):
        lines.append(f"| {i} | **{r['name_zh']}** | {r['name_en']} | {region_zh[r['region']]} | {layer_zh[r['layer']]} | `{r['delta_pct']:+.2f}%` | {r['tension_index']} | {r['status_zh']} |")

    lines += [
        "",
        "## 二、最明显被拉长肌群 Top 20",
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
    models = ("RajagopalLaiUhlrich2023.osim", "MoBL_ARMS_millard.osim")
    ready = opensim_ver == "4.5.2" and all((SIMTK_DIR / m).is_file() for m in models)
    label = ("OpenSim 4.5.2 + " if ready else "几何估算 · ") + "Z-Anatomy 男女双模型"
    return {"opensim_installed": opensim_installed, "opensim_version": opensim_ver, "simtk_ready": ready, "engine_label": label}


def main():
    parser = argparse.ArgumentParser(description="从示例或显式指定的 JSON 构建静态体态")
    parser.add_argument("--profile", type=Path, default=PROFILE_PATH)
    parser.add_argument("--output-dir", type=Path, help="仅写入指定的数据目录")
    parser.add_argument("--data-only", action="store_true", help="仅生成 public 下的数据")
    args = parser.parse_args()
    my_profile = json.loads(args.profile.read_text(encoding="utf-8-sig"))
    neutral_profile = build_neutral_profile(my_profile)
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    prepare_catalog(catalog, solve_skeleton(neutral_profile))
    opensim_status = detect_opensim_status()

    # 收集所有要计算的姿态配置
    pose_profiles = [("neutral", neutral_profile), ("example", my_profile)]
    if POSES_DIR.exists():
        for pfile in sorted(POSES_DIR.glob("pose_*.json")):
            pspec = json.loads(pfile.read_text(encoding="utf-8"))
            pose_profiles.append((pspec["pose_id"], apply_pose_deltas(my_profile, neutral_profile, pspec)))

    from opensim_exercise_solver import OpenSimBiomechEngine, match_opensim_key
    engine = OpenSimBiomechEngine() if opensim_status["simtk_ready"] else None
    simulated = {}
    for pid,p in pose_profiles:
        row = static_opensim_row(p, neutral_profile)
        simulated[pid] = engine.eval_frame_opensim(row) if engine else {}
    genders_out = {}
    male_example_metrics = None

    for gender in ("male", "female"):
        bones_neutral = solve_skeleton(neutral_profile, gender=gender)
        landmarks = mesh_joints(catalog, gender)
        states_g = {}
        for pid, prof in pose_profiles:
            b_pose = solve_skeleton(prof, gender=gender)
            deltas_raw = retarget_static(compute_bone_deltas(bones_neutral, b_pose), prof, gender, landmarks)
            m_metrics = eval_all_zanatomy_muscles(catalog, deltas_raw, prof, gender=gender, bones_neutral=bones_neutral)
            if gender == "male" and pid == "example":
                male_example_metrics = m_metrics

            for mid,m in catalog["muscles"].items():
                if m["layer"] == "fascia":
                    continue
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

    # 构建精简目录（全部骨骼、肌肉与附属结构）
    bones_cat = {
        bid: {"seg": b["segment"], "cart": b["is_cartilage"], "raw": b["raw_name"], "name_zh": bone_name_zh(b["raw_name"])}
        for bid, b in catalog["bones"].items()
    }
    muscles_cat = []
    for mid, m in catalog["muscles"].items():
        am = m["anchors_male"]
        af = m["anchors_female"]
        seg_s, seg_m, seg_e = m["seg_start"], m["seg_mid"], m["seg_end"]
        muscles_cat.append({
            "id": mid,
            "name_zh": m["name_zh"],
            "name_en": m["name_en"],
            "group_key": m["group_key"],
            "side": m["side"],
            "region": m["region"],
            "layer": m["layer"],
            "seg_start": seg_s,
            "seg_mid": seg_m,
            "seg_end": seg_e,
            "anc_m": [float(v) for v in (*am["start"], *am["end"])],
            "anc_f": [float(v) for v in (*af["start"], *af["end"])],
            "desc": build_auto_desc(m),
        })

    payload = {
        "schema_version": "2.0-zanatomy-dual",
        "profile_meta": my_profile["meta"],
        "anthropometry": my_profile["anthropometry"],
        "engine_status": opensim_status,
        "bones_catalog": bones_cat,
        "muscle_catalog": muscles_cat,
        "rest_joints": REST_JOINTS,
        "genders": genders_out,
        "profile_params": dict(pose_profiles),
    }

    out = args.output_dir or VIEWER_DATA_DIR
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
    (out / "twin_data.json").write_text(text, encoding="utf-8")
    if not args.output_dir and not args.data_only:
        if VIEWER_DIST_DATA_DIR.parent.exists():
            VIEWER_DIST_DATA_DIR.mkdir(parents=True, exist_ok=True)
            (VIEWER_DIST_DATA_DIR / "twin_data.json").write_text(text, encoding="utf-8")
        generate_markdown_report(catalog, male_example_metrics, my_profile, opensim_status)
    print(f"OK · {opensim_status['engine_label']} · {len(bones_cat)} bones / "
          f"{len(muscles_cat)} entries / {len(pose_profiles)} poses")


if __name__ == "__main__":
    main()
