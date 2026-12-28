# -*- coding: utf-8 -*-
"""
Stanford OpenCap 真实开源动捕 (.mot) + OpenSim 4.5.2 双核心生物力学求解引擎
- 100% 采用 Stanford NMBL OpenCap 公开真实真人实验动捕数据（.mot，36 自由度全关节角），彻底告别手写模拟轨迹！
- 包含 6 项经典真实动捕动作：
  1. 徒手深蹲 (Stanford OpenCap Squat)
  2. 坐-站起立 (Stanford OpenCap Sit-to-Stand)
  3. 正常步行 (Stanford OpenCap Walking 1.25 m/s)
  4. 慢跑步态 (Stanford OpenCap Running 2.5 m/s)
  5. 垂直纵跳 (Stanford OpenCap Vertical Jump)
  6. 双腿跳深缓冲 (Stanford OpenCap Drop Jump)
- 将每一帧真实 OpenCap 36 自由度关节角直接注入本机 OpenSim 4.5.2 (RajagopalLaiUhlrich2023.osim + MoBL_ARMS_millard.osim)，
  真实求解含 Via-points 与 Wrapping 包裹曲面的核心肌群长度变化 ΔL% 与归一化肌纤维长 l_tilde！
"""

import json
import math
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np

ENGINE_DIR = Path(__file__).resolve().parent.parent / "03_engine"
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from anatomy_attachments import sanitize_muscle_segments
from build_twin import (
    mat_to_quat,
    CATALOG_PATH,
    PROFILE_PATH,
    VIEWER_DATA_DIR,
    VIEWER_DIST_DATA_DIR,
    build_neutral_profile,
    compute_bone_deltas,
    euler_anat,
    rot_x,
    rot_y,
    rot_z,
    solve_skeleton,
)

SIMTK_DIR = Path(__file__).resolve().parent.parent / "_runtime" / "assets" / "simtk"
OPENCAP_DIR = Path(__file__).resolve().parent.parent / "_runtime" / "assets" / "opencap"


# ============================================================
# OpenSim 4.5.2 真实双核肌骨模型封装
# ============================================================
def shoulder_angles(row,side):
    # Rajagopal Z-X-Y to MoBL plane/elevation/axial rotation.
    # Work in the right-arm frame, reflecting the left arm.
    f,a,r = (row.get(k+"_"+side,v) for k,v in (("arm_flex",0),("arm_add",-4),("arm_rot",0)))
    R=rot_z(f)@rot_x(a)@rot_y(r)
    elevation=math.degrees(math.acos(float(np.clip(R[1,1],-1,1))))
    plane=math.degrees(math.atan2(-R[0,1],-R[2,1])) if elevation>1e-6 else 0.
    base=rot_y(plane)@rot_x(-elevation)@rot_y(-plane)
    twist=base.T@R
    return plane,elevation,math.degrees(math.atan2(twist[0,2],twist[0,0]))


def canonical_row(row):
    result=dict(row)
    for side in "lr":
        key="arm_add_"+side
        angle=row.get(key,0)
        if abs(angle)>90:
            result[key]=math.copysign(180,angle)-angle
            for k in ("arm_flex_","arm_rot_"):
                result[k+side]=row[k+side]%360-180
    return result


