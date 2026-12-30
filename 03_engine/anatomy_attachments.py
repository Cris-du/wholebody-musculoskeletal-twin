# -*- coding: utf-8 -*-
"""
从网格目录生成解剖连接。命名规则优先，空间近邻仅修复未识别的连接。
"""

import math
import re
from typing import Dict, Iterable, Tuple

ACCESSORY_KEYWORDS = (
    "bursa", "retinaculum", "tendon sheath", "fibrous sheath", "synovial sheath",
    "aponeurosis", "fascia", "septum", "ligament", "tarsus", "tendinous ring",
    "membrane", "iliotibial tract", "linea alba", "iliopectineal arch", "tendinous arch",
    "trochlea of", "calcaneal tendon", "tendon of ", "intermediate tendon",
)


# Exact matches keep compound names (e.g. tendon sheath vs tendon) unambiguous.
# All keys are unmodified Z-Anatomy labels, including source spelling variants.
ACCESSORY_ZH = {
    "Common tendinous ring": "总腱环",
    "Inferior tarsus": "下睑板",
    "Superior tarsus": "上睑板",
    "Trochlea of superior oblique muscle": "眼上斜肌滑车",
    "Epicranial aponeurosis": "帽状腱膜",
    "Superficial layer of temporal fascia": "颞部浅层筋膜",
    "Masseteric fascia": "咬肌筋膜",
    "Intermediate tendon of digastric muscle": "二腹肌中间腱",
    "Superficial investing cervical fascia": "颈部浅层包被筋膜",
    "Posterior layer of thoracolumbar fascia": "胸腰后层筋膜",
    "Middle layer of thoracolumbar fascia": "胸腰中层筋膜",
    "Anterior layer of thoracolumbar fascia": "胸腰前层筋膜",
    "Pectoral fascia": "胸筋膜",
    "Inguinal ligament": "腹股沟韧带",
    "Linea alba": "腹白线",
    "Investing abdominal fascia": "腹部包被筋膜",
    "Piriformis fascia": "梨状肌筋膜",
    "Medial intermuscular septum of arm": "臂内侧肌间隔",
    "Lateral intermuscular septum of arm": "臂外侧肌间隔",
    "Deltoid fascia": "三角肌筋膜",
    "Brachial fascia": "臂筋膜",
    "Antebrachial fascia": "前臂筋膜",
    "Extensor retinaculum of wrist": "腕伸肌支持带",
    "Flexor retinaculum of wrist": "腕屈肌支持带",
    "Dorsal fascia of hand": "手背筋膜",
    "Superficial transverse metacarpal ligament": "掌浅横韧带",
    "Palmar aponeurosis": "掌腱膜",
    "Lateral patellar retinaculum": "髌外侧支持带",
    "Medial patellar retinaculum": "髌内侧支持带",
    "Tendon of extensor digitorum longus": "趾长伸肌腱",
    "Calcaneal tendon": "跟腱",
    "Iliotibial tract": "髂胫束",
    "Fascia lata": "阔筋膜",
    "Medial femoral intermuscular septum": "股内侧肌间隔",
    "Lateral femoral intermuscular septum": "股外侧肌间隔",
    "Popliteal fascia": "腘筋膜",
    "Crural fascia": "小腿筋膜",
    "Anterior intermuscular septum of leg": "小腿前肌间隔",
    "Posterior intermuscular septum of leg": "小腿后肌间隔",
    "Transverse intermuscular septum of leg": "小腿横肌间隔",
    "Superior extensor retinaculum of ankle": "踝伸肌上支持带",
    "Inferior extensor retinaculum of ankle": "踝伸肌下支持带",
    "Superior fibular retinaculum": "腓骨肌上支持带",
    "Inferior fibular retinaculum": "腓骨肌下支持带",
    "Superficial transverse metatarsal ligament": "跖浅横韧带",
    "Plantar aponeurosis": "足底腱膜",
    "Flexor retinaculum of ankle": "踝屈肌支持带",
    "Iliopectineal arch": "髂耻弓",
    "Clavipectoral fascia": "锁胸筋膜",
    "Iliopsoas fascia": "髂腰肌筋膜",
    "Transversalis fascia": "腹横筋膜",
    "Diaphragmatic fascia": "膈筋膜",
    "Tendinous arch of levator ani": "肛提肌腱弓",
    "Subtendinous bursa of trapezius muscle": "斜方肌腱下滑囊",
    "Subcutaneous acromial bursa": "肩峰皮下滑囊",
    "Subacromial bursa": "肩峰下滑囊",
    "Subdeltoid bursa": "三角肌下滑囊",
    "Coracobrachial bursa": "喙肱肌滑囊",
    "Subtendinous bursa of infraspinatus muscle": "冈下肌腱下滑囊",
    "Subtendinous bursa of teres major muscle": "大圆肌腱下滑囊",
    "Subtendinous bursa of triceps brachii muscle": "肱三头肌腱下滑囊",
    "Bicipitoradial bursa": "肱二头肌桡骨滑囊",
    "Subcutaneous trochanteric bursa": "大转子皮下滑囊",
    "Trochanteric bursa of gluteus medius muscle": "臀中肌大转子滑囊",
    "Trochanteric bursa of gluteus maximus muscle": "臀大肌大转子滑囊",
    "Trochanteric bursa of gluteus minimus muscle": "臀小肌大转子滑囊",
    "Bursa of piriformis muscle": "梨状肌滑囊",
    "Sciatic bursa of obturator internus": "闭孔内肌坐骨滑囊",
    "Subtendinous bursa of obturator internus": "闭孔内肌腱下滑囊",
    "Sciatic bursa of gluteus maximus muscle": "臀大肌坐骨滑囊",
    "Intermuscular gluteal bursae": "臀肌间滑囊",
    "(Iliopectineal bursa)": "髂耻滑囊",
    "Subtendinous bursa of iliacus muscle": "髂肌腱下滑囊",
    "Superior bursa of biceps femoris muscle": "股二头肌上滑囊",
    "Subtendinous prepatellar bursa": "髌前腱下滑囊",
    "Subcutaneous prepatellar bursa": "髌前皮下滑囊",
    "Deep infrapatellar bursa": "髌下深滑囊",
    "Subfacial prepatellar bursa": "髌前筋膜下滑囊",
    "Subcutaneous infrapatellar bursa": "髌下皮下滑囊",
    "Suprapatellar bursa": "髌上滑囊",
    "Subcutaneous bursa of tuberosity of tibia": "胫骨粗隆皮下滑囊",
    "Inferior subtendinous bursa of biceps femoris muscle": "股二头肌下部腱下滑囊",
    "Subtendinous bursa of sartorius muscle": "缝匠肌腱下滑囊",
    "Anserine bursa": "鹅足滑囊",
    "Medial subtendinous bursa of gastrocnemius muscle": "腓肠肌内侧头腱下滑囊",
    "Lateral subtendinous bursa of gastrocnemius muscle": "腓肠肌外侧头腱下滑囊",
    "Semimembranosus bursa": "半膜肌滑囊",
    "Subcutaneous bursa of lateral malleolus": "外踝皮下滑囊",
    "Subcutaneous bursa of medial malleolus": "内踝皮下滑囊",
    "Subtendinous bursa of tibialis anterior": "胫骨前肌腱下滑囊",
    "Subcutaneous calcaneal bursa": "跟骨皮下滑囊",
    "Subtendinous calcaneal bursa": "跟腱下滑囊",
    "Common flexor tendon sheath": "屈肌总腱鞘",
    "Synovial sheaths of digits of hand": "手指滑膜腱鞘",
    "Cruciform part of fibrous sheath of digit of hand": "手指十字部纤维腱鞘",
    "Tendon sheath - abd. pollicis longus - ext. pollicis brevis": "拇长展肌与拇短伸肌腱鞘",
    "Tendon sheath of extensors carpi radialis": "桡侧腕伸肌腱鞘",
    "Tendon sheath of extensor digitorum and extensor indicis": "指伸肌与示指伸肌腱鞘",
    "Tendon sheath of tibialis anterior": "胫骨前肌腱鞘",
    "Tendon sheath of extensor digitorum longus": "趾长伸肌腱鞘",
    "Tendon sheath of flexor digitorum longus": "趾长屈肌腱鞘",
    "Tendon sheath of tibialis posterior muscle": "胫骨后肌腱鞘",
    "Tendon sheath of flexor hallucis longus": "踇长屈肌腱鞘",
    "Common tendon sheath of fibularis muscles": "腓骨肌总腱鞘",
    "Plantar tendon sheath of fibularis longus muscle": "腓骨长肌足底腱鞘",
}


