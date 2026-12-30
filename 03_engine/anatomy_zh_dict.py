# -*- coding: utf-8 -*-
"""
TA2 国际解剖学标准：全身 600+ 骨骼肌英译中精准词典 + 区域/深浅层分类器
用于将 Z-Anatomy 提取出的全部独立肌肉网格自动映射为规范简体中文解剖名。
"""

import re
from typing import Tuple

# 核心解剖肌肉词典（按最长优先匹配）
MUSCLE_EXACT_OR_SUBSTR = [
    # ---- 头部与面部表情肌 / 咀嚼肌 ----
    ("occipitofrontalis", "枕额肌"),
    ("epicranius", "颅顶肌"),
    ("temporoparietalis", "颞顶肌"),
    ("procerus", "降眉间肌"),
    ("corrugator supercilii", "皱眉肌"),
    ("depressor supercilii", "降眉肌"),
    ("orbicularis oculi", "眼轮匝肌"),
    ("levator palpebrae superioris", "上睑提肌"),
    ("nasalis", "鼻肌"),
    ("depressor septi nasi", "降鼻中隔肌"),
    ("orbicularis oris", "口轮匝肌"),
    ("levator labii superioris alaeque nasi", "提上唇鼻翼肌"),
    ("levator labii superioris", "提上唇肌"),
    ("zygomaticus minor", "颧小肌"),
    ("zygomaticus major", "颧大肌"),
    ("levator anguli oris", "提口角肌"),
    ("risorius", "笑肌"),
    ("depressor anguli oris", "降口角肌"),
    ("depressor labii inferioris", "降下唇肌"),
    ("mentalis", "颏肌"),
    ("buccinator", "颊肌"),
    ("auricularis anterior", "耳前肌"),
    ("auricularis superior", "耳上肌"),
    ("auricularis posterior", "耳后肌"),
    ("masseter", "咬肌"),
    ("temporalis", "颞肌"),
    ("lateral pterygoid", "翼外肌"),
    ("medial pterygoid", "翼内肌"),
    ("genioglossus", "颏舌肌"),
    ("hyoglossus", "舌骨舌肌"),
    ("styloglossus", "茎突舌肌"),
    ("palatoglossus", "腭舌肌"),
    ("superior rectus", "上直肌（眼）"),
    ("inferior rectus", "下直肌（眼）"),
    ("medial rectus", "内直肌（眼）"),
    ("lateral rectus", "外直肌（眼）"),
    ("superior oblique", "上斜肌（眼）"),
    ("inferior oblique", "下斜肌（眼）"),
    ("tensor veli palatini", "腭帆张肌"),
    ("levator veli palatini", "腭帆提肌"),
    ("superior pharyngeal constrictor", "咽上缩肌"),
    ("middle pharyngeal constrictor", "咽中缩肌"),
    ("inferior pharyngeal constrictor", "咽下缩肌"),
    ("stylopharyngeus", "茎突咽肌"),
    ("cricothyroid", "环甲肌"),
    ("thyroarytenoid", "甲杓肌"),
    ("posterior cricoarytenoid", "环杓后肌"),
    ("lateral cricoarytenoid", "环杓侧肌"),

    # ---- 颈部与舌骨上下肌群 ----
    ("platysma", "颈阔肌"),
    ("sternocleidomastoid", "胸锁乳突肌"),
    ("digastric", "二腹肌"),
    ("stylohyoid", "茎突舌骨肌"),
    ("mylohyoid", "下颌舌骨肌"),
    ("geniohyoid", "颏舌骨肌"),
    ("sternohyoid", "胸骨舌骨肌"),
    ("sternothyroid", "胸骨甲状肌"),
    ("thyrohyoid", "甲状舌骨肌"),
    ("omohyoid", "肩胛舌骨肌"),
    ("anterior scalene", "前斜角肌"),
    ("middle scalene", "中斜角肌"),
    ("posterior scalene", "后斜角肌"),
    ("scalenus minimus", "最小斜角肌"),
    ("scalene", "斜角肌"),
    ("longus colli", "颈长肌"),
    ("longus capitis", "头长肌"),
    ("rectus capitis anterior", "头前直肌"),
    ("rectus capitis lateralis", "头外侧直肌"),
    ("rectus capitis posterior major", "头后大直肌"),
    ("rectus capitis posterior minor", "头后小直肌"),
    ("obliquus capitis superior", "头上斜肌"),
    ("obliquus capitis inferior", "头下斜肌"),
    ("splenius capitis", "头夹肌"),
    ("splenius cervicis", "颈夹肌"),
    ("semispinalis capitis", "头半棘肌"),
    ("semispinalis cervicis", "颈半棘肌"),
    ("semispinalis thoracis", "胸半棘肌"),
    ("semispinalis", "半棘肌"),

    # ---- 背部、脊柱深浅肌与胸腹壁 ----
    ("trapezius", "斜方肌"),
    ("latissimus dorsi", "背阔肌"),
    ("levator scapulae", "肩胛提肌"),
    ("rhomboid major", "大菱形肌"),
    ("rhomboid minor", "小菱形肌"),
    ("rhomboid", "菱形肌"),
    ("serratus posterior superior", "上后锯肌"),
    ("serratus posterior inferior", "下后锯肌"),
    ("serratus anterior", "前锯肌"),
    ("iliocostalis cervicis", "颈髂肋肌"),
    ("iliocostalis thoracis", "胸髂肋肌"),
    ("iliocostalis lumborum", "腰髂肋肌"),
    ("iliocostalis", "髂肋肌"),
    ("longissimus capitis", "头最长肌"),
    ("longissimus cervicis", "颈最长肌"),
    ("longissimus thoracis", "胸最长肌"),
    ("longissimus", "最长肌"),
    ("spinalis capitis", "头棘肌"),
    ("spinalis cervicis", "颈棘肌"),
    ("spinalis thoracis", "胸棘肌"),
    ("spinalis", "棘肌"),
    ("erector spinae", "竖脊肌"),
    ("multifidus", "多裂肌"),
    ("rotatores", "回旋肌"),
    ("rotator", "回旋肌"),
    ("interspinales", "棘间肌"),
    ("intertransversarii", "横突间肌"),
    ("levatores costarum", "肋提肌"),
    ("levator costae", "肋提肌"),
    ("pectoralis major", "胸大肌"),
    ("pectoralis minor", "胸小肌"),
    ("subclavius", "锁骨下肌"),
    ("external intercostal", "肋间外肌"),
    ("internal intercostal", "肋间内肌"),
    ("innermost intercostal", "肋间最内肌"),
    ("intercostal", "肋间肌"),
    ("subcostalis", "肋下肌"),
    ("subcostal", "肋下肌"),
    ("transversus thoracis", "胸横肌"),
    ("diaphragm", "膈肌"),
    ("rectus abdominis", "腹直肌"),
    ("pyramidalis", "锥状肌"),
    ("external oblique", "腹外斜肌"),
    ("internal oblique", "腹内斜肌"),
    ("transversus abdominis", "腹横肌"),
    ("quadratus lumborum", "腰方肌"),
    ("psoas major", "腰大肌"),
    ("psoas minor", "腰小肌"),
    ("iliacus", "髂肌"),
    ("cremaster", "提睾肌"),
    ("levator ani", "肛提肌"),
    ("pubococcygeus", "耻尾肌"),
    ("iliococcygeus", "髂尾肌"),
    ("puborectalis", "耻骨直肠肌"),
    ("coccygeus", "尾骨肌"),
    ("ischiococcygeus", "坐骨尾骨肌"),
    ("external anal sphincter", "肛门外括约肌"),
    ("bulbospongiosus", "球海绵体肌"),
    ("ischiocavernosus", "坐骨海绵体肌"),
    ("transverse perineal", "会阴横肌"),

    # ---- 肩带、上臂、前臂与手部全部肌肉 ----
    ("deltoid", "三角肌"),
    ("supraspinatus", "冈上肌"),
    ("infraspinatus", "冈下肌"),
    ("teres minor", "小圆肌"),
    ("teres major", "大圆肌"),
    ("subscapularis", "肩胛下肌"),
    ("coracobrachialis", "喙肱肌"),
    ("biceps brachii", "肱二头肌"),
    ("brachialis", "肱肌"),
    ("triceps brachii", "肱三头肌"),
    ("anconeus", "肘肌"),
    ("pronator teres", "旋前圆肌"),
    ("flexor carpi radialis", "桡侧腕屈肌"),
    ("palmaris longus", "掌长肌"),
    ("flexor carpi ulnaris", "尺侧腕屈肌"),
    ("flexor digitorum superficialis", "指浅屈肌"),
    ("flexor digitorum profundus", "指深屈肌"),
    ("flexor pollicis longus", "拇长屈肌"),
    ("pronator quadratus", "旋前方肌"),
    ("brachioradialis", "肱桡肌"),
    ("extensor carpi radialis longus", "桡侧腕长伸肌"),
    ("extensor carpi radialis brevis", "桡侧腕短伸肌"),
    ("extensor digitorum", "指伸肌"),
    ("extensor digiti minimi", "小指伸肌"),
    ("extensor carpi ulnaris", "尺侧腕伸肌"),
    ("supinator", "旋后肌"),
    ("abductor pollicis longus", "拇长展肌"),
    ("extensor pollicis brevis", "拇短伸肌"),
    ("extensor pollicis longus", "拇长伸肌"),
    ("extensor indicis", "示指伸肌"),
    ("abductor pollicis brevis", "拇短展肌"),
    ("flexor pollicis brevis", "拇短屈肌"),
    ("opponens pollicis", "拇对掌肌"),
    ("adductor pollicis", "拇收肌"),
    ("palmaris brevis", "掌短肌"),
    ("abductor digiti minimi", "小指展肌"),
    ("flexor digiti minimi brevis", "小指短屈肌"),
    ("opponens digiti minimi", "小指对掌肌"),
    ("dorsal interosse", "骨间背侧肌"),
    ("palmar interosse", "骨间掌侧肌"),
    ("lumbrical", "蚓状肌"),

    # ---- 骨盆、臀部、大腿、小腿与足部全部肌肉 ----
    ("gluteus maximus", "臀大肌"),
    ("gluteus medius", "臀中肌"),
    ("gluteus minimus", "臀小肌"),
    ("tensor fasciae latae", "阔筋膜张肌"),
    ("piriformis", "梨状肌"),
    ("obturator internus", "闭孔内肌"),
    ("obturator externus", "闭孔外肌"),
    ("superior gemellus", "上孖肌"),
    ("inferior gemellus", "下孖肌"),
    ("gemellus superior", "上孖肌"),
    ("gemellus inferior", "下孖肌"),
    ("quadratus femoris", "股方肌"),
    ("sartorius", "缝匠肌"),
    ("rectus femoris", "股直肌"),
    ("vastus lateralis", "股外侧肌"),
    ("vastus medialis", "股内侧肌"),
    ("vastus intermedius", "股中间肌"),
    ("articularis genus", "膝关节肌"),
    ("pectineus", "耻骨肌"),
    ("adductor longus", "长收肌"),
    ("adductor brevis", "短收肌"),
    ("adductor magnus", "大收肌"),
    ("adductor minimus", "小收肌"),
    ("gracilis", "股薄肌"),
    ("biceps femoris", "股二头肌"),
    ("semitendinosus", "半腱肌"),
    ("semimembranosus", "半膜肌"),
    ("tibialis anterior", "胫骨前肌"),
    ("extensor hallucis longus", "踇长伸肌"),
    ("extensor digitorum longus", "趾长伸肌"),
    ("fibularis tertius", "第三腓骨肌"),
    ("peroneus tertius", "第三腓骨肌"),
    ("fibularis longus", "腓骨长肌"),
    ("peroneus longus", "腓骨长肌"),
    ("fibularis brevis", "腓骨短肌"),
    ("peroneus brevis", "腓骨短肌"),
    ("gastrocnemius", "腓肠肌"),
    ("soleus", "比目鱼肌"),
    ("plantaris", "跖肌"),
    ("popliteus", "腘肌"),
    ("tibialis posterior", "胫骨后肌"),
    ("flexor digitorum longus", "趾长屈肌"),
    ("flexor hallucis longus", "踇长屈肌"),
    ("extensor digitorum brevis", "趾短伸肌"),
    ("extensor hallucis brevis", "踇短伸肌"),
    ("abductor hallucis", "踇展肌"),
    ("flexor digitorum brevis", "趾短屈肌"),
    ("quadratus plantae", "足底方肌"),
    ("flexor hallucis brevis", "踇短屈肌"),
    ("adductor hallucis", "踇收肌"),
    ("plantar interosse", "足底骨间肌"),
]