class OpenSimBiomechEngine:
    def __init__(self):
        self.ready = False
        self.lower_model = None
        self.lower_state = None
        self.arm_model = None
        self.arm_state = None
        self.lower_neutral_lm = {}
        self.arm_neutral_lm = {}
        self._init_models()

    def _init_models(self):
        try:
            import opensim as osim
            osim.Logger.setLevelString("error")
        except Exception as e:
            print(f"[WARN] OpenSim 不可用: {e}")
            return

        orig_cwd = os.getcwd()
        try:
            os.chdir(str(SIMTK_DIR))
            if (SIMTK_DIR / "RajagopalLaiUhlrich2023.osim").exists():
                self.lower_model = osim.Model("RajagopalLaiUhlrich2023.osim")
                self.lower_state = self.lower_model.initSystem()
                self.lower_model.realizePosition(self.lower_state)
                self.lower_neutral_lm = self._sample_muscles(self.lower_model, self.lower_state)
            if (SIMTK_DIR / "MoBL_ARMS_millard.osim").exists():
                self.arm_model = osim.Model("MoBL_ARMS_millard.osim")
                self.arm_state = self.arm_model.initSystem()
                self._set_coord_deg(self.arm_model,self.arm_state,"shoulder_elv",4)
                self._set_coord_deg(self.arm_model,self.arm_state,"elbow_flexion",8)
                self.arm_model.assemble(self.arm_state)
                self.arm_model.realizePosition(self.arm_state)
                self.arm_neutral_lm = self._sample_muscles(self.arm_model, self.arm_state)
            self.ready = (self.lower_model is not None)
            print(
                f"[OPENSIM 4.5 READY] Rajagopal2023={self.lower_model.getMuscles().getSize() if self.lower_model else 0} 肌 | "
                f"MoBL_ARMS={self.arm_model.getMuscles().getSize() if self.arm_model else 0} 肌",
                flush=True,
            )
        finally:
            os.chdir(orig_cwd)

    def _set_coord_deg(self, model, state, name: str, deg: float):
        cset = model.getCoordinateSet()
        if cset.contains(name):
            c = cset.get(name)
            rad = math.radians(deg)
            rad = max(c.getRangeMin(), min(c.getRangeMax(), rad))
            c.setValue(state, rad, False)

    def _sample_muscles(self, model, state):
        return {m.getName(): m.getLength(state) for m in model.getMuscles()}

    def _solve(self, model, st, coords, ref, support=False, flight=False, vertical=None):
        """Virtual work at fixed local contact points, vertical support only.
        Millard equilibrium at minimum activation, frozen lengths in static optimization.
        """
        from scipy.optimize import lsq_linear
        import opensim as osim
        model.assemble(st)
        model.realizePosition(st)
        mass = model.getTotalMass(st)
        contacts = []
        if support and not flight:
            feet = [model.getBodySet().get("calcn_"+k) for k in "lr"]
            com = model.calcMassCenterPosition(st)
            origins = [f.getPositionInGround(st) for f in feet]
            # Load share from lateral COM, suppress elevated swing foot.
            dz = origins[0].get(2)-origins[1].get(2)
            left = np.clip((com.get(2)-origins[1].get(2))/dz,0,1) if abs(dz)>0.01 else .5
            height = np.array([min(f.findStationLocationInGround(st,osim.Vec3(x,0,0)).get(1)
                                   for x in (0,.18)) for f in feet])
            weights = np.maximum([left,1-left],.001)*np.exp(-(height-height.min())/.015)
            for f,w in zip(feet,weights/weights.sum()):
                local = model.getGround().findStationLocationInAnotherFrame(st,osim.Vec3(com.get(0),0,com.get(2)),f)
                contacts.append((f,osim.Vec3(float(np.clip(local.get(0),0,.18)),0,0),w))

        def potential():
            model.assemble(st)
            model.realizePosition(st)
            com = model.calcMassCenterPosition(st)
            y = com.get(1) if vertical is None else sum(vertical[i]*com.get(i) for i in range(3))
            return mass*9.80665*(y-sum(w*f.findStationLocationInGround(st,p).get(1) for f,p,w in contacts))

        cs = [model.getCoordinateSet().get(k) for k in coords]
        torque = []
        h = 1e-5
        for coord in cs:
            q = coord.getValue(st)
            coord.setValue(st,q+h,False)
            plus = potential()
            coord.setValue(st,q-h,False)
            torque.append((plus-potential())/(2*h))
            coord.setValue(st,q,False)
        model.assemble(st)
        muscles = list(model.getMuscles())
        for m in muscles:
            m.setActivation(st,0)
        model.equilibrateMuscles(st)
        model.realizeDynamics(st)
        arms = np.array([[m.computeMomentArm(st,q) for m in muscles] for q in cs])
        cap = np.array([m.getMaxIsometricForce()*m.getActiveForceLengthMultiplier(st)*m.getCosPennationAngle(st) for m in muscles])
        passive = np.array([max(0,m.getPassiveFiberForceAlongTendon(st)) for m in muscles])
        # One Nm residual costs as much as one fully activated muscle.
        fit = lsq_linear(np.vstack([arms*cap,np.eye(len(cap))]),
                         np.r_[torque-arms@passive,np.zeros(len(cap))], bounds=(0,1),method="bvls")
        if not fit.success or not np.isfinite(fit.x).all():
            raise RuntimeError(fit.message)
        residual = float(np.linalg.norm(arms@(cap*fit.x+passive)-torque))
        out = {}
        for i,m in enumerate(muscles):
            key = m.getName()
            length = m.getLength(st)
            out[key] = dict(delta_pct=round(100*(length/ref[key]-1),2),
                l_tilde=round(m.getNormalizedFiberLength(st),4),
                passive_pct=round(100*passive[i]/m.getMaxIsometricForce(),3),
                passive_n=round(passive[i],2), activation=round(100*fit.x[i],3),
                force_n=round(cap[i]*fit.x[i],2), length_mm=round(length*1000,2),
                neutral_mm=round(ref[key]*1000,2), residual_nm=round(residual,3))
        return out

    def eval_frame_opensim(self,row):
        if not self.ready or not self.arm_model:
            raise RuntimeError("Both OpenSim models required")
        row=canonical_row(row)
        m,st = self.lower_model,self.lower_state
        for q in m.getCoordinateSet():
            k=q.getName()
            if k in row and k not in ("pelvis_tx","pelvis_ty","pelvis_tz"):
                self._set_coord_deg(m,st,k,row[k])
        coords=[k+"_"+side for side in "lr" for k in ("hip_flexion","hip_adduction","hip_rotation","knee_angle","ankle_angle")]
        metrics=self._solve(m,st,coords,self.lower_neutral_lm,True,row.get("_flight",False))
        torso=m.getBodySet().get("torso").getTransformInGround(st).R()
        vertical=[torso.get(1,i) for i in range(3)]
        m,st=self.arm_model,self.arm_state
        for side in "lr":
            plane,elevation,twist=shoulder_angles(row,side)
            # MoBL zero has FCR radial to FCU along +X (anterior), palm -Z.
            # Rajagopal zero is supinated. Positive pronation in both models.
            coords=["elv_angle","shoulder_elv","shoulder_rot","elbow_flexion","pro_sup","flexion","deviation"]
            for k,v in zip(coords,[plane,elevation,twist,row.get("elbow_flex_"+side,8),row.get("pro_sup_"+side,90.)-90.,row.get("wrist_flex_"+side,0),row.get("wrist_dev_"+side,0)]):
                self._set_coord_deg(m,st,k,v)
            arm=self._solve(m,st,coords,self.arm_neutral_lm,vertical=[*vertical[:2],vertical[2]*(1 if side=="r" else -1)])
            metrics.update({k+"_"+side:v for k,v in arm.items()})
        return metrics


