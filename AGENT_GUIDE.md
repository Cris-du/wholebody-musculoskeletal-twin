# AGENT_GUIDE — 全身肌肉骨骼模型 AI 调参协议 (Model-as-Code)

本手册面向所有参与辅助调整体态参数的 AI Agent（包括 Antigravity、Codex、Claude Code 等）。

> 在离线个人副本中调参。重算后两份已跟踪的 JSON 也可能包含私人数据，禁止提交个人副本及其截图。

## 核心工作流
1. **单一真相源**：全身从脚底到人脸的所有姿态与不对称参数全部存储在 `02_profiles/my_body.json`（首次使用请先复制 `02_profiles/my_body.example.json` 为 `my_body.json`，该文件已在 `.gitignore` 中排除以保护个人隐私）。
2. **右手解剖坐标系约定（角度=deg，位移=mm）**：
   - `+X`：用户自身左侧（正面视图/标准 X 光正位片中位于画面右侧 `L` 侧）
   - `+Y`：向上（足底 → 头顶）
   - `+Z`：向前（背部 → 面部）
   - `lateral_bend_deg`：绕 Z 轴，**正值 = 向右侧屈（左高右低），负值 = 向左侧屈**
   - `flexion_deg`：绕 X 轴，**正值 = 前屈/前倾/低头，负值 = 后伸/后仰/前凸增加**
   - `axial_rot_deg`：绕 Y 轴，**正值 = 向左旋，负值 = 向右旋**
3. **调参闭环命令**：
   - 备份并修改 `02_profiles/my_body.json`（符合 `02_profiles/body_profile.schema.json`）；
   - 执行全量重算（两个生成结果仅写入 Git 忽略的 `04_viewer/local_data/`，不得复制到 `public/data/` 或 `dist/data/`）：
     ```bash
     python 03_engine/build_twin.py
     python 03_engine/opensim_exercise_solver.py
     ```
   - 若用户正在运行独立桌面客户端，直接提示用户点击右上角 **「🔄 刷新模型」** 即可原地热更新，无需重启软件。

## 常见用户体感 → JSON 参数速查
- **脸歪 / 下颌偏移** → `face_and_jaw.mandible_shift_x_mm`（负=向右偏，正=向左偏）、`mandible_roll_deg`、`mandible_yaw_deg`
- **大小脸 / 咬肌肥大不对称** → `face_and_jaw.masseter_volume_left` / `masseter_volume_right`、`cheek_asymmetry_mm`
- **高低眉 / 口角斜 / 鼻偏** → `face_and_jaw.eye_roll_deg`、`mouth_roll_deg`、`nose_deviation_deg`
- **颈椎变直 / 头前引** → `cervical.C1..C7` 与 `face_and_jaw.head_forward_shift_mm`
- **脊柱侧弯（胸弯/腰弯）** → `thoracic.T1..T12`、`lumbar.L1..L5`
- **高低肩 / 圆肩 / 翼状肩胛** → `shoulders.left/right`（`elevation_mm`、`protraction_mm`、`internal_rot_deg`、`winging_deg`）
- **骨盆前倾 / 侧倾 / 旋转** → `pelvis`（`anterior_tilt_deg`、`lateral_tilt_deg`、`axial_rot_deg`）
- **长短腿 / O型或X型腿 / 足内外翻** → `lower_limbs.left/right`
- **新增拉伸/矫正动作验证** → 在 `02_profiles/poses/` 新增 `pose_*.json` 并重新运行 `build_twin.py`