# 修饰词后缀/头束补充翻译
MODIFIER_TAGS = [
    ("clavicular part", "锁骨部"),
    ("sternocostal part", "胸肋部"),
    ("abdominal part", "腹部"),
    ("descending part", "上部（降部）"),
    ("transverse part", "中部（横部）"),
    ("ascending part", "下部（升部）"),
    ("long head", "长头"),
    ("short head", "短头"),
    ("lateral head", "外侧头"),
    ("medial head", "内侧头"),
    ("superficial part", "浅部"),
    ("deep part", "深部"),
    ("anterior belly", "前腹"),
    ("posterior belly", "后腹"),
    ("superior belly", "上腹"),
    ("inferior belly", "下腹"),
    ("frontal belly", "额腹"),
    ("occipital belly", "枕腹"),
    ("orbital part", "眶部"),
    ("palpebral part", "睑部"),
    ("oblique head", "斜头"),
    ("transverse head", "横头"),
    ("humeral head", "肱骨头"),
    ("ulnar head", "尺骨头"),
    ("radial head", "桡骨头"),
    ("tendon", "肌腱"),
    ("aponeurosis", "腱膜"),
]


def parse_side(raw_name: str) -> Tuple[str, str]:
    """识别左/右/中线，返回 (side_code, side_zh)"""
    low = raw_name.strip().lower()
    if low.endswith(".l") or " left" in low or low.startswith("left ") or "_l" in low or ".l." in low:
        return "left", "左侧"
    if low.endswith(".r") or " right" in low or low.startswith("right ") or "_r" in low or ".r." in low:
        return "right", "右侧"
    return "mid", ""