OPENSIM_TO_ZANAT_MAP = [
    (("rectus femoris",), "recfem"),
    (("vastus lateralis",), "vaslat"),
    (("vastus medialis",), "vasmed"),
    (("vastus intermedius",), "vasint"),
    (("gluteus maximus",), "glmax2"),
    (("gluteus medius",), "glmed2"),
    (("gluteus minimus",), "glmin2"),
    (("biceps femoris", "long head"), "bflh"),
    (("biceps femoris", "short head"), "bfsh"),
    (("semitendinosus",), "semiten"),
    (("semimembranosus",), "semimem"),
    (("adductor magnus",), "addmagMid"),
    (("adductor longus",), "addlong"),
    (("adductor brevis",), "addbrev"),
    (("psoas major",), "psoas"),
    (("iliacus",), "iliacus"),
    (("sartorius",), "sart"),
    (("gracilis",), "grac"),
    (("tensor fasciae latae",), "tfl"),
    (("piriformis",), "piri"),
    (("gastrocnemius", "medial"), "gasmed"),
    (("gastrocnemius", "lateral"), "gaslat"),
    (("soleus",), "soleus"),
    (("tibialis anterior",), "tibant"),
    (("tibialis posterior",), "tibpost"),
    (("pectoralis major", "clavicular"), "PECM1"),
    (("pectoralis major", "abdominal"), "PECM3"),
    (("pectoralis major",), "PECM2"),
    (("latissimus dorsi",), "LAT2"),
    (("deltoid", "clavicular"), "DELT1"),
    (("deltoid", "acromial"), "DELT2"),
    (("deltoid", "spinal"), "DELT3"),
    (("deltoid",), "DELT2"),
    (("supraspinatus",), "SUPSP"),
    (("infraspinatus",), "INFSP"),
    (("subscapularis",), "SUBSC"),
    (("teres minor",), "TMIN"),
    (("teres major",), "TMAJ"),
    (("coracobrachialis",), "CORB"),
    (("biceps brachii", "long"), "BIClong"),
    (("biceps brachii",), "BICshort"),
    (("triceps brachii", "long"), "TRIlong"),
    (("triceps brachii", "lateral"), "TRIlat"),
    (("triceps brachii",), "TRImed"),
    (("brachialis",), "BRA"),
    (("brachioradialis",), "BRD"),
    (("anconeus",), "ANC"),
    (("supinator",), "SUP"),
    (("extensor carpi radialis longus",), "ECRL"),
    (("extensor carpi radialis brevis",), "ECRB"),
    (("flexor carpi radialis",), "FCR"),
    (("palmaris longus",), "PL"),
    (("pronator quadratus",), "PQ"),
    (("extensor digiti minimi",), "EDM"),
    (("extensor indicis",), "EIP"),
    (("extensor pollicis longus",), "EPL"),
    (("extensor pollicis brevis",), "EPB"),
    (("flexor pollicis longus",), "FPL"),
    (("abductor pollicis longus",), "APL"),
    (("fibularis longus",), "perlong"),
    (("fibularis brevis",), "perbrev"),
    (("extensor digitorum longus",), "edl"),
    (("extensor hallucis longus",), "ehl"),
    (("flexor digitorum longus",), "fdl"),
    (("flexor hallucis longus",), "fhl"),
]


def match_opensim_key(name_en: str, side: str) -> str:
    if side not in ("left", "right"):
        return ""
    low = name_en.lower()
    if low.endswith("fascia") or any(k in low for k in ("bursa","fascia ","sheath","retinaculum","ligament","tendon of")):
        return ""
    sfx = "l" if side == "left" else "r"
    for kws, os_base in OPENSIM_TO_ZANAT_MAP:
        if all(k in low for k in kws):
            return f"{os_base}_{sfx}"
    return ""


# ============================================================
# Stanford OpenCap 真实 .mot 文件读取与最佳单周期自动提取
# ============================================================
def load_mot_file(path: Path) -> Tuple[List[str], List[Dict[str, float]]]:
    lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
    hi = next(i for i, l in enumerate(lines) if "endheader" in l.lower())
    cols = lines[hi + 1].split()
    rows = []
    for ln in lines[hi + 2:]:
        if not ln.strip():
            continue
        vals = [float(x) for x in ln.split()]
        if len(vals) >= len(cols):
            rows.append({cols[i]: vals[i] for i in range(len(cols))})
    return cols, rows


def extract_clean_cycle(rows: List[Dict[str, float]], kind: str, n_samples: int = 21) -> List[Dict[str, float]]:
    """
    从完整 Stanford OpenCap 实拍长试次中自动精准截取 1 个最完整的代表性动作周期，并均匀重采样至 n_samples 帧：
    - squat / sts: 找到最大屈膝峰值，前后各延展至起立最高点，形成 站立->最低点->站立 完整周期
    - jump / dropjump: 找到骨盆离地最高点（pelvis_ty 峰值），前后截取 准备下蹲->起跳腾空->缓冲落地 完整周期
    - walk / run: 从中间稳定巡航段截取 1 个完整双步态周期（右脚着地->左脚着地->右脚再着地）
    """
    n = len(rows)
    if n <= n_samples:
        return rows

    kn = np.array([0.5 * (r.get("knee_angle_r", 0.0) + r.get("knee_angle_l", 0.0)) for r in rows])
    py = np.array([r.get("pelvis_ty", 0.95) for r in rows])
    hip_r = np.array([r.get("hip_flexion_r", 0.0) for r in rows])

    if kind in ("squat", "sts"):
        # 找第一段明显完整的深蹲/起坐波峰
        peak = int(np.argmax(kn[: max(10, int(n * 0.75))]))
        # 向左找屈膝回到局部最低点（站直），向右找起立回到局部最低点
        i0 = peak
        while i0 > 2 and kn[i0] > kn[peak] * 0.18:
            i0 -= 1
        i0 = max(0, i0 - 6)
        i1 = peak
        while i1 < n - 3 and kn[i1] > kn[peak] * 0.18:
            i1 += 1
        i1 = min(n - 1, i1 + 6)
        if i1 - i0 < 20:
            i0, i1 = max(0, peak - 40), min(n - 1, peak + 40)
    elif kind in ("jump", "dropjump"):
        peak = int(np.argmax(py))
        i0 = max(0, peak - int(1.05/(rows[1]["time"]-rows[0]["time"])))
        i1 = min(n - 1, peak + int(1.45/(rows[1]["time"]-rows[0]["time"])))
    else:  # walk / run
        # 取中段稳定步态：寻找右髋最大前屈峰之间的 1 个完整步态周期
        mid_s = int(n * 0.25)
        mid_e = int(n * 0.85)
        seg = hip_r[mid_s:mid_e]
        # 找所有局部极大值（右脚着地前摆峰）
        peaks = [mid_s + i for i in range(2, len(seg) - 2) if seg[i] > seg[i - 1] and seg[i] >= seg[i + 1] and seg[i] > np.percentile(seg, 70)]
        # 过滤距离太近的伪峰
        clean_p = []
        for p in peaks:
            if not clean_p or p - clean_p[-1] > 20:
                clean_p.append(p)
        if len(clean_p) >= 2:
            i0, i1 = clean_p[0], clean_p[1]
        else:
            i0, i1 = int(n * 0.30), int(n * 0.55)

    idxs = np.linspace(i0, i1, n_samples)
    sampled = []
    cols = list(rows[0].keys())
    for fidx in idxs:
        a = int(math.floor(fidx))
        b = min(n - 1, a + 1)
        t = fidx - a
        r = {c: rows[a][c] * (1.0 - t) + rows[b][c] * t for c in cols}
        sampled.append(r)
    return sampled


