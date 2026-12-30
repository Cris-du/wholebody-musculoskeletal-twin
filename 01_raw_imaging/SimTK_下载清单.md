# 可选重算资源

浏览示例无需下载任何额外文件。外部输入仅供本地重算，请按各提供方的条款取得和使用。仓库包含求解结果与图谱目录，未附模型原件和运动轨迹原件。

## 只重算几何

在仓库根目录运行 `python 03_engine/build_twin.py --data-only --output-dir scratch/static`。未安装 OpenSim 4.5.2 或缺少模型时，静态姿态仍可按几何锚点计算。结果写入指定目录，不覆盖预构建示例。

## 重算标准力学结果

使用独立的 Python 环境，安装 NumPy、SciPy 和 [OpenSim](https://opensim.stanford.edu/) 4.5.2。示例计算使用 Python 3.11。通过 [SimTK](https://simtk.org/) 等相应项目的发布渠道获取相匹配的模型。将环境变量 `TWIN_ASSETS` 指向本地的独立资源目录。默认目录为仓库下的 `_runtime/assets`。

```text
simtk/
    RajagopalLaiUhlrich2023.osim
    MoBL_ARMS_millard.osim
fitness_mot/
    fitness_squat.mot
    fitness_deadlift.mot
    fitness_bench.mot
    fitness_pullup.mot
    fitness_row.mot
    fitness_ohp.mot
```

前两项分别为全身与上肢模型。六个 MOT 为项目按关键帧拟合的标准周期。每份有 25 行采样、时间列和 36 个有序坐标列。具体列顺序和首尾闭合校验见 `opensim_exercise_solver.py` 的 `read_motion`。

```sh
python 03_engine/build_twin.py --data-only --output-dir scratch/static
python 03_engine/opensim_exercise_solver.py --data-only --output-dir scratch/motion
```

若需从头拟合，在单独的工作副本中准备 `opencap/opencap_4d5c3e_squat.mot` 作为深蹲节律参考，按 [OpenCap](https://www.opencap.ai/) 相应数据的使用条件取得。先确认坐标约定与脚本一致。运行 `python 03_engine/opensim_exercise_solver.py --refit --output-dir scratch/motion` 会在资源目录中写入或覆盖六个标准 MOT，再求解动作。仅指定输出目录无法保护已有 MOT，请提前保留原件。

如只需构建网页，直接使用仓库中两端的 `public` 数据。更新示例数据和手机分片的步骤见[开发指南](../AGENT_GUIDE.md)。