def translate_muscle_name(raw_name: str) -> Tuple[str, str, str]:
    """
    将 Z-Anatomy 原始对象名转为 (name_zh, clean_en, side_code)
    """
    side_code, side_zh = parse_side(raw_name)
    # 清理 .l / .r / .001 后缀
    clean = re.sub(r"\.(l|r)(\.\d+)?$", "", raw_name.strip(), flags=re.IGNORECASE)
    clean = re.sub(r"\.\d+$", "", clean).strip()
    low = clean.lower()

    zh_base = ""
    for k, v in MUSCLE_EXACT_OR_SUBSTR:
        if k in low:
            zh_base = v
            break

    # 补充部位/头束细分修饰
    mods = []
    for mk, mv in MODIFIER_TAGS:
        if mk in low and mv not in zh_base:
            mods.append(mv)
    # 若带编号（如第一/第二骨间肌、第3肋间肌）
    num_m = re.search(r"\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|\d+)\b", low)
    num_map = {"first": "第1", "second": "第2", "third": "第3", "fourth": "第4", "fifth": "第5",
               "1st": "第1", "2nd": "第2", "3rd": "第3", "4th": "第4", "5th": "第5"}
    if num_m and zh_base:
        tok = num_m.group(1)
        mods.append(num_map.get(tok, f"第{tok}"))

    if not zh_base:
        zh_base = clean  # 极少数生僻细分肌保留标准解剖名确保不丢信息

    mod_str = f"（{'·'.join(mods[:2])}）" if mods else ""
    name_zh = f"{side_zh}{zh_base}{mod_str}"
    return name_zh, clean, side_code


