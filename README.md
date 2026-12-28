# 全身肌肉骨骼数字孪生 · V7

在浏览器或 Windows 桌面上逐层查看男女解剖模型，对照静态体态与真实动捕，观察肌肉长度和发力估算如何随姿势变化。仓库自带 **175 cm、68 kg 的虚构示范档案**和预计算结果。只看演示时无需安装 OpenSim，也无需上传任何资料。

![示范档案的全身解剖与肌肉详情](docs/images/anatomy.jpg)

## 五分钟上手

在安装 Node.js 24 和 Git 的环境中执行以下命令。

~~~sh
git clone https://github.com/Cris-du/wholebody-musculoskeletal-twin.git
cd wholebody-musculoskeletal-twin/04_viewer
npm ci
npm run dev
~~~

打开终端显示的本地地址（默认端口 5178）。请使用支持 WebGL 2 的浏览器。

1. 在「静态体态」下对照中立态、档案体态和三套示范姿势。点选一块肌肉，查看右侧的数据来源。
2. 在「OpenCap 真实动捕」选择徒手深蹲，拖到最低点，切换「OpenSim 主动发力」。点选股外侧肌，比较不同相位的激活度、主动肌力和力矩残差。
3. 切换女性模型，依次试用「全肌肉」「剥表层」「仅深层」「纯骨骼」。也可以逐件隐藏或孤立查看，再单独打开筋膜层。

![公开深蹲动捕的主动发力估算](docs/images/squat.jpg)

## 模型与运动

- **分层解剖**　每套模型含 317 件骨骼与软骨、462 件骨骼肌（表层 140、中层 124、深层 198）以及 207 件筋膜、滑囊、腱鞘等附属结构。四级剥离参考 3Dbody 的交互方式。模型不带外皮。女性网格由基础网格按比例形变生成。
- **六项动捕**　Stanford OpenCap 公开 .mot 驱动深蹲、坐站、步行、慢跑、垂直纵跳和跳深。每项取 19 个关键帧，支持原始动作和叠加档案基线两种模式。播放时在关键帧之间插值。
- **显示与点选**　跨双关节肌肉采用起点、中间骨、终点三骨分段双四元数蒙皮（DQS）。尺骨跟随屈肘，桡骨和手掌同步旋前旋后（pro_sup）。镜像网格独立拷贝 glTF 共享索引后再翻转绕序，重算法线，配合左右对称无影灯和动态包围盒进行点选。极端姿势仍可能局部相交。

![女性模型的深层解剖](docs/images/layers.jpg)

## 如何读数

| 界面指标 | 计算方法与适用范围 |
| --- | --- |
| 结构长度 ΔL% | 100 ×（当前长度 / 中立长度 − 1）。正值表示拉长。128 个核心肌束由 OpenSim 4.5.2 沿模型路径点及包裹曲面计算肌腱肌肉单元长度。 |
| 归一化纤维长 l̃、被动力 | l̃ 为纤维长与最优纤维长之比。Hill 型模型给出沿肌腱方向的被动分力（N）。「代偿紧张度」是可视化评分，不能按牛顿解读。 |
| 主动发力 | 用模型重力、估计足底支撑、真实力臂与力长关系做有界最小二乘优化，输出激活度（0–100%）、主动肌力（N）与力矩残差（N·m）。残差越大，拟合越差。 |
| 3D 解剖几何补齐 | 其余 541 件按男女各自骨架和锚点计算几何变化，含非收缩附属结构。未估算主动发力的肌肉显示为灰色，不能解读为零激活。 |

**适用边界**　男女共用通用 OpenSim 双模型，身高体重不会自动完成个体肌力标定。各帧按准静态条件求解，缺少实测地反力，未计惯性和座椅反力。尤其在腾空、落地和坐站阶段，请结合残差解读。颜色与力值仅供教学及模型探索，不能替代肌电、测力台或临床评估。

## 本地构建与 Windows 桌面端

