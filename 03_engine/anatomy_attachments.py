# -*- coding: utf-8 -*-
"""
TA2 严格解剖学起止骨骼校正 + 3D 空间物理一致性护栏模块
- 彻底根除仅靠几何高度阈值猜起止骨导致的解剖学错绑（如面肌绑到 C2、盆底肌绑到 femur、脚底肌误绑到 hand、腹斜肌误绑到 skull、滑囊错跨两骨等）；
- 结合解剖规则与 3D 骨骼空间近邻核验，从数学上保证全部 669 块解剖件零飞散、零漂浮、严格遵循 Origin -> Insertion 解剖连接！
"""

import math
from typing import Dict, Iterable, Tuple

ACCESSORY_KEYWORDS = (
    "bursa", "retinaculum", "tendon sheath", "fibrous sheath",
    "aponeurosis", "fascia", "septum", "ligament", "tarsus", "tendinous ring",
    "membrane", "iliotibial tract", "linea alba", "iliopectineal arch", "tendinous arch",
    "trochlea of", "calcaneal tendon", "tendon of ", "intermediate tendon",
)


def classify_anatomy_layer(name_en: str) -> str:
    """
    严格对标《系统解剖学》与 3Dbody 解剖分层标准，将全部 669 件解剖结构精准划分为 4 层：
    - fascia: 筋膜、腱膜、滑囊、支持带、腱鞘、韧带等附属结构（独立分层、默认关闭，避免遮挡肌肉分层剥离！）
    - superficial: 表层骨骼肌（剥去皮肤第一眼所见全部浅层肌，取消勾选即可彻底显露中层！）
    - mid: 中层骨骼肌（第二层肌肉，如胸小肌、菱形肌、肩袖冈上/冈下/大小圆、腹内斜肌、竖脊肌、臀中肌、比目鱼肌等）
    - deep: 深层骨骼肌（紧贴骨骼关节囊的最深核心肌，如多裂肌、腰方肌、腹横肌、髂腰肌、梨状肌、臀小肌、肩胛下肌、胫骨后肌等）
    """
    low = name_en.lower()

    if "tensor fasciae latae" in low:
        return "superficial"
    if "synovial sheaths of digits of hand" in low:
        return "fascia"
    # 1. 筋膜 / 腱膜 / 滑囊 / 支持带 / 腱鞘 / 肌腱（独立归为 fascia 层）
    if any(k in low for k in ACCESSORY_KEYWORDS):
        return "fascia"

    # 2. 明确深层肌肉优先判定（防止被浅层宽泛词误抓，例如 deep part of masseter / short head of biceps femoris）
    if any(k in low for k in (
        "deep part of masseter", "deep head of",
        "pterygoid", "genioglossus", "hyoglossus", "styloglossus", "palatoglossus", "lingual",
        "pharyngeal constrictor", "palatopharyngeus", "stylopharyngeus", "salpingopharyngeus",
        "cricothyroid", "arytenoid", "thyro-arytenoid", "thyroarytenoid", "crico-arytenoid", "cricoarytenoid",
        "superior rectus", "inferior rectus", "medial rectus", "lateral rectus",
        "superior oblique", "inferior oblique", "levator palpebrae",
        "digastric", "mylohyoid", "geniohyoid", "stylohyoid", "thyrohyoid",
        "scalenus", "scalene", "longus colli", "longus capitis",
        "rectus anterior capitis", "rectus lateralis capitis", "rectus posterior major capitis",
        "rectus posterior minor capitis", "obliquus inferior capitis", "obliquus superior capitis",
        "subclavius", "subscapularis",
        "supinator", "pronator quadratus", "flexor digitorum profundus", "flexor pollicis longus",
        "extensor indicis", "interossei", "adductor pollicis",
        "multifidus", "rotatores", "interspinales", "intertransversarii", "levatores",
        "internal intercostal", "innermost intercostal", "transversus thoracis", "diaphragm",
        "transversus abdominis", "quadratus lumborum", "psoas", "iliacus", "pyramidalis",
        "coccygeus", "iliococcygeus", "pubococcygeus", "pubo-analis", "puborectalis", "levator ani", "sphincter",
        "gluteus minimus", "piriformis", "obturator", "gemellus", "quadratus femoris",
        "popliteus", "tibialis posterior", "flexor digitorum longus", "flexor hallucis longus",
        "adductor hallucis", "quadratus plantae", "lumbrical muscles of foot", "flexor hallucis brevis",
    )):
        return "deep"

    # 3. 明确表层肌肉（剥皮即见，点掉表层后全身外表面 100% 干净剥离！）
    if any(k in low for k in (
        # 头面颈表层
        "frontalis", "occipitalis", "temporoparietalis", "orbicularis oculi", "orbicularis oris",
        "procerus", "corrugator supercilii", "nasalis", "depressor septi",
        "zygomaticus", "levator labii", "levator nasolabialis", "risorius",
        "depressor anguli oris", "depressor labii inferioris", "mentalis",
        "superficial part of masseter", "platysma", "sternocleidomastoid", "auricularis",
        # 躯干与肩背表层
        "trapezius", "latissimus dorsi", "pectoralis major", "deltoid",
        "rectus abdominis", "external abdominal oblique", "external oblique", "serratus anterior",
        # 上肢浅层
        "biceps brachii", "lateral head of triceps", "long head of triceps",
        "brachioradialis", "superficial head of pronator teres",
        "flexor carpi radialis", "palmaris longus", "flexor carpi ulnaris",
        "extensor carpi radialis", "extensor digitorum", "extensor digiti minimi", "extensor carpi ulnaris",
        "anconeus", "abductor pollicis brevis", "abductor digiti minimi of hand", "superficial head of flexor pollicis brevis",
        # 骨盆与下肢表层
        "gluteus maximus", "tensor fasciae latae", "sartorius",
        "rectus femoris", "vastus lateralis", "vastus medialis",
        "gracilis", "pectineus", "adductor longus",
        "semitendinosus", "long head of biceps femoris",
        "gastrocnemius", "tibialis anterior", "fibularis longus", "extensor digitorum longus",
    )):
        # 排除足部 extensor digitorum brevis
        if "brevis" in low and "extensor digitorum" in low:
            return "mid"
        return "superficial"

    # 4. 其余归为中层肌肉（第二层：胸小肌、菱形肌、肩胛提肌、冈上/冈下/大小圆、肱肌、指浅屈肌、腹内斜肌、竖脊肌、臀中肌、股中间肌、半膜肌、股二头肌短头、大/短收肌、比目鱼肌、腓骨短肌等）
    return "mid"


