# SimTK 免费开源 OpenSim 模型下载清单（可选进阶精度升级包）

当前 Demo 已内置全链路 3D 解剖起止点计算引擎与高精 3D 交互查看器，**无需等待即可立即使用**。
后续如需启用 OpenSim 4.5 原生 C++ 动力学求解（如精确椎间盘压缩力与 620+ 肌束静态优化），可免费注册并登录 [SimTK.org](https://simtk.org) 下载以下 3 个开源压缩包，直接解压放入项目目录下的 `_runtime/assets/simtk/` 即可被引擎自动识别：

1. **全身可动胸腰椎 + 肋骨 + 上下肢模型**
   - 项目主页：`https://simtk.org/projects/spine_ribcage`
   - 推荐下载包：`Fullbody_TLModels_v2.0_OS4x.zip`（含男女通用全身 `.osim` 与几何文件）
2. **动态颈椎 C1–C7 + 舌骨肌群模型（Mortensen / Vasavada）**
   - 项目主页：`https://simtk.org/projects/neckdynamics`
   - 推荐下载包：OpenSim 4.x 兼容颈椎模型包
3. **下颌骨与咀嚼肌（TMJ）模型**
   - 在 SimTK 搜索：`Dynamic Musculoskeletal Model of the Masticatory System`
   - 推荐下载包：Masticatory OpenSim Model 包