在 `04_viewer` 中执行 `npm run build` 生成 `dist/`。从仓库根目录运行 `python 03_engine/serve_viewer.py` 可预览构建结果（先关闭占用同一端口的开发服务）。Windows 安装 WebView2 运行时后，也可在 Python 环境中运行以下命令启动独立窗口。

~~~sh
python -m pip install pywebview
python 03_engine/desktop_app.py
~~~

## 重新计算

仅在调整参数或重新求解时需要此步骤。使用装有 OpenSim 4.5.2 Python 绑定的环境，在仓库根目录执行 `python -m pip install -r requirements.txt`。先用 `python -c "import opensim, scipy; print(opensim.__version__)"` 核对环境。

按各自授权取得下列原始资源，使用下列文件名。仓库只随附解剖目录和预计算结果，未打包 .osim 或 .mot 原件。

~~~text
_runtime/assets/
├── simtk/
│   ├── RajagopalLaiUhlrich2023.osim
│   └── MoBL_ARMS_millard.osim
└── opencap/
    ├── opencap_4d5c3e_squat.mot
    ├── opencap_4d5c3e_STS.mot
    ├── opencap_4d5c3e_walk_1_25ms.mot
    ├── opencap_4d5c3e_run_2_5ms.mot
    ├── opencap_9eea5b_jump2.mot
    └── opencap_4d5c3e_DJ.mot
~~~

模型分别提供 80 和 50 个肌肉单元，映射到查看器后有 128 个唯一实算肌束。动捕文件来自公开会话 4d5c3eb1 和 9eea5bf0（会话标识前缀），动作映射见 [求解器](03_engine/opensim_exercise_solver.py)。请先备齐文件，避免用缺项结果覆盖演示。

~~~sh
python 03_engine/build_twin.py
python 03_engine/opensim_exercise_solver.py
~~~

静态和动态结果分别写入 Git 忽略的 `04_viewer/local_data/twin_data.json` 与 `exercises_data.json`。本地开发服务、预览服务及 Windows 桌面端会优先读取对应的本地结果；未生成时使用内置公开演示。核对终端双模型加载和六项动作完成提示，刷新页面即可，无需把本地数据复制到 `public/` 或 `dist/`。

### 自定义档案与 AI 调参

两个脚本优先读取 `02_profiles/my_body.json`，缺省时读取 [示范档案](02_profiles/my_body.example.json)。在独立的本地工作副本中，用 PowerShell 创建个人档案，已有文件时跳过复制。

~~~powershell
if (!(Test-Path 02_profiles/my_body.json)) {
    Copy-Item 02_profiles/my_body.example.json 02_profiles/my_body.json
}
~~~

对照 [Schema](02_profiles/body_profile.schema.json) 和 [Model-as-Code 调参指南](AGENT_GUIDE.md)，可让 AI 只生成需要修改的 JSON 字段，核对单位和方向后在本地应用。例如将 `face_and_jaw.head_forward_shift_mm` 增加 5，再执行两条重算命令，观察颈部变化。

**隐私提醒**　个人档案和生成结果位于 Git 忽略的本地路径；`public/data/` 的两份示范文件与普通静态发布包保持不变。构建会校验公开演示目录及文件指纹，发现额外文件或改动则拒绝打包。升级旧版本前先备份本地改动并在干净副本重新构建 `dist/`，不要直接分享旧版 `dist` 或完整工作目录；提交前检查暂存区。需要更新公开演示时，请在独立干净副本仅用虚构档案生成，确认内容确实可公开后才替换两份演示并同步更新 `verify_public_data.mjs` 的指纹。该校验不追溯旧提交，也不替代发布审核。

## 许可与致谢

原创代码采用 MIT 许可。解剖网格及目录衍生自 [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy) 与 BodyParts3D / DBCLS，经过分件、减面、形变和锚点提取，按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 署名并以相同方式共享。详见 [LICENSE](LICENSE)。

感谢 [OpenSim](https://opensim.stanford.edu/)、Rajagopal、Lai、Uhlrich 和 MoBL-ARMS 模型作者，以及 [Stanford OpenCap](https://www.opencap.ai/) 提供的运动分析工具和公开示例。第三方模型与动捕数据按原作者条款使用。
