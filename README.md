# 全身肌肉骨骼数字孪生工作站 (Whole-Body Musculoskeletal Digital Twin)

> 一款基于 **Z-Anatomy (BodyParts3D)** + **Three.js** + **Python / OpenSim 生态** + **Windows 原生独立桌面客户端 (`pywebview`)** 的开源全身 3D 肌肉骨骼可视化与体态/拉伸分析工具。  
> 支持 **♂ 男性 / ♀ 女性双套 100% 全量骨骼肌模型（669 块独立肌肉 + 317 块真实骨骼与软骨 + 立体人脸与体表皮肤）**，并采用 **Model-as-Code（代码化人体模型）** 架构，可直接配合 AI Agent（Antigravity / Codex / Claude Code 等）通过 JSON 参数化调节全身力线与拉伸动作。

![男性全身 100% 解剖数字孪生演示](docs/preview_male.png)

![女性全身 100% 解剖数字孪生演示](docs/preview_female.png)

![高精度亚洲 3D 人脸与脸歪对称评估特写](docs/preview_face.png)

---

## 核心特性

1. **100% 全身骨骼肌与骨骼真实解剖复刻（男 / 女双模型一键切换）**
   - 直接提取并规范化自国际解剖学标准（TA2）开源数据库 **Z-Anatomy / BodyParts3D**：
     - **669 块独立 3D 骨骼肌网格**：覆盖面部全部表情肌、咬肌/颞肌/翼内外肌、颈部舌骨上下肌/斜角肌/枕下肌、背部逐节多裂肌/回旋肌/竖脊肌、胸腹核心与盆底肌、上肢前臂与手指内在肌、下肢与足底全部内在肌；
     - **317 块独立 3D 骨骼与椎间盘/软骨**：含逐节颈胸腰椎（C1–C7 / T1–T12 / L1–L5）、24 根肋骨、上下牙列与手足小骨；
     - **真实半透明体表与精细人脸外皮**：可直观观察**下颌偏斜、大小脸/咬肌轮廓、高低眉与口角倾角**等颅颌面不对称特征。
   - **♂ 男性 / ♀ 女性双套模型**：女性模型经由解剖学性别二态性连续 3D 空间形变生成（宽骨盆与大耻骨角、更大生理 Q 角、窄肩收腰、胸廓收窄、自然加深腰前凸与柔和下颌轮廓），骨骼、肌肉、皮肤三层同步形变无穿模，并分别执行独立力学长度计算。

2. **直观“红缩 / 蓝拉”热力图 + 重力代偿紧张度分析**
   - **结构长度模式（ΔL%）**：对比标准理想中立态，**红色**代表相对缩短（通常偏紧，优先放松/拉伸），**蓝色**代表被拉长（偏弱或代偿牵张，切忌盲目猛拉），**灰/自然肌色**代表接近中立。
   - **重力代偿紧张度模式**：帮助识别临床康复中常见的 **“拉长且紧张（Locked Long）”** 代偿加班肌群。
   - **3D 跟随旋转 `L / R` 解剖方位标**：严格遵循医学影像左右约定（正面看时画面右侧为身体左侧 `L`，画面左侧为身体右侧 `R`），旋转至任意角度均清晰标注身体左右与前后方向。

3. **专业解剖软件级交互与“透视看脊柱”模式**
   - **一键 `🦴 透视看脊柱`**：自动隐藏皮肤、将肌肉虚化为半透明红蓝虚影、开启青色脊柱中轴线并聚焦脊柱背侧视角，边看脊柱骨头弯曲边看外层肌群张力。
   - **双透明度滑块**：独立调节「人脸与皮肤透明度」与「肌肉整体透明度（0%–100%）」。
   - **全量检索与手动逐块剥皮**：支持中/英文关键词瞬间检索全部 669 块肌肉；点选任意外层大肌可一键「隐藏此肌肉」逐层剥皮或「孤立只看此肌」。
   - **底部姿态与拉伸对比滑块**：内置多套拉伸/矫正示例姿态，拖动 `0% ↔ 100%` 平滑观察目标短缩红肌在拉伸过程中如何逐步变白变蓝。

4. **AI Agent 友好的 Model-as-Code 架构**
   - 全身从足底足弓、双膝、骨盆、逐节腰胸颈椎到颅骨与下颌的所有参数全部集中于单一 JSON 档案（`02_profiles/my_body.json`，配严格 JSON Schema 校验），详见 [`AGENT_GUIDE.md`](AGENT_GUIDE.md)。
   - 支持本地独立桌面客户端（`pywebview` 原生 Windows 窗口，无需浏览器与外部常驻服务）与右上角 **「🔄 刷新模型」** 一键热重载。

---

## 目录结构