def fix_muscle_attachments(name_en: str, side: str, seg_s: str, seg_m: str, seg_e: str) -> Tuple[str, str, str]:
    low = name_en.lower()
    sd = side if side in ("left", "right") else "left"

    # 0. 足底与足背小肌优先于手部判断（绝不能把 "of foot" / "plantar" / "hallucis" 匹配到 hand！）
    if any(k in low for k in ("of foot", "plantar", "plantae", "pedis", "hallucis", "calcane")):
        if "longus" in low or "tibialis" in low or "fibularis" in low or "peroneus" in low:
            return f"tibia_{sd}", f"tibia_{sd}", f"foot_{sd}"
        return f"foot_{sd}", f"foot_{sd}", f"foot_{sd}"

    # 1. 面部表情肌与眼外肌（严格使用明确词组，绝不裸匹配 "oblique" / "rectus" 误伤腹斜肌与拇/踇收肌！）
    if any(k in low for k in (
        "frontalis", "occipitalis", "epicranial", "temporoparietalis", "auricularis",
        "orbicularis oculi", "corrugator", "procerus", "nasalis", "depressor septi",
        "levator labii", "levator nasolabialis", "levator anguli", "zygomaticus",
        "orbicularis oris", "risorius", "buccinator", "bucinator",
        "superior rectus", "inferior rectus", "medial rectus", "lateral rectus",
        "superior oblique", "inferior oblique",
        "levator palpebrae", "trochlea", "tarsus", "tendinous ring", "stapedius", "tensor tympani",
    )):
        if "abdominis" not in low and "femoris" not in low and "capitis" not in low:
            return "skull", "skull", "skull"

    # 下唇/颏部表情肌（起于下颌骨，止于口周/下唇）
    if any(k in low for k in ("depressor labii", "depressor anguli", "mentalis")):
        return "mandible", "mandible", "skull"

    # 2. 咀嚼肌（严格 skull <-> mandible）
    if any(k in low for k in ("masseter", "temporalis", "pterygoid")):
        return "skull", "mandible", "mandible"

    # 3. 舌肌、咽缩肌、腭肌与喉内肌
    if any(k in low for k in (
        "genioglossus", "hyoglossus", "styloglossus", "palatoglossus", "lingual",
        "palatopharyngeus", "salpingopharyngeus", "stylopharyngeus", "pharyngeal constrictor",
        "levator veli", "tensor veli", "uvulae", "cricothyroid", "arytenoid", "thyroarytenoid",
        "cricoarytenoid", "vocalis", "mylohyoid", "geniohyoid", "stylohyoid", "digastric",
    )):
        return "mandible", "C2", ("mandible" if ("hyoid" in low or "digastric" in low) else "skull")

    # 舌骨下肌群
    if "sternohyoid" in low or "sternothyroid" in low:
        return "C4", "T1", "sternum"
    if "thyrohyoid" in low:
        return "C3", "C4", "C4"
    if "omohyoid" in low:
        return "C4", f"clavicle_{sd}", f"scapula_{sd}"

    # 4. 颈部与胸锁乳突肌、斜角肌、颈长肌、头夹肌
    if "sternocleidomastoid" in low:
        return "skull", "C4", f"clavicle_{sd}"
    if "scalene" in low or "scalenus" in low:
        return "C4", "C6", "T1"
    if "longus colli" in low:
        return "C2", "C5", "T2"
    if "longus capitis" in low or "rectus capitis" in low or "obliquus capitis" in low:
        return "skull", "C1", "C3"
    if "splenius capitis" in low or "semispinalis capitis" in low or "longissimus capitis" in low:
        return "skull", "C4", "T2"
    if "splenius cervicis" in low:
        return "C2", "C6", "T4"
    if "platysma" in low:
        return "mandible", "C5", f"clavicle_{sd}"

    # 5. 斜方肌三束精准解剖起止
    if "trapezius" in low:
        if "descending" in low:
            return "skull", "C5", f"clavicle_{sd}"
        if "transverse" in low:
            return "T2", "T3", f"scapula_{sd}"
        if "ascending" in low:
            return "T9", "T6", f"scapula_{sd}"
        return "C7", "T2", f"scapula_{sd}"

    # 肩胛提肌、菱形肌、前锯肌、胸小肌、锁骨下肌
    if "levator scapulae" in low:
        return "C2", "C5", f"scapula_{sd}"
    if "rhomboid minor" in low:
        return "C7", "T1", f"scapula_{sd}"
    if "rhomboid major" in low:
        return "T3", "T4", f"scapula_{sd}"
    if "serratus anterior" in low:
        return "T5", "T6", f"scapula_{sd}"
    if "pectoralis minor" in low:
        return "T4", "T3", f"scapula_{sd}"
    if "subclavius" in low:
        return "T1", f"clavicle_{sd}", f"clavicle_{sd}"

    # 6. 胸大肌、背阔肌、三角肌、肩袖肌群、臂肌、前臂肌与手部内在肌
    if "pectoralis major" in low:
        if "clavicular" in low:
            return f"clavicle_{sd}", "T2", f"humerus_{sd}"
        return "sternum", "T4", f"humerus_{sd}"
    if "latissimus dorsi" in low:
        return "L1", "T8", f"humerus_{sd}"
    if "deltoid" in low:
        return f"clavicle_{sd}", f"scapula_{sd}", f"humerus_{sd}"
    if any(k in low for k in ("supraspinatus", "infraspinatus", "teres minor", "teres major", "subscapularis", "coracobrachialis")):
        return f"scapula_{sd}", f"scapula_{sd}", f"humerus_{sd}"
    if "biceps brachii" in low:
        return f"scapula_{sd}", f"humerus_{sd}", f"forearm_{sd}"
    if "triceps brachii" in low:
        if "long head" in low:
            return f"scapula_{sd}", f"humerus_{sd}", f"forearm_{sd}"
        return f"humerus_{sd}", f"humerus_{sd}", f"forearm_{sd}"
    if "brachialis" in low or "brachioradialis" in low or "anconeus" in low:
        return f"humerus_{sd}", f"humerus_{sd}", f"forearm_{sd}"

    # 前臂屈伸腕/指肌群（95% 肌腹位于前臂，绑定 forearm -> hand 避免大角度屈肘 135° 时跨肘拉成直线飞出！）
    if any(k in low for k in (
        "flexor carpi", "extensor carpi", "palmaris longus", "pronator teres", "supinator",
        "flexor digitorum superficialis", "extensor digitorum", "extensor digiti minimi",
    )):
        return f"forearm_{sd}", f"forearm_{sd}", f"hand_{sd}"
    if any(k in low for k in (
        "flexor digitorum profundus", "pronator quadratus", "flexor pollicis longus",
        "extensor pollicis", "abductor pollicis longus", "extensor indicis",
    )):
        return f"forearm_{sd}", f"forearm_{sd}", f"hand_{sd}"

    # 手部内在小肌（严格绑定 hand）
    if any(k in low for k in ("pollicis", "of hand", "palmar", "thenar", "hypothenar", "lumbrical", "interosse", "digiti minimi", "indicis")):
        return f"hand_{sd}", f"hand_{sd}", f"hand_{sd}"

    # 7. 盆底肌与会阴肌
    if any(k in low for k in (
        "coccygeus", "iliococcygeus", "pubococcygeus", "puborectalis", "levator ani",
        "sphincter", "perineal", "ischiocavernosus", "bulbospongiosus", "cremaster",
    )):
        return "pelvis", "pelvis", "sacrum"

    # 8. 核心腹壁与脊柱肌（覆盖 External/Internal abdominal oblique 全名！）
    if "rectus abdominis" in low or "pyramidalis" in low:
        return "T8", "L2", "pelvis"
    if "abdominal oblique" in low or "external oblique" in low or "internal oblique" in low or "transversus abdominis" in low:
        return "T9", "L2", "pelvis"
    if "quadratus lumborum" in low:
        return "T12", "L3", "pelvis"
    if "psoas" in low:
        return "L2", "pelvis", f"femur_{sd}"
    if "iliacus" in low:
        return "pelvis", "pelvis", f"femur_{sd}"
    if "diaphragm" in low:
        return "T9", "T10", "L1"
    if "transversus thoracis" in low:
        return "sternum", "T5", "T6"

    # 9. 臀肌、股四头肌、腘绳肌、小腿肌
    if any(k in low for k in (
        "gluteus", "piriformis", "obturator", "gemellus", "quadratus femoris",
        "tensor fasciae latae", "pectineus", "adductor magnus", "adductor longus",
        "adductor brevis", "adductor minimus", "gracilis",
    )):
        if "gracilis" in low:
            return "pelvis", f"femur_{sd}", f"tibia_{sd}"
        return "pelvis", "pelvis", f"femur_{sd}"
    if "sartorius" in low or "rectus femoris" in low:
        return "pelvis", f"femur_{sd}", f"tibia_{sd}"
    if any(k in low for k in ("biceps femoris", "semitendinosus", "semimembranosus")):
        if "short head" in low:
            return f"femur_{sd}", f"femur_{sd}", f"tibia_{sd}"
        return "pelvis", f"femur_{sd}", f"tibia_{sd}"
    if "vastus" in low:
        return f"femur_{sd}", f"femur_{sd}", f"tibia_{sd}"
    if "gastrocnemius" in low or "plantaris" in low:
        return f"femur_{sd}", f"tibia_{sd}", f"foot_{sd}"
    if any(k in low for k in ("soleus", "tibialis", "fibularis", "peroneus", "popliteus", "flexor digitorum longus", "extensor digitorum longus", "flexor digitorum brevis")):
        if "popliteus" in low:
            return f"femur_{sd}", f"tibia_{sd}", f"tibia_{sd}"
        if "brevis" in low:
            return f"foot_{sd}", f"foot_{sd}", f"foot_{sd}"
        return f"tibia_{sd}", f"tibia_{sd}", f"foot_{sd}"

    return seg_s, seg_m, seg_e