# Exact source labels supplement the legacy short-name dictionary. Keep each
# subdivision and the hand/foot distinction independent of mesh segment proxies.
MUSCLE_ZH = {
    "Frontalis muscle": "额肌",
    "Occipitalis muscle": "枕肌",
    "Levator nasolabialis": "提上唇鼻翼肌",
    "Bucinator": "颊肌",
    "Inferior head of lateral pterygoid muscle": "翼外肌（下头）",
    "Superior head of lateral pterygoid muscle": "翼外肌（上头）",
    "Palatopharyngeus muscle": "腭咽肌",
    "Oblique part of cricothyroid muscle": "环甲肌（斜部）",
    "Straight part of cricothyroid muscle": "环甲肌（直部）",
    "External part of thyro-arytenoid muscle": "甲杓肌（外侧部）",
    "Ary-epiglottic part of oblique arytenoid muscle": "杓斜肌（杓会厌部）",
    "Thyro-epiglottic part of thyro-arytenoid muscle": "甲杓肌（甲状会厌部）",
    "Transverse arytenoid muscle": "杓横肌",
    "Lateral crico-arytenoid muscle": "环杓侧肌",
    "Posterior crico-arytenoid muscle": "环杓后肌",
    "Scalenus medius muscle": "中斜角肌",
    "Scalenus posterior muscle": "后斜角肌",
    "Scalenus anterior muscle": "前斜角肌",
    "Rectus anterior capitis muscle": "头前直肌",
    "Rectus lateralis capitis muscle": "头外侧直肌",
    "Obliquus inferior capitis muscle": "头下斜肌",
    "Obliquus superior capitis muscle": "头上斜肌",
    "Rectus posterior major capitis muscle": "头后大直肌",
    "Rectus posterior minor capitis muscle": "头后小直肌",
    "Iliocostalis colli muscle": "颈髂肋肌",
    "Longissimus colli muscle": "颈最长肌",
    "Spinalis colli muscle": "颈棘肌",
    "Splenius colli muscle": "颈夹肌",
    "Multifidus colli muscle": "多裂肌（颈部）",
    "Multifidus thoracis muscle": "多裂肌（胸部）",
    "Multifidus lumborum muscle": "多裂肌（腰部）",
    "Semispinalis colli muscle": "颈半棘肌",
    "Interspinales colli muscles": "棘间肌（颈部）",
    "Interspinales thoracis muscles": "棘间肌（胸部）",
    "Interspinales lumborum muscles": "棘间肌（腰部）",
    "Descending part of trapezius muscle": "斜方肌（降部）",
    "Ascending part of trapezius muscle": "斜方肌（升部）",
    "Transverse part of trapezius muscle": "斜方肌（横部）",
    "Dorsal parts of lateral intertransversarii lumborum muscles": "腰横突间外侧肌（背侧部）",
    "Ventral parts of lateral intertransversarii lumborum muscles": "腰横突间外侧肌（腹侧部）",
    "Clavicular head of pectoralis major muscle": "胸大肌（锁骨部）",
    "Sternocostal head of pectoralis major muscle": "胸大肌（胸肋部）",
    "(Abdominal part of pectoralis major muscle)": "胸大肌（腹部）",
    "Levatores longi costarum": "肋长提肌",
    "Levatores breves costarum": "肋短提肌",
    "External abdominal oblique muscle": "腹外斜肌",
    "Internal abdominal oblique muscle": "腹内斜肌",
    "Pubo-analis muscle": "耻骨肛门肌",
    "Acromial part of deltoid muscle": "三角肌（肩峰部）",
    "Clavicular part of deltoid muscle": "三角肌（锁骨部）",
    "Scapular spinal part of deltoid muscle": "三角肌（肩胛冈部）",
    "Superficial head of pronator teres": "旋前圆肌（浅头）",
    "Deep head of pronator teres": "旋前圆肌（深头）",
    "Humero-ulnar head of flexor digitorum superficialis": "指浅屈肌（肱尺头）",
    "Superficial head of flexor pollicis brevis": "拇短屈肌（浅头）",
    "Deep head of flexor pollicis brevis": "拇短屈肌（深头）",
    "Flexor digiti minimi of hand": "小指短屈肌",
    "Lumbrical muscles of hand": "蚓状肌（手）",
    "Dorsal interossei muscles of hand": "骨间背侧肌（手）",
    "Extensor digitorum longus": "趾长伸肌",
    "Extensor digitorum brevis": "趾短伸肌",
    "Abductor digiti minimi of foot": "小趾展肌",
    "Flexor digiti minimi of foot": "小趾短屈肌",
    "Lumbrical muscles of foot": "蚓状肌（足）",
    "Dorsal interossei muscles of foot": "骨间背侧肌（足）",
    "(Opponens digiti minimi muscle of foot)": "小趾对跖肌",
}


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

    if "pubo-analis" in low or "pyramidalis" in low:
        return "pelvis", "pelvis", "pelvis"
    if "extensor digitorum brevis" in low:
        return (f"foot_{sd}",)*3
    if "serratus posterior superior" in low:
        return "C7", "T2", "T5"
    if "pronator teres" in low or "supinator" in low:
        origin = "ulna" if "deep head" in low else "humerus"
        return f"{origin}_{sd}", f"forearm_{sd}", f"forearm_{sd}"
    if "pronator quadratus" in low:
        return f"ulna_{sd}", f"forearm_{sd}", f"forearm_{sd}"
    if "plantaris muscle" in low:
        return f"femur_{sd}", f"tibia_{sd}", f"foot_{sd}"
    if "extensor digitorum longus" in low or "fibularis brevis" in low:
        return f"tibia_{sd}", f"tibia_{sd}", f"foot_{sd}"
    # 0. 足底与足背小肌优先于手部判断（绝不能把 "of foot" / "plantar" / "hallucis" 匹配到 hand！）
    if any(k in low for k in ("of foot", "plantar", "plantae", "pedis", "hallucis", "calcane")):
        if "longus" in low or "tibialis" in low or "fibularis" in low or "peroneus" in low:
            return f"tibia_{sd}", f"tibia_{sd}", f"foot_{sd}"
        return f"foot_{sd}", f"foot_{sd}", f"foot_{sd}"

    # Soft-tissue insertions have no independent mesh joint. The mouth corner
    # follows the skull, the lower cheek the mandible and the hyoid follows C2.
    # These are kinematic proxies, not claims of direct bony attachment.
    if any(k in low for k in ("bucinator", "buccinator", "risorius")):
        return "skull", "skull", "mandible"
    if "temporal fascia" in low:
        return ("skull",) * 3
    if "intermediate tendon of digastric" in low:
        return ("C2",) * 3
    if "posterior belly of digastric" in low or "stylohyoid" in low:
        return "skull", "skull", "C2"
    if any(k in low for k in ("digastric", "mylohyoid", "geniohyoid", "genioglossus", "hyoglossus")):
        return "mandible", "mandible", "C2"
    if "superior pharyngeal constrictor" in low:
        return "mandible", "C2", "skull"
    if "middle pharyngeal constrictor" in low:
        return "skull", "C2", "C2"
    if "inferior pharyngeal constrictor" in low:
        return "C2", "C4", "C6"
    if "pharyngeus" in low:
        return "skull", "C2", "C4"
    if "cricothyroid" in low or "crico-arytenoid" in low or "cricoarytenoid" in low:
        return "C5", "C5", "C6"
    if "arytenoid" in low or "vocalis" in low:
        return ("C5",) * 3
    if "rectus posterior major capitis" in low:
        return "skull", "C1", "C2"
    if "obliquus inferior capitis" in low:
        return "C1", "C1", "C2"
    if "rectus " in low and "capitis" in low or "obliquus superior capitis" in low:
        return "skull", "skull", "C1"

    # 1. 面部表情肌与眼外肌（严格使用明确词组，绝不裸匹配 "oblique" / "rectus" 误伤腹斜肌与拇/踇收肌！）
    if any(k in low for k in (
        "frontalis", "occipitalis", "epicranial", "temporoparietalis", "auricularis",
        "orbicularis oculi", "corrugator", "procerus", "nasalis", "depressor septi",
        "levator labii", "levator nasolabialis", "levator anguli", "zygomaticus",
        "orbicularis oris",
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

    # 舌骨下肌群
    if "sternohyoid" in low or "sternothyroid" in low:
        return ("C2" if "sternohyoid" in low else "C5"), "T1", "sternum"
    if "thyrohyoid" in low:
        return "C2", "C4", "C5"
    if "omohyoid" in low:
        return "C2", f"clavicle_{sd}", f"scapula_{sd}"

    # 4. 颈部与胸锁乳突肌、斜角肌、颈长肌、头夹肌
    if "sternocleidomastoid" in low:
        return "skull", "C4", f"clavicle_{sd}"
    if "scalene" in low or "scalenus" in low:
        return "C4", "C6", "T1"
    if "longus colli" in low:
        return "C2", "C5", "T2"
    if "longus capitis" in low:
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
            return "T10", "T6", f"scapula_{sd}"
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
        return f"humerus_{sd}", "T8", "L5"
    if "deltoid" in low:
        return (f"clavicle_{sd}" if "clavicular" in low else f"scapula_{sd}"), f"scapula_{sd}", f"humerus_{sd}"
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
    2. 明确的命名规则锁定解剖方向。仅未知肌的目录项使用空间护栏。
    """
    s, m, e = fix_muscle_attachments(name_en, side, seg_s, seg_m, seg_e)
    low = name_en.lower()
    ps = [float(v) for v in p_start]
    pe = [float(v) for v in p_end]
    pmid = [(ps[i] + pe[i]) * 0.5 for i in range(3)]

    # Do not let a nearest-centre search swap the two jaws, or attach
    # orbital structures to the mandible in the taller profile rig.
    if ("skull" in (s, e) or "mandible" in (s, e) or
            any(k in low for k in ("hyoid", "digastric", "capitis", "arytenoid",
                                   "pharyngeal", "cricothyroid", "sternothyroid"))):
        if classify_anatomy_layer(name_en) != "fascia" or any(k in low for k in
                ("tarsus", "tendinous ring", "trochlea", "digastric", "temporal fascia",
                 "epicranial", "masseteric fascia")):
            return s, m, e
    if side in ("left", "right"):
        fem, tib, foot = (k+"_"+side for k in ("femur","tibia","foot"))
        if "fibularis brevis" in low or "extensor digitorum longus" in low:
            return tib,tib,foot
        if classify_anatomy_layer(name_en) != "fascia":
            if "ulnar head" in low and "carpi" in low:
                return "forearm_"+side,"forearm_"+side,"hand_"+side
            if "serratus anterior" in low:
                return "T8", "T5", "scapula_"+side
            if any(x in low for x in (
                    "trapezius", "pectoralis", "latissimus", "rhomboid", "deltoid", "spinatus",
                    "teres major", "teres minor", "subscapularis", "brachii", "brachialis",
                    "brachioradialis", "anconeus", "pronator", "supinator", "serratus posterior",
                    "sartorius", "femoris", "semitendinosus", "semimembranosus", "gracilis",
                    "gluteus", "piriformis", "obturator", "gemellus", "pubo-analis", "pyramidalis",
                    "plantaris", "extensor digitorum brevis", "gastrocnemius", "vastus", "soleus",
                    "adductor magnus", "adductor longus", "adductor brevis", "tensor fasciae latae")):
                return s,m,e
        if ("forearm_"+side == s and e=="hand_"+side and ps[1]>1.11
                and not any(k in low for k in ACCESSORY_KEYWORDS)):
            return "humerus_"+side,"forearm_"+side,"hand_"+side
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

    # 未识别的目录锚点才允许退回空间近邻。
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


def prepare_catalog(catalog, neutral):
    """Normalize once in memory for both builds. Preserve mesh IDs and source files."""
    for bone in catalog["bones"].values():
        raw=bone["raw_name"]
        if raw == "Hyoid bone":
            bone["segment"] = "C2"
        elif raw.startswith("Major alar cartilage"):
            bone["segment"] = "skull"
        if raw.startswith(("Vertebra ","Intervertebral disc ")):
            level=raw.split()[-1].split("-")[0]
            if level in neutral:
                bone["segment"]=level
    muscles = list(catalog["muscles"].values())
    for side in ("left","right"):
        heads = [m for m in muscles if m["side"]==side and
                 any(m["name_en"].lower().startswith(k+" part of trapezius")
                     for k in ("ascending","descending"))]
        if len(heads)==2:
            # The exported superior patch has the inferior label and vice versa.
            upper,lower=sorted(heads,key=lambda m:-max(m["anchors_male"][k][1] for k in ("start","end")))
            if upper["name_en"].lower().startswith("ascending"):
                for k in ("name_en","name_zh","group_key"):
                    upper[k],lower[k]=lower[k],upper[k]
    for m in muscles:
        layer = classify_anatomy_layer(m["name_en"])
        m["layer"] = layer
        prefix = {"left": "左侧", "right": "右侧", "mid": ""}[m["side"]]
        if layer == "fascia":
            m["name_zh"] = prefix + ACCESSORY_ZH[m["name_en"]]
        elif m["name_en"] in MUSCLE_ZH:
            m["name_zh"] = prefix + MUSCLE_ZH[m["name_en"]]
        a=m["anchors_male"]
        s,mid,e=sanitize_muscle_segments(m["name_en"],m["side"],m["seg_start"],
            m["seg_mid"],m["seg_end"],a["start"],a["end"],neutral)
        if not all(x in neutral for x in (s,mid,e)):
            raise ValueError((m["name_en"],s,mid,e))
        m.update(seg_start=s,seg_mid=mid,seg_end=e)
        # Reverse the geometric anchors, never the named attachments.
        name=m["name_en"].lower()
        if s==e:
            continue
        start,end=a["start"],a["end"]
        def dist(x,y):
            return _seg_dist_to_pt(x,s,neutral)+_seg_dist_to_pt(y,e,neutral)
        reverse=dist(end,start)+.01 < dist(start,end)
        if "trapezius" in name or "pectoralis major" in name:
            reverse=abs(start[0])>abs(end[0])
        if "latissimus dorsi" in name or s=="pelvis" and e.startswith("tibia_"):
            reverse=start[1]<end[1]
        if e.startswith("humerus_") and s.startswith("scapula_"):
            reverse=abs(start[0])>abs(end[0])
        # The native anchors are mesh extrema. Resolve the ends from the
        # paired anatomy in GLB space, independent of the profile height.
        if "lateral pterygoid" in name:
            reverse = abs(start[0]) > abs(end[0])  # lateral end at the condyle
        elif any(x in name for x in ("anterior belly of digastric", "geniohyoid",
                                      "mylohyoid", "genioglossus", "hyoglossus", "risorius")):
            reverse = start[2] < end[2]  # anterior end at chin or mouth
        elif "depressor anguli" in name:
            reverse = start[1] > end[1]
        elif "depressor labii" in name:
            reverse = start[2] > end[2]
        elif "superior pharyngeal" in name:
            reverse = abs(start[0]) < abs(end[0])
        elif any(x in name for x in ("masseter", "temporalis", "medial pterygoid",
                     "mentalis", "bucinator", "buccinator", "platysma", "stylohyoid",
                     "posterior belly of digastric", "pharynge", "arytenoid", "cricothyroid",
                     "capitis", "sternohyoid", "omohyoid", "thyrohyoid", "sternothyroid")):
            reverse = start[1] < end[1]
        if reverse:
            for k in ("anchors_male","anchors_female"):
                a=m[k]
                a["start"],a["end"]=a["end"],a["start"]
    # Fail both exports on a partial catalogue or ambiguous display names.
    n_accessories = sum(m["layer"] == "fascia" for m in muscles)
    if (len(muscles) - n_accessories, n_accessories) != (462, 207):
        raise ValueError("Expected 462 muscles and 207 accessory structures")
    seen = {}
    for mid, m in catalog["muscles"].items():
        zh = m["name_zh"]
        if not re.fullmatch(r"[\u4e00-\u9fff]+(?:（[\u4e00-\u9fff]+）)?", zh):
            raise ValueError(f"Invalid Chinese label for {mid}: {zh}")
        if zh in seen:
            raise ValueError(f"Duplicate label {zh}: {seen[zh]} and {mid}")
        seen[zh] = mid
    return catalog