OPENCAP_TRIALS = [
    {
        "id": "opencap_squat",
        "name": "徒手深蹲 (OpenCap Squat)",
        "category": "Stanford 实拍",
        "file": "opencap_4d5c3e_squat.mot",
        "kind": "squat",
        "airborne": False,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 4d5c3eb1 / squat.mot)",
        "focus_muscles": [
            ("股四头肌 (股直肌)", "recfem"),
            ("股四头肌 (股外侧肌)", "vaslat"),
            ("臀大肌", "glmax2"),
            ("腘绳肌 (股二头肌长头)", "bflh"),
            ("大收肌", "addmagMid"),
            ("比目鱼肌", "soleus"),
        ],
        "biomech_desc": "100% 源自 Stanford OpenCap 公开真人多视角视频动捕实测（非手写模拟）。完整还原真人深蹲时的髋-膝-踝协同屈曲、躯干自然前倾与双臂前伸平衡，由本机 OpenSim 4.5.2 实时求解核心肌群真实长度变化。",
    },
    {
        "id": "opencap_sts",
        "name": "坐-站起立 (OpenCap STS)",
        "category": "Stanford 实拍",
        "file": "opencap_4d5c3e_STS.mot",
        "kind": "sts",
        "airborne": False,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 4d5c3eb1 / STS.mot)",
        "focus_muscles": [
            ("股四头肌 (股外侧肌)", "vaslat"),
            ("股四头肌 (股直肌)", "recfem"),
            ("臀大肌", "glmax2"),
            ("腘绳肌 (半腱肌)", "semiten"),
            ("胫骨前肌", "tibant"),
            ("比目鱼肌", "soleus"),
        ],
        "biomech_desc": "源自 Stanford OpenCap 临床康复经典「坐-站起立」真人动捕实测。重点观察躯干前倾重心转移瞬间及起立伸膝阶段，双侧股四头肌与臀大肌的负荷分布与对称性。",
    },
    {
        "id": "opencap_walk",
        "name": "标准步行 (OpenCap Walk)",
        "category": "Stanford 实拍",
        "file": "opencap_4d5c3e_walk_1_25ms.mot",
        "kind": "walk",
        "airborne": False,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 4d5c3eb1 / walk_1_25ms.mot)",
        "focus_muscles": [
            ("臀中肌 (单腿稳定)", "glmed2"),
            ("臀大肌", "glmax2"),
            ("髂腰肌 (屈髋摆腿)", "psoas"),
            ("腘绳肌 (股二头肌长头)", "bflh"),
            ("腓肠肌内侧头", "gasmed"),
            ("胫骨前肌", "tibant"),
        ],
        "biomech_desc": "源自 Stanford OpenCap 1.25 m/s 标准步态真人动捕（完整左右交替步态周期）。清晰展示支撑期与摆动期骨盆微倾、对侧摆臂、以及臀中肌/小腿三头肌/腘绳肌的周期性伸缩节律。",
    },
    {
        "id": "opencap_run",
        "name": "慢跑步态 (OpenCap Run)",
        "category": "Stanford 实拍",
        "file": "opencap_4d5c3e_run_2_5ms.mot",
        "kind": "run",
        "airborne": True,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 4d5c3eb1 / run_2_5ms.mot)",
        "focus_muscles": [
            ("比目鱼肌", "soleus"),
            ("腓肠肌内侧头", "gasmed"),
            ("股四头肌 (股直肌)", "recfem"),
            ("腘绳肌 (股二头肌长头)", "bflh"),
            ("臀中肌", "glmed2"),
            ("髂腰肌", "psoas"),
        ],
        "biomech_desc": "源自 Stanford OpenCap 2.5 m/s 慢跑真人实拍动捕（含腾空期与单腿落地缓冲）。重点观察跑步落地吸收冲击时跟腱-小腿三头肌、股四头肌与骨盆稳定肌的动态牵张。",
    },
    {
        "id": "opencap_jump",
        "name": "垂直纵跳 (OpenCap Jump)",
        "category": "Stanford 实拍",
        "file": "opencap_9eea5b_jump2.mot",
        "kind": "jump",
        "airborne": True,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 9eea5bf0 / jump2.mot)",
        "focus_muscles": [
            ("臀大肌", "glmax2"),
            ("股四头肌 (股外侧肌)", "vaslat"),
            ("腓肠肌内侧头", "gasmed"),
            ("比目鱼肌", "soleus"),
            ("腘绳肌 (股二头肌长头)", "bflh"),
            ("大收肌", "addmagMid"),
        ],
        "biomech_desc": "源自 Stanford OpenCap 垂直反方向纵跳（CMJ）真人动捕实测。完整呈现下蹲预摆蓄力 → 三关节爆发伸展起跳腾空 → 屈膝落地缓冲全过程的骨骼轨迹与 OpenSim 肌肉纤维伸缩。",
    },
    {
        "id": "opencap_dj",
        "name": "跳深落地 (OpenCap DJ)",
        "category": "Stanford 实拍",
        "file": "opencap_4d5c3e_DJ.mot",
        "kind": "dropjump",
        "airborne": True,
        "source_note": "Stanford OpenCap 公开真人动捕 (session 4d5c3eb1 / DJ.mot)",
        "focus_muscles": [
            ("股四头肌 (股外侧肌)", "vaslat"),
            ("股四头肌 (股直肌)", "recfem"),
            ("臀大肌", "glmax2"),
            ("臀中肌", "glmed2"),
            ("比目鱼肌", "soleus"),
            ("腓肠肌外侧头", "gaslat"),
        ],
        "biomech_desc": "源自 Stanford OpenCap 双腿跳深（Drop Jump）真人动捕实测——运动医学评估 ACL 损伤风险与下肢落地缓冲对称性的黄金测试动作。",
    },
]