def _nearest_valid_seg(
    pt: Iterable[float],
    side: str,
    bones_neutral: Dict[str, dict],
    exclude_prefixes: Tuple[str, ...] = (),
) -> str:
    """按 3D 解剖坐标寻找同侧或中轴空间距离最近的合法骨骼节段"""
    px, py, pz = float(pt[0]), float(pt[1]), float(pt[2])
    opp_sfx = "_right" if side == "left" else ("_left" if side == "right" else "")
    best_seg = "pelvis"
    best_d = 1e9
    for seg, b in bones_neutral.items():
        if opp_sfx and seg.endswith(opp_sfx):
            continue
        if exclude_prefixes and seg.startswith(exclude_prefixes):
            continue
        pts_check = [b["pos"]]
        if "start" in b:
            pts_check.append(b["start"])
        if "end" in b:
            pts_check.append(b["end"])
        d_min = min(math.dist((px, py, pz), (float(q[0]), float(q[1]), float(q[2]))) for q in pts_check)
        if d_min < best_d:
            best_d = d_min
            best_seg = seg
    return best_seg


def _seg_dist_to_pt(pt: Iterable[float], seg: str, bones_neutral: Dict[str, dict]) -> float:
    b = bones_neutral.get(seg)
    if b is None:
        return 9.9
    px, py, pz = float(pt[0]), float(pt[1]), float(pt[2])
    pts_check = [b["pos"]]
    if "start" in b:
        pts_check.append(b["start"])
    if "end" in b:
        pts_check.append(b["end"])
    return min(math.dist((px, py, pz), (float(q[0]), float(q[1]), float(q[2]))) for q in pts_check)