def classify_region_and_layer(raw_name: str, center_y_norm: float, dist_from_center_xz: float) -> Tuple[str, str]:
    """
    根据解剖学关键词 + 3D 空间归一化高度/径向深度，自动把 600+ 块肌肉归入 6 大解剖区域与 3 个深浅层
    center_y_norm: 0.0(足底) ~ 1.0(头顶)
    """
    low = raw_name.lower()

    # 1. 区域判定
    if any(k in low for k in (
        "masseter", "temporalis", "pterygoid", "orbicularis", "zygomatic", "buccinator", "mentalis",
        "frontalis", "occipitofrontalis", "nasalis", "procerus", "corrugator", "risorius", "labii",
        "anguli oris", "auricularis", "glossus", "palatin", "pharyng", "rectus", "oblique", "crico", "thyroarytenoid"
    )) and center_y_norm > 0.85:
        region = "face_jaw"
    elif center_y_norm > 0.89:
        region = "face_jaw"
    elif any(k in low for k in (
        "sternocleidomastoid", "scalene", "platysma", "hyoid", "digastric", "longus colli", "longus capitis",
        "rectus capitis", "obliquus capitis", "splenius", "levator scapulae", "cervicis"
    )) or (0.81 < center_y_norm <= 0.89):
        region = "neck"
    elif any(k in low for k in (
        "deltoid", "biceps brachii", "triceps", "brachialis", "coracobrachialis", "supraspinatus",
        "infraspinatus", "teres", "subscapularis", "carpi", "digitorum", "pollicis", "indicis",
        "pronator", "supinator", "palmar", "lumbrical", "anconeus", "brachioradialis", "opponens",
        "trapezius", "rhomboid", "pectoralis", "serratus anterior", "latissimus", "subclavius"
    )) and center_y_norm > 0.42:
        region = "shoulder_arm"
    elif any(k in low for k in (
        "gluteus", "piriformis", "obturator", "gemellus", "quadratus femoris", "tensor fasciae",
        "iliacus", "levator ani", "coccygeus", "perineal", "sphincter", "bulbospongiosus", "ischiocavernosus"
    )):
        region = "pelvis_hip"
    elif any(k in low for k in (
        "femoris", "vastus", "sartorius", "gracilis", "pectineus", "adductor", "semitendinosus",
        "semimembranosus", "tibialis", "fibularis", "peroneus", "gastrocnemius", "soleus", "plantaris",
        "popliteus", "hallucis", "plantae", "genus"
    )) or center_y_norm < 0.45:
        region = "legs_feet"
    else:
        region = "spine_core"

    # 2. 深浅层判定
    if any(k in low for k in (
        "multifidus", "rotator", "interspin", "intertransvers", "suboccipital", "rectus capitis",
        "obliquus capitis", "longus colli", "longus capitis", "pterygoid", "scalene", "psoas",
        "quadratus lumborum", "iliacus", "pectoralis minor", "subclavius", "transversus", "innermost",
        "internal intercostal", "subcost", "diaphragm", "profundus", "supinator", "pronator quadratus",
        "interosse", "piriformis", "obturator", "gemellus", "quadratus femoris", "gluteus minimus",
        "popliteus", "tibialis posterior", "vastus intermedius", "deep"
    )):
        layer = "deep"
    elif any(k in low for k in (
        "trapezius", "latissimus", "pectoralis major", "deltoid", "rectus abdominis", "external oblique",
        "sternocleidomastoid", "platysma", "masseter", "orbicularis", "zygomatic", "frontalis",
        "biceps", "triceps", "brachioradialis", "gluteus maximus", "tensor fasciae", "sartorius",
        "rectus femoris", "vastus lateralis", "vastus medialis", "gastrocnemius", "tibialis anterior",
        "superficial"
    )):
        layer = "superficial"
    else:
        layer = "mid" if dist_from_center_xz > 0.055 else "deep"

    return region, layer