# ============================================================
# 用 Stanford OpenCap 实测 36 自由度精确驱动 3D 全身 40+ 节段骨架
# ============================================================
def solve_skeleton_from_opencap_row(
    row: Dict[str, float],
    standing_py: float,
    airborne: bool,
    base_profile: dict,
    neutral_profile: dict,
    gender: str,
    overlay_my_baseline: bool,
) -> Tuple[Dict[str, dict], dict]:
    """
    严格按 OpenSim/OpenCap 坐标约定将实拍 .mot 帧映射到 Three.js 解剖坐标系 (+X左, +Y上, +Z前)：
    - overlay_my_baseline=False：100% 忠实还原 Stanford OpenCap 原始真人动捕姿态；
    - overlay_my_baseline=True：在原始 OpenCap 动作基础上仅温和叠加档案定义的静态脊柱/肩带基线（不做人为夸大）。
    """
    prof = json.loads(json.dumps(base_profile if overlay_my_baseline else neutral_profile))
    asym = 1.0 if overlay_my_baseline else 0.0
    is_fem = (gender == "female")
    base_h = float(prof["anthropometry"].get("height_cm", 175.0)) / 100.0
    H = base_h * (1.64 / 1.75) if is_fem else base_h
    s = H / 1.75
    pelvis_w = float(prof["anthropometry"].get("pelvis_width_cm", 30.0)) / 100.0 * (1.06 if is_fem else 1.0)
    shoulder_w = float(prof["anthropometry"].get("shoulder_width_cm", 43.0)) / 100.0 * (0.88 if is_fem else 1.0)

    # 从 OpenCap .mot 严格转换骨盆与腰椎角度（OpenSim pelvis_tilt 负=前倾 -> 咱们 pitch 正=前倾）
    pelvis_pitch = -float(row.get("pelvis_tilt", 0.0)) + (prof["pelvis"]["anterior_tilt_deg"] * 0.5 * asym)
    pelvis_roll = float(row.get("pelvis_list", 0.0)) + (prof["pelvis"]["lateral_tilt_deg"] * asym)
    pelvis_yaw = float(row.get("pelvis_rotation", 0.0)) + (prof["pelvis"]["axial_rot_deg"] * asym)

    lumbar_flex = -float(row.get("lumbar_extension", 0.0))
    lumbar_lat = float(row.get("lumbar_bending", 0.0))
    lumbar_rot = float(row.get("lumbar_rotation", 0.0))

    bones: Dict[str, dict] = {}
    pelvis_pos = np.array([prof["pelvis"]["lateral_shift_mm"] * asym / 1000.0, 0.94 * s, 0.0], dtype=float)
    pelvis_R = euler_anat(pelvis_pitch, pelvis_roll, pelvis_yaw)
    bones["pelvis"] = {"pos": pelvis_pos, "R": pelvis_R}

    sacrum_pos = pelvis_pos + pelvis_R @ np.array([0.0, 0.042 * s, -0.048 * s])
    bones["sacrum"] = {"pos": sacrum_pos, "R": pelvis_R}

    spine_order = (
        [("L5", "lumbar", 0.036), ("L4", "lumbar", 0.036), ("L3", "lumbar", 0.036), ("L2", "lumbar", 0.035), ("L1", "lumbar", 0.034)]
        + [(f"T{i}", "thoracic", 0.029 if i >= 7 else 0.025) for i in range(12, 0, -1)]
        + [(f"C{i}", "cervical", 0.019) for i in range(7, 0, -1)]
    )

    curr_pos = sacrum_pos + pelvis_R @ np.array([0.0, 0.022 * s, 0.012 * s])
    curr_R = pelvis_R @ euler_anat(12.0 if not is_fem else 13.5, 0.0, 0.0)

    fj = prof["face_and_jaw"]
    head_fwd_per_c = (fj.get("head_forward_shift_mm", 0.0) * asym / 1000.0) / 7.0
    # 将 OpenCap 测得的腰胸总屈曲/侧弯/旋转平滑分摊到 L5..T1（腰段占 60%，胸段占 40%）
    for seg_name, group_key, seg_h in spine_order:
        ang = prof[group_key][seg_name]
        w_grp = (0.60 / 5.0) if group_key == "lumbar" else ((0.40 / 12.0) if group_key == "thoracic" else 0.0)
        flx_val = ang["flexion_deg"] + lumbar_flex * w_grp
        lat_val = (ang["lateral_bend_deg"] * asym) + lumbar_lat * w_grp
        ax_val = (ang["axial_rot_deg"] * asym) + lumbar_rot * w_grp
        # 颈椎在躯干前倾时自然轻微抬头保持视线水平
        if group_key == "cervical" and (pelvis_pitch + lumbar_flex) > 12.0:
            flx_val -= min(35.0, (pelvis_pitch + lumbar_flex) * 0.48) / 7.0
        local_R = euler_anat(flx_val, lat_val, ax_val)
        curr_R = curr_R @ local_R
        step_vec = np.array([0.0, seg_h * s, 0.0])
        if group_key == "cervical":
            step_vec[2] += head_fwd_per_c
        curr_pos = curr_pos + curr_R @ step_vec
        bones[seg_name] = {"pos": curr_pos.copy(), "R": curr_R.copy()}

    bones["sternum"] = {
        "pos": 0.5 * (bones["T3"]["pos"] + bones["T8"]["pos"]) + bones["T5"]["R"] @ np.array([0.0, 0.01 * s, 0.140 * s]),
        "R": bones["T5"]["R"].copy(),
    }

    c1 = bones["C1"]
    skull_R = c1["R"] @ euler_anat(fj["cranial_pitch_deg"] * asym, fj["cranial_roll_deg"] * asym, fj["cranial_yaw_deg"] * asym)
    skull_pos = c1["pos"] + skull_R @ np.array([0.0, 0.088 * s, 0.015 * s])
    bones["skull"] = {"pos": skull_pos, "R": skull_R}

    tmj_center = skull_pos + skull_R @ np.array([0.0, -0.028 * s, 0.018 * s])
    jaw_R = skull_R @ euler_anat(0.0, fj["mandible_roll_deg"] * asym, fj["mandible_yaw_deg"] * asym)
    jaw_shift = np.array([fj["mandible_shift_x_mm"] * asym / 1000.0, 0.0, fj["mandible_shift_z_mm"] * asym / 1000.0])
    bones["mandible"] = {"pos": tmj_center + jaw_R @ np.array([0.0, -0.048 * s, 0.042 * s]) + skull_R @ jaw_shift, "R": jaw_R}

    # 双侧上肢严格按 OpenCap 实测 arm_flex / arm_add / arm_rot / elbow_flex 驱动
    t1, t4 = bones["T1"], bones["T4"]
    half_sh = shoulder_w * 0.5
    for side, sign, sfx in (("left", 1.0, "l"), ("right", -1.0, "r")):
        sh = prof["shoulders"][side]
        a_flex = float(row.get(f"arm_flex_{sfx}", 0.0))
        a_add = float(row.get(f"arm_add_{sfx}", -5.0))  # OpenSim 负=外展
        a_rot = float(row.get(f"arm_rot_{sfx}", 0.0))
        e_flex = max(0.0, min(150.0, float(row.get(f"elbow_flex_{sfx}", 10.0))))

        elev = (sh["elevation_mm"] * asym / 1000.0) + max(0.0, (a_flex - 45.0) * 0.00018 * s)
        upward = max(0.,shoulder_angles(row,sfx)[1]-30.)/3
        prot = sh["protraction_mm"] * asym / 1000.0 + .025*s*math.sin(math.radians(max(0,a_flex)))
        wing = sh["winging_deg"] * asym

        clav_origin = t1["pos"] + t1["R"] @ np.array([sign * 0.018 * s, 0.006 * s, 0.105 * s])
        acromion = t1["pos"] + t1["R"] @ np.array([sign * (half_sh * 0.92), 0.015 * s + elev, 0.012 * s + prot])
        clav_tilt_z = sign * math.degrees(math.atan2(elev, half_sh * 0.85))
        clav_R = t1["R"] @ euler_anat(0.0, clav_tilt_z, -sign * math.degrees(math.atan2(prot, half_sh * 0.85)))
        bones[f"clavicle_{side}"] = {"pos": 0.5 * (clav_origin + acromion), "R": clav_R, "start": clav_origin, "end": acromion}

        scap_pos = t4["pos"] + t4["R"] @ np.array([sign * (half_sh * 0.62), 0.032 * s + elev, -0.058 * s + prot * 0.5])
        scap_R = t4["R"] @ euler_anat(wing * 0.6, clav_tilt_z * 0.6 + sign*upward, sign * (wing + prot * 120.0))
        bones[f"scapula_{side}"] = {"pos": scap_pos, "R": scap_R}

        sh_joint = acromion + t1["R"] @ np.array([sign * 0.016 * s, -0.032 * s, 0.0])
        hum_R = t1["R"] @ rot_x(-a_flex) @ rot_z(sign * (-a_add)) @ rot_y(-sign * a_rot)
        elbow = sh_joint + hum_R @ np.array([0.0, -0.305 * s, 0.0])
        bones[f"humerus_{side}"] = {"pos": 0.5 * (sh_joint + elbow), "R": hum_R, "start": sh_joint, "end": elbow}

        ulna_R = hum_R @ rot_x(-e_flex)
        pronation = float(row.get("pro_sup_"+sfx,0))
        fa_R = ulna_R @ rot_y(-sign*pronation)
        wrist = elbow + fa_R @ np.array([0.0, -0.255 * s, 0.0])
        bones[f"forearm_{side}"] = {"ulna_R":ulna_R,"pronation":pronation,"pos": 0.5 * (elbow + wrist), "R": fa_R, "start": elbow, "end": wrist}

        hand_end = wrist + fa_R @ np.array([0.0, -0.145 * s, 0.0])
        bones[f"hand_{side}"] = {"pos": 0.5 * (wrist + hand_end), "R": fa_R, "start": wrist, "end": hand_end}

    # 双侧下肢严格按 OpenCap 实测 hip_flexion / hip_adduction / hip_rotation / knee_angle / ankle_angle 驱动
    hip_x = pelvis_w * (0.39 if is_fem else 0.375)
    for side, sign, sfx in (("left", 1.0, "l"), ("right", -1.0, "r")):
        ll = prof["lower_limbs"][side]
        h_flex = float(row.get(f"hip_flexion_{sfx}", 0.0))
        h_add = float(row.get(f"hip_adduction_{sfx}", 0.0))
        h_rot = float(row.get(f"hip_rotation_{sfx}", 0.0))
        k_flex = max(0.0, float(row.get(f"knee_angle_{sfx}", 0.0)))
        a_dorsi = float(row.get(f"ankle_angle_{sfx}", 0.0))

        hip_joint = pelvis_pos + pelvis_R @ np.array([sign * hip_x, -0.052 * s, 0.008 * s])
        fem_len = (0.435 * s) + (ll["leg_length_diff_mm"] * asym / 1000.0) * 0.55
        tib_len = (0.405 * s) + (ll["leg_length_diff_mm"] * asym / 1000.0) * 0.45

        fem_R = pelvis_R @ rot_x(-h_flex) @ rot_z(sign * (-h_add)) @ rot_y(-sign * h_rot)
        knee = hip_joint + fem_R @ np.array([0.0, -fem_len, 0.0])
        bones[f"femur_{side}"] = {"pos": 0.5 * (hip_joint + knee), "R": fem_R, "start": hip_joint, "end": knee}

        tib_R = fem_R @ rot_x(k_flex)
        ankle = knee + tib_R @ np.array([0.0, -tib_len, 0.0])
        bones[f"tibia_{side}"] = {"pos": 0.5 * (knee + ankle), "R": tib_R, "start": knee, "end": ankle}

        foot_R = tib_R @ rot_x(-a_dorsi)
        heel = ankle + foot_R @ np.array([0.0, -0.055 * s, -0.045 * s])
        toe = ankle + foot_R @ np.array([0.0, -0.058 * s, 0.165 * s])
        bones[f"foot_{side}"] = {"pos": 0.5 * (heel + toe), "R": foot_R, "start": heel, "end": toe, "ankle": ankle}

    # 空间落地锚定：接地动作使最低足底踩地 Y=0；跳跃/慢跑允许按 OpenCap 实测 pelvis_ty 真实离地腾空！
    lowest_y = min(
        bones["foot_left"]["start"][1], bones["foot_right"]["start"][1],
        bones["foot_left"]["end"][1], bones["foot_right"]["end"][1],
    )
    mid_z = 0.5 * (bones["pelvis"]["pos"][2] + 0.5 * (bones["foot_left"]["ankle"][2] + bones["foot_right"]["ankle"][2]))
    if airborne:
        air_lift = max(0.0, (float(row.get("pelvis_ty", standing_py)) - standing_py) * s)
        dy = -lowest_y + 0.008 + air_lift
    else:
        dy = -lowest_y + 0.008
    shift_v = np.array([0.0, dy, -mid_z * 0.6])
    for bv in bones.values():
        bv["pos"] = bv["pos"] + shift_v
        for sub in ("start", "end", "ankle"):
            if sub in bv:
                bv[sub] = bv[sub] + shift_v

    # 实时生物力学诊断（完全来自真实 OpenCap 3D 骨架位姿！）
    foot_mid_x = 0.5 * (bones["foot_left"]["ankle"][0] + bones["foot_right"]["ankle"][0])
    diag = {
        "pelvis_shift_mm": round(float((bones["pelvis"]["pos"][0] - foot_mid_x) * 1000.0), 1),
        "spine_drift_mm": round(float((bones["C7"]["pos"][0] - bones["sacrum"]["pos"][0]) * 1000.0), 1),
        "shoulder_diff_mm": round(float((bones["clavicle_right"]["end"][1] - bones["clavicle_left"]["end"][1]) * 1000.0), 1),
        "knee_asym_deg": round(float(row.get("knee_angle_r", 0.0) - row.get("knee_angle_l", 0.0)), 1),
        "hip_flex_avg_deg": round(0.5 * (float(row.get("hip_flexion_l", 0.0)) + float(row.get("hip_flexion_r", 0.0))), 1),
        "knee_flex_avg_deg": round(0.5 * (float(row.get("knee_angle_l", 0.0)) + float(row.get("knee_angle_r", 0.0))), 1),
        "equipment": {"type": "none"},
    }
    return bones, diag