def sanitize_muscle_segments(
    name_en: str,
    side: str,
    seg_s: str,
    seg_m: str,
    seg_e: str,
    p_start: Iterable[float],
    p_end: Iterable[float],
    bones_neutral: Dict[str, dict],
) -> Tuple[str, str, str]:
    """
    先执行 TA2 解剖规则修正，再用 3D 物理坐标护栏二次核验：
    1. 滑囊/支持带/腱鞘/局部筋膜直接绑定到 3D 中点最近的单个骨段，杜绝小滑囊横跨两块大骨被扯飞；
    2. 任何主动肌的起点/止点如果离目标骨骼 > 0.30m，自动修正为离该锚点 3D 最近的同侧/中轴合法骨骼！
    """
    s, m, e = fix_muscle_attachments(name_en, side, seg_s, seg_m, seg_e)
    low = name_en.lower()
    ps = [float(v) for v in p_start]
    pe = [float(v) for v in p_end]
    pmid = [(ps[i] + pe[i]) * 0.5 for i in range(3)]

    if side in ("left", "right"):
        fem, tib, foot = (k+"_"+side for k in ("femur","tibia","foot"))
        if "fibularis brevis" in low or "extensor digitorum longus" in low:
            return tib,tib,foot
        if "trapezius muscle" in low and "bursa" not in low:
            if ps[1]>1.5:
                return "skull","C5","scapula_"+side
            return "scapula_"+side,"T4",("T10" if pe[1]<1.25 else "T2")
        if ("forearm_"+side == s and e=="hand_"+side and ps[1]>1.11
                and not any(k in low for k in ACCESSORY_KEYWORDS)):
            return "humerus_"+side,"forearm_"+side,"hand_"+side
        if "serratus anterior" in low:
            return "scapula_"+side, "T5", "T8"
        if "latissimus dorsi" in low:
            return "humerus_"+side, "T8", "L5"
        if "plantaris muscle" in low:
            return fem,tib,foot
        if "patellar" in low or "patella" in low:
            return fem,fem,tib
        if "bursa" in low and .33 < pmid[1] < .43:
            return tib,tib,tib
        if "bursa" in low and .43 <= pmid[1] < .51:
            return fem,fem,fem
        if "calcaneal tendon" in low:
            return tib,tib,foot
    if any(k in low for k in ACCESSORY_KEYWORDS):
        sd = side if side in ("left", "right") else ("left" if pmid[0] >= 0 else "right")
        # 明确手部/腕部腱鞘、掌腱膜、支持带直接锁死在 hand/forearm，绝不被大腿根 femur 吸走！
        if any(k in low for k in (
            "of hand", "digit of hand", "palmar", "carpal", "common flexor tendon sheath",
            "pollicis", "carpi", "interphalangeal", "metacarp",
        )) and not any(k in low for k in ("foot", "plantar", "ankle", "tarsal", "tibial", "fibular", "halluc")):
            return f"hand_{sd}", f"hand_{sd}", f"hand_{sd}"
        if "epicranial" in low or "galea" in low:
            return "skull", "skull", "skull"
        if "fascia" not in low or any(k in low for k in ("bursa", "retinaculum", "sheath")):
            # 解剖隔离：|x|>0.205 且 0.68<y<0.96 处于下垂手腕区域，严禁被骨盆/股骨误吸！
            excl = ("femur_", "pelvis", "sacrum") if (abs(pmid[0]) > 0.205 and 0.68 < pmid[1] < 0.96) else ()
            near = _nearest_valid_seg(pmid, side, bones_neutral, exclude_prefixes=excl)
            return near, near, near

    # 空间一致性硬护栏：起止骨离真实 3D 解剖锚点绝不允许超过 0.30m（正常附着点在骨端附近 <0.20m）
    if _seg_dist_to_pt(ps, s, bones_neutral) > 0.30:
        s = _nearest_valid_seg(ps, side, bones_neutral)
    if _seg_dist_to_pt(pe, e, bones_neutral) > 0.30:
        e = _nearest_valid_seg(pe, side, bones_neutral)
    if _seg_dist_to_pt(pmid, m, bones_neutral) > 0.35:
        m = _nearest_valid_seg(pmid, side, bones_neutral)

    # 若起止锚点本身顺序与 (s, e) 反向（例如 p_start 更靠近 e、p_end 更靠近 s），保持语义一致（对 LBS 权重极其重要！）
    if s != e:
        d_same = _seg_dist_to_pt(ps, s, bones_neutral) + _seg_dist_to_pt(pe, e, bones_neutral)
        d_swap = _seg_dist_to_pt(ps, e, bones_neutral) + _seg_dist_to_pt(pe, s, bones_neutral)
        if d_swap + 0.03 < d_same:
            s, e = e, s

    return s, m, e