```text
wholebody-musculoskeletal-twin/
├── README.md                              # 项目中文说明
├── AGENT_GUIDE.md                         # 给 AI Agent（Antigravity/Codex 等）的标准调参手册
├── LICENSE                                # 双许可声明（代码 MIT / 衍生 3D 解剖资产 CC BY-SA 4.0）
├── requirements.txt                       # Python 依赖清单
├── 01_raw_imaging/                        # 本地私有医学影像目录（已在 .gitignore 中排除，绝不上传）
│   └── SimTK_下载清单.md                   # 可选进阶：OpenSim 4.5 SimTK 原生动力学模型指引
├── 02_profiles/                           # 体态与拉伸参数档案
│   ├── body_profile.schema.json           # JSON 参数范围校验 Schema
│   ├── my_body.example.json               # 公开演示体态档案（请复制为 my_body.json 使用）
│   └── poses/                             # 预设拉伸/矫正动作增量 JSON 库
├── 03_engine/                             # Python 计算引擎、Blender 导出与桌面端
│   ├── build_twin.py                      # 全身 669 块肌肉男女双模型生物力学求解器
│   ├── desktop_app.py                     # Windows 原生独立桌面客户端入口（pywebview）
│   ├── serve_viewer.py                    # 轻量无缓存本地 HTTP 服务（备选浏览器模式）
│   ├── export_zanatomy_dual.py            # 从 Z-Anatomy Startup.blend 导出男女全量 GLB 的无头 Blender 脚本
│   ├── anatomy_zh_dict.py                 # TA2 国际解剖学 669 肌中英词典与深浅层分类器
│   └── app_icon_body.ico                  # 清爽极简人体应用图标
├── 04_viewer/                             # Three.js + Vite 前端可视化工作站
│   ├── index.html
│   ├── package.json
│   ├── src/                               # 前端源码
│   └── public/                            # 内置开箱即用男女 6 个 GLB 与公开示例数据
└── _runtime/assets/z_anatomy/
    └── zanatomy_catalog.json              # 669 肌肉 + 317 骨骼规范化解剖索引目录
```

---

## 快速开始

### 环境要求
- Python 3.10+（推荐 3.11）
- Node.js 18+（用于构建 `04_viewer` 前端）
- Windows 10/11（独立桌面窗口模式内置调用系统自带的 Edge WebView2，无需额外安装浏览器插件）

### 1. 安装依赖与构建前端
```bash
# 1) 克隆仓库
git clone https://github.com/Cris-du/wholebody-musculoskeletal-twin.git
cd wholebody-musculoskeletal-twin

# 2) 安装 Python 依赖
pip install -r requirements.txt

# 3) 构建前端静态资源（含 Three.js 离线打包）
cd 04_viewer
npm install
npm run build
cd ..
```

### 2. 创建你自己的体态参数并运行计算引擎
```bash
# 复制示例配置为你私有的 my_body.json（已被 .gitignore 忽略，纯本地保存）
cp 02_profiles/my_body.example.json 02_profiles/my_body.json

# 运行全量 669 块肌肉男女双模型求解（自动同步写入前端目录）
python 03_engine/build_twin.py
```

### 3. 启动本地独立桌面软件（推荐，无需浏览器）
```bash
python 03_engine/desktop_app.py
```
如需打包为双击即开的独立 Windows `.exe` 桌面程序（无黑框）：
```powershell
pip install pyinstaller
pyinstaller --noconfirm --clean --onedir --windowed `
  --name "全身肌肉骨骼数字孪生" `
  --icon "03_engine/app_icon_body.ico" `
  --collect-all webview --collect-all pythonnet --collect-all clr_loader `
  "03_engine/desktop_app.py"
```

---

## 隐私与医学安全声明

- **个人隐私保护**：本开源仓库**不包含任何真实个人医学影像、X 光片或真实个人体态档案**；所有示例数据均为虚构通用参数。用户在本地使用时，请将个人影像放于 `01_raw_imaging/`、个人档案存为 `02_profiles/my_body.json`，`.gitignore` 已默认屏蔽这些路径防止误提交。
- **医学免责声明**：本工具仅用于人体解剖可视化、体态力线理解与生物力学拉伸趋势演示，**不构成任何医疗诊断或临床治疗建议**。如存在疼痛、神经压迫症状或中重度脊柱侧弯，请务必前往正规医院骨科、康复医学科或口腔科面诊。

---

## 开源协议与致谢 (Credits & License)

- **原创代码**：采用 [MIT License](LICENSE) 开源。
- **3D 解剖与人脸网格资产**：
  - 骨骼与全部 669 块骨骼肌（`*_bones.glb`、`*_muscles.glb`、`zanatomy_catalog.json`）衍生自开源项目 **[Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy)** 及日本生命科学数据库 **[BodyParts3D (DBCLS)](https://lifesciencedb.jp/bp3d/)**，遵循 **[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)** 协议共享。
  - 高精度一体化男女皮肤与亚洲五官人脸网格（`male_skin.glb`、`female_skin.glb`）衍生自 **[MakeHuman](https://github.com/makehumancommunity/makehuman)**（**CC0 1.0 公共领域**）。
  - 衷心感谢 Z-Anatomy、BodyParts3D 与 MakeHuman 社区的开源贡献！
- 可选生物力学进阶引擎兼容 **[OpenSim](https://opensim.stanford.edu/)** 与 **[SimTK](https://simtk.org/)** 开源社区模型体系。

