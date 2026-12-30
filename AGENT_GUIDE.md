# 开发与复核指南

桌面与手机分别构建，共享同一份虚拟示例、结构标识和动作结果。[README](README.md) 介绍交互、启动与许可。这里按数据流说明如何复算、修改和验收。

## 先确定改动位置

| 要改的内容 | 从这里开始 | 需要同步的地方 |
| --- | --- | --- |
| 体态字段、单位或可调范围 | `02_profiles/body_profile.schema.json` 和示例 | 静态脚本、两端的 `pose_json_io.js` 与 `kinematics_sandbox.js` |
| 解剖目录、肌肉挂点、中文名 | `03_engine/anatomy_attachments.py`、`anatomy_zh_dict.py` 与 `build_twin.py` | 两端静态数据、网格标识和动作帧 |
| 标准动作、肌力映射 | `03_engine/opensim_exercise_solver.py` | 桌面动作库、手机六个分片与清单 |
| 桌面显示与交互 | `04_viewer/src/main.js`、`style.css` | 桌面构建目录 |
| 手机启动与交互 | `05_mobile_viewer/src/start.js`、`mobile.js`、`layout.js`、`edit.js` | 竖屏、横屏和两套主题 |
| 手机渲染、加载和缓存 | `stage.js`、`rig.js`、`model.js`、`batch.js`、`normals.js`、`asset_cache.js` | 手机构建目录与冷、热启动 |

两端的 Three.js 与 Vite 版本分别锁定。先在各自目录用 `npm ci` 安装，再用 `npm run dev` 调试。桌面用站点根路径，手机支持子路径。直接编辑 `dist` 会在下一次构建时丢失。

## 静态模型

- 示范体格为 170 cm、65 kg、肩宽 40 cm、骨盆宽 32 cm。示例有少量虚构偏移。静态状态包括 `neutral`、`example` 与三种伸展。姿势文件在 `02_profiles/poses` 中，用稳定的 `pose_id` 对应状态。
- `build_twin.py` 从 `_runtime/assets/z_anatomy/zanatomy_catalog.json` 读取解剖目录。分别计算男女骨段变换和肌肉锚点。无需重新导出网格。重做几何时才使用 Blender 中的 `export_zanatomy_dual.py`，它会替换桌面模型和目录，需另行生成对应的手机压缩模型。
- 两种模型各有 317 件骨骼相关结构和 669 件肌肉及附属结构。后者中 `layer == "fascia"` 的 207 件只随骨架移动。不能把它们当作可收缩的肌肉。
- 优先给数据脚本传入 `--output-dir`，在空目录比较结果。静态脚本省略该参数、仅传 `--data-only` 时会更新桌面 `public/data`。两个参数均省略时还可能更新已有的桌面构建目录和本地报告。
- JSON 的 `_deg`、`_mm`、`_cm`、`_kg` 后缀分别表示度、毫米、厘米和千克。页面导入时先提取 JSON，再预览字段、数值和范围。叠加使用指定的目标值，替换会用中立值补足缺项。AI 模板只生成文本，用户自行选择是否分享。

## 动作结果的读法

按[可选资源清单](01_raw_imaging/SimTK_下载清单.md)准备标准输入。动作脚本只生成 `ideal`。每项含 `solutions`、`male_frames` 和 `female_frames` 三个等长数组。按相同下标取值，25 帧覆盖一个闭合周期。

`eval_exercise_frame_muscles` 将每帧每个结构编码为短数组。前四位是相对长度变化百分比、启发式紧张度、归一化长度、是否匹配求解器。匹配后才有激活度、主动肌力、被动肌力、力矩残差及后续字段。激活度的左右差以百分点表达。不要按中文显示名连接数据，请使用结构标识和求解器中的对应关系。

## 从公开桌面数据重建手机分片

仅对已核验的公开示例执行。先更新桌面 `public/data`，再在仓库根目录使用 Python 3 运行下面的代码。它会覆盖手机 `public/data` 中的中立位、六个动作和一份清单。手机保留中立位和标准动作，清单大小按 UTF-8 字节计。

```python
import json
from pathlib import Path

src = Path("04_viewer/public/data")
out = Path("05_mobile_viewer/public/data")
twin = json.loads((src / "twin_data.json").read_text("utf-8"))
moves = json.loads((src / "exercises_data.json").read_text("utf-8"))
body = dict(height_cm=170, weight_kg=65, shoulder_width_cm=40, pelvis_width_cm=32)
assert twin["anthropometry"] == body
assert twin["profile_meta"]["profile_id"] == "demo_synthetic_v18"
neutral = twin["profile_params"]["neutral"]
assert neutral["anthropometry"] == body
assert neutral["meta"]["profile_id"] == "standard_neutral"
assert not neutral["meta"].get("source_imaging")
compact = {k: twin[k] for k in (
    "schema_version", "bones_catalog", "muscle_catalog", "rest_joints", "anthropometry"
)}
compact.update(
    profile_meta=dict(profile_id="neutral_demo", display_name="标准中立模型"),
    profile_params=dict(neutral=neutral),
    genders={g: {"states": {"neutral": twin["genders"][g]["states"]["neutral"]}}
             for g in ("male", "female")}
)

def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False,
                      separators=(",", ":")).encode("utf-8")

files = {"twin_mobile.json": encode(compact)}
manifest = []
ids = ["fitness_" + name for name in "squat deadlift bench pullup row ohp".split()]
assert moves["exercise_order"] == ids
for key in ids:
    motion = moves["exercises"][key]
    assert motion["id"] == key and set(motion["modes"]) == {"ideal"}
    mode = motion["modes"]["ideal"]
    assert len(mode["solutions"]) == 25
    for g in ("male_frames", "female_frames"):
        assert len(mode[g]) == 25
        assert all(len(frame["muscles"]) == 669 for frame in mode[g])
    item = {k: motion[k] for k in ("id", "name", "duration_s")}
    name = "ex_" + key + ".json"
    files[name] = encode(dict(item, modes={"ideal": mode}))
    manifest.append(dict(item, file=name, bytes=len(files[name])))
files["exercises_manifest.json"] = encode({"exercises": manifest})
out.mkdir(parents=True, exist_ok=True)
for name, data in files.items():
    (out / name).write_bytes(data)
```

更新数据后在两端分别运行 `npm run build`。手机的 `vite.config.js` 会重新计算四个网格和八个 JSON 的大小及 SHA-256 摘要。运行时优先从同源缓存读取，校验失败会重新加载。若只替换线上数据，旧页面可能因摘要不一致而拒绝新资源。应整体部署构建目录。

## 合并前自查

1. 从两个构建目录分别启动静态服务。检查控制台、失败请求和外域访问。切换性别，确认骨架、肌群、中文名称、图层和明暗主题。
2. 在两端导入 README 的四字段示例。核对预览、应用、撤销和导出。试调肌肉长度，检查骨骼拖拽和活动范围。
3. 遍历六项动作，检查首尾闭合、深蹲中点、切换及暂停。手机冷启动先出骨架，选择动作后才读取对应分片。再次加载时确认可复用缓存。用触控屏检查单指旋转、双指缩放平移、横竖屏和底部面板。
4. 逐项检查待提交的文件、资源元数据、锁文件、构建产物和展示图。默认忽略规则只放行公开清单。新增源文件时逐项更新清单。已追踪文件仍需人工核查，特别是默认写入的示例结果。
5. 真实数据请放在仓库和静态服务目录之外。不得将本地档案、影像、访问凭据、调试日志、依赖缓存或未脱敏的画面用于提交。保留网格来源与第三方声明。