def eval_exercise_frame_muscles(
    catalog: dict,
    deltas: Dict[str, dict],
    osim_metrics: Dict[str, dict],
    bones_neutral: Dict[str, dict],
    gender="male",
) -> Dict[str, list]:
    out = {}
    for mid, m in catalog["muscles"].items():
        os_key = match_opensim_key(m["name_en"], m["side"])
        if os_key and os_key in osim_metrics:
            om = osim_metrics[os_key]
            dpct = float(om["delta_pct"])
            lt = float(om["l_tilde"])
            tension = min(98.0, max(8.0, 48.0 + abs(dpct) * 2.8 + float(om["passive_pct"]) * 0.45))
            out[mid] = [round(dpct, 2), round(tension, 1), round(lt, 3), 1, om["activation"], om["force_n"], om["passive_n"], om["residual_nm"], os_key, om["length_mm"], om["neutral_mm"]]
            continue

        anc = m["anchors_"+gender]
        p0_s = np.array(anc["start"], dtype=float)
        p0_e = np.array(anc["end"], dtype=float)
        l0 = max(float(np.linalg.norm(p0_e - p0_s)), 0.01)
        seg_s, _, seg_e = sanitize_muscle_segments(
            m["name_en"], m["side"], m["seg_start"], m["seg_mid"], m["seg_end"], p0_s, p0_e, bones_neutral
        )
        if seg_s.startswith("forearm_") and "ulnar" in m["name_en"].lower():
            seg_s="ulna_"+m["side"]
        if seg_e.startswith("forearm_") and any(t in m["name_en"].lower() for t in ("anconeus","triceps brachii","brachialis")):
            seg_e="ulna_"+m["side"]
        ds = deltas.get(seg_s, deltas["pelvis"])
        de = deltas.get(seg_e, deltas["pelvis"])
        p1_s = np.array(ds["p1"]) + ds["dR"] @ (p0_s - np.array(ds["p0"]))
        p1_e = np.array(de["p1"]) + de["dR"] @ (p0_e - np.array(de["p0"]))
        dpct = (float(np.linalg.norm(p1_e - p1_s)) - l0) / l0 * 100.0
        low_en = m["name_en"].lower()
        if any(k in low_en for k in ("bursa", "retinaculum", "tendon sheath", "fibrous sheath", "aponeurosis", "fascia", "ligament", "tarsus", "tendinous ring")):
            dpct *= 0.10
        if l0 < 0.030:
            dpct *= (l0 / 0.030) * 0.5
        dpct = max(-18.0, min(18.0, dpct))
        tension = min(96.0, max(10.0, 50.0 - dpct * 3.2))
        out[mid] = [round(dpct, 2), round(tension, 1), 0.0, 0]
    return out