# Raw Z-Anatomy object names are also used by the renderer. Keep them unchanged.
_BONES = {
    "Anterior cells of ethmoid bone": "前筛小房", "Middle cells of ethmoid bone": "中筛小房",
    "Posterior cells of ethmoid bone": "后筛小房",
    "Anterior meniscotibial ligament (Lateral meniscus)": "外侧半月板胫骨前韧带",
    "Anterior meniscotibial ligament (Medial meniscus)": "内侧半月板胫骨前韧带",
    "Posterior meniscotibial ligament (Lateral meniscus)": "外侧半月板胫骨后韧带",
    "Posterior meniscotibial ligament (Medial meniscus)": "内侧半月板胫骨后韧带",
    "Articular disc of distal radio-ulnar joint": "桡尺远侧关节盘",
    "Articular disc of temporomandibular joint": "颞下颌关节盘",
    "Arytenoid cartilage": "杓状软骨", "Atlas (C1)": "寰椎", "Axis (C2)": "枢椎",
    "Body of sternum": "胸骨体", "Calcaneus": "跟骨", "Capitate bone": "头状骨",
    "Clavicle": "锁骨", "Coccyx": "尾骨", "Corniculate cartilage": "小角软骨",
    "Cricoid cartilage": "环状软骨", "Cuboid bone": "骰骨", "Ethmoid bone": "筛骨",
    "Femur": "股骨", "Fibula": "腓骨", "Frontal bone": "额骨", "Hamate bone": "钩骨",
    "Hip bone": "髋骨", "Humerus": "肱骨", "Hyoid bone": "舌骨", "Incus": "砧骨",
    "Inferior nasal concha bone": "下鼻甲", "Intermediate cuneiform bone": "中间楔骨",
    "Lacrimal bone": "泪骨", "Lateral cuneiform bone": "外侧楔骨", "Lateral meniscus": "外侧半月板",
    "Lateral process of nasal septal cartilage": "鼻中隔软骨外侧突", "Lunate bone": "月骨",
    "Major alar cartilage": "大翼软骨", "Malleus": "锤骨", "Mandible": "下颌骨",
    "Manubrium of sternum": "胸骨柄", "Maxilla": "上颌骨", "Medial cuneiform bone": "内侧楔骨",
    "Medial meniscus": "内侧半月板", "Nasal bone": "鼻骨", "Nasal septal cartilage": "鼻中隔软骨",
    "Navicular bone": "足舟骨", "Occipital bone": "枕骨", "Palatine bone": "腭骨",
    "Parietal bone": "顶骨", "Patella": "髌骨", "Pisiform bone": "豌豆骨",
    "Pubic symphysis": "耻骨联合", "Radius": "桡骨", "Sacrum": "骶骨", "Scaphoid bone": "手舟骨",
    "Scapula": "肩胛骨", "Sesamoid bones of foot": "足籽骨", "Sinus of frontal bone": "额窦",
    "Sinus of sphenoid bone": "蝶窦", "Sphenoid bone": "蝶骨", "Stapes": "镫骨", "Talus": "距骨",
    "Temporal bone": "颞骨", "Thyroid cartilage": "甲状软骨", "Tibia": "胫骨",
    "Trapezium bone": "大多角骨", "Trapezoid bone": "小多角骨", "Triquetrum bone": "三角骨",
    "Ulna": "尺骨", "Vomer": "犁骨", "Xiphoid process": "剑突", "Zygomatic bone": "颧骨",
}
for i, number in enumerate("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split(), 1):
    _BONES[f"{number.title()} rib"] = f"第{i}肋"
    _BONES[f"Costal cartilage of {number} rib"] = f"第{i}肋软骨"
    if i <= 5:
        _BONES[f"{number.title()} metacarpal bone"] = f"第{i}掌骨"
        _BONES[f"{number.title()} metatarsal bone"] = f"第{i}跖骨"
        for part, label in [("Proximal", "近节"), ("Middle", "中节"), ("Distal", "远节")]:
            _BONES[f"{part} phalanx of {number} finger of hand"] = f"第{i}指{label}指骨"
            _BONES[f"{part} phalanx of {number} finger of foot"] = f"第{i}趾{label}趾骨"
for jaw, label in [("Upper", "上颌"), ("Lower", "下颌")]:
    for tooth, name in [("canine", "尖牙"), ("medial incisor", "中切牙"), ("lateral incisor", "侧切牙"),
                        ("first molar tooth", "第一磨牙"), ("second molar tooth", "第二磨牙"),
                        ("first premolar", "第一前磨牙"), ("second premolar", "第二前磨牙")]:
        _BONES[f"{jaw} {tooth}"] = label + name


def bone_name_zh(raw_name: str) -> str:
    side = {".l": "左", ".r": "右"}.get(raw_name[-2:], "")
    name = raw_name[:-2] if side else raw_name
    if name.startswith("Intervertebral disc "):
        return name.split()[-1] + " 椎间盘"
    if name.startswith("Vertebra "):
        code = name.split()[-1]
        return f"第{code[1:]}{'颈胸腰'['CTL'.index(code[0])]}椎"
    return side + _BONES[name]