def mesh_deltas(neutral, posed, female=False):
    # Joint centers in the exported Z-Anatomy GLB rest frame (metres).
    # Chain the same pivot through parent and child to avoid opening a joint.
    ds=compute_bone_deltas(neutral,posed)
    centers = ([(.060,.827,-.029),(.068,.413,-.044),(.067,.064,-.046),
                (.146,1.325,-.038),(.19,1.055,-.036),(.282,.825,-.003)]
               if female else
               [(.078,.881,-.03),(.088,.444,-.047),(.075,.068,-.049),
                (.18,1.415,-.043),(.228,1.128,-.044),(.26,.88,0.)])
    for side,sign in (("_left",1),("_right",-1)):
        for (parent,child),xyz in zip([("pelvis","femur"),("femur","tibia"),("tibia","foot"),
                                      ("clavicle","humerus"),("humerus","forearm"),("forearm","hand")],centers):
            p=ds[parent if parent=="pelvis" else parent+side]
            d=ds[child+side]
            if child=="forearm":
                # Rotate around the actual GLB elbow-wrist line (female valgus
                # differs), not the world Y axis. Preserve the ulna separately.
                from scipy.spatial.transform import Rotation
                arm=posed[child+side]
                base=arm["ulna_R"]@neutral[child+side]["R"].T
                axis=(np.array(centers[4])-centers[5])*[sign,1,1]
                angle=math.radians(-sign*arm["pronation"])
                twist=Rotation.from_rotvec(axis/np.linalg.norm(axis)*angle).as_matrix()
                for name,R in (("forearm",base@twist),("hand",base@twist),("ulna",base)):
                    ds.setdefault(name+side,{}).update(dR=R,dq=mat_to_quat(R))
            pivot=np.array(xyz)*[sign,1,1]
            d["p0"]=pivot.tolist()
            d["p1"]=(p["p1"]+p["dR"]@(pivot-p["p0"])).tolist()
        ds["ulna"+side].update(p0=ds["forearm"+side]["p0"],p1=ds["forearm"+side]["p1"].copy())
    # Ground correction after replacing the profile pivots with GLB pivots.
    def foot_height(d):
        return min((d["p1"]+d["dR"]@(np.array([d["p0"][0],0,z])-d["p0"]))[1] for z in (-.09,.14))
    height=min(foot_height(ds["foot_"+side]) for side in ("left","right"))
    target=min(posed["foot_"+side][end][1] for side in ("left","right") for end in ("start","end"))
    for d in ds.values():
        d["p1"][1]+=float(target-height)
    return ds


def build_all_opencap_motions():
    my_profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
    neutral_profile = build_neutral_profile(my_profile)
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    osim_engine = OpenSimBiomechEngine()

    bones_neutral_m = solve_skeleton(neutral_profile, gender="male")
    bones_neutral_f = solve_skeleton(neutral_profile, gender="female")

    exercises_out = {}
    order_ok = []
    n_samples = 19

    for spec in OPENCAP_TRIALS:
        mot_path = OPENCAP_DIR / spec["file"]
        if not mot_path.exists():
            print(f"[SKIP] 缺少 OpenCap 文件: {mot_path}")
            continue
        print(f"[OPENCAP -> OPENSIM 4.5] {spec['name']} ({spec['file']}) ...", flush=True)
        _, all_rows = load_mot_file(mot_path)
        standing_py = float(np.percentile([r.get("pelvis_ty", 0.95) for r in all_rows], 72))
        cycle_rows = [canonical_row(r) for r in extract_clean_cycle(all_rows, spec["kind"], n_samples=n_samples)]

        ex_entry = {
            "id": spec["id"],
            "name": spec["name"],
            "category": spec["category"],
            "source_note": spec["source_note"],
            "biomech_desc": spec["biomech_desc"],
            "modes": {},
        }

        # 先对这 19 帧 OpenCap 原生数据统一跑一次 OpenSim 4.5.2（两个展示模式共享真实 OpenCap 关节输入）
        if spec["airborne"]:
            for r in cycle_rows:
                r["_flight"] = r.get("pelvis_ty",0)>standing_py+.09
        osim_frames = [osim_engine.eval_frame_opensim(r) for r in cycle_rows]

        for mode_key, overlay_mine in (("ideal", False), ("personalized", True)):
            frames_m = []
            frames_f = []
            for f_idx, row in enumerate(cycle_rows):
                u = f_idx / (len(cycle_rows) - 1)
                osim_res = osim_frames[f_idx]

                bm, diag_m = solve_skeleton_from_opencap_row(
                    row, standing_py, spec["airborne"], my_profile, neutral_profile, "male", overlay_mine
                )
                deltas_m = mesh_deltas(bones_neutral_m, bm)
                musc_m = eval_exercise_frame_muscles(catalog, deltas_m, osim_res, bones_neutral_m)

                bf, diag_f = solve_skeleton_from_opencap_row(
                    row, standing_py, spec["airborne"], my_profile, neutral_profile, "female", overlay_mine
                )
                deltas_f = mesh_deltas(bones_neutral_f, bf, True)
                musc_f = eval_exercise_frame_muscles(catalog,deltas_f,osim_res,bones_neutral_f,"female")

                focus_rows = []
                for zh_lbl, os_base in spec["focus_muscles"]:
                    lm = osim_res.get(f"{os_base}_l", {"delta_pct": 0.0, "l_tilde": 1.0})
                    rm = osim_res.get(f"{os_base}_r", {"delta_pct": 0.0, "l_tilde": 1.0})
                    focus_rows.append({
                        "name": zh_lbl,
                        "osim_id": os_base,
                        "l_dl": lm["delta_pct"],
                        "r_dl": rm["delta_pct"],
                        "l_tilde": lm["l_tilde"],
                        "r_tilde": rm["l_tilde"],
                        "asym_pct": round(abs(lm["delta_pct"] - rm["delta_pct"]), 2),
                    })

                deltas_m_ser = {k: {"p0": v["p0"], "p1": v["p1"], "dq": v["dq"]} for k, v in deltas_m.items()}
                deltas_f_ser = {k: {"p0": v["p0"], "p1": v["p1"], "dq": v["dq"]} for k, v in deltas_f.items()}
                frames_m.append({"u": round(u, 4), "diag": diag_m, "focus": focus_rows, "bone_deltas": deltas_m_ser, "muscles": musc_m})
                frames_f.append({"u": round(u, 4), "diag": diag_f, "focus": focus_rows, "bone_deltas": deltas_f_ser, "muscles": musc_f})

            ex_entry["modes"][mode_key] = {
                "peak_diag": frames_m[len(frames_m) // 2]["diag"],
                "peak_focus": frames_m[len(frames_m) // 2]["focus"],
                "male_frames": frames_m,
                "female_frames": frames_f,
            }
        exercises_out[spec["id"]] = ex_entry
        order_ok.append(spec["id"])

    payload = {
        "schema_version": "2.0-stanford-opencap-mot",
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "solver": "Stanford OpenCap 真实动捕 (.mot) + OpenSim 4.5.2 (Rajagopal2023 + MoBL_ARMS)",
        "exercise_order": order_ok,
        "exercises": exercises_out,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    VIEWER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    (VIEWER_DATA_DIR / "exercises_data.json").write_text(text, encoding="utf-8")
    if VIEWER_DIST_DATA_DIR.parent.exists():
        VIEWER_DIST_DATA_DIR.mkdir(parents=True, exist_ok=True)
        (VIEWER_DIST_DATA_DIR / "exercises_data.json").write_text(text, encoding="utf-8")
    print(f"[ALL OPENCAP DONE] {len(order_ok)} 项 Stanford OpenCap 真实动捕求解完成！exercises_data.json = {len(text)/1024/1024:.2f} MB", flush=True)


if __name__ == "__main__":
    build_all_opencap_motions()
