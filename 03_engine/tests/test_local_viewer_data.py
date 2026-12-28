"""Synthetic-only regression tests; no real profile, motion assets or GUI."""
import json
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest import mock
from urllib.request import urlopen

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
sys.modules.setdefault("webview", types.ModuleType("webview"))

import build_twin
import opensim_exercise_solver as solver
import desktop_app
import serve_viewer


class LocalDataTests(unittest.TestCase):
    names = ("twin_data.json", "exercises_data.json")
    marker = "SYNTHETIC_LOCAL_MARKER"

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.viewer = self.root / "04_viewer"
        self.public = self.viewer / "public" / "data"
        self.dist = self.viewer / "dist"
        self.local = self.viewer / "local_data"
        for d in (self.public, self.dist / "data"):
            d.mkdir(parents=True)
            for name in self.names:
                (d / name).write_text('{"demo":true}', encoding="utf-8")
        p = {
            "meta": {"profile_id": self.marker},
            "anthropometry": {"height_cm": 100},
            "face_and_jaw": {},
            "pelvis": {k: 0 for k in ("anterior_tilt_deg", "lateral_tilt_deg", "axial_rot_deg")},
            "lumbar": {}, "thoracic": {},
            "lower_limbs": {side: {k: 0 for k in ("hip_flex_deg", "hip_add_deg", "hip_rot_deg", "knee_flex_deg", "ankle_eversion_deg")} for side in ("left", "right")},
            "shoulders": {side: {"internal_rot_deg": 0, "protraction_mm": 0} for side in ("left", "right")},
        }
        self.profile = self.root / "synthetic_profile.json"
        self.profile.write_text(json.dumps(p), encoding="utf-8")
        self.catalog = self.root / "catalog.json"
        self.catalog.write_text('{"bones":{},"muscles":{}}', encoding="utf-8")

    def assert_public_unchanged(self):
        for d in (self.public, self.dist / "data"):
            for name in self.names:
                self.assertEqual((d / name).read_bytes(), b'{"demo":true}')

    def test_static_engine_main_only_writes_local(self):
        fake_engine = mock.Mock()
        fake_engine.eval_frame_opensim.return_value = {}
        with mock.patch.multiple(build_twin, PROFILE_PATH=self.profile, CATALOG_PATH=self.catalog,
                POSES_DIR=self.root / "nonexistent", VIEWER_DATA_DIR=self.local), \
             mock.patch.object(solver, "OpenSimBiomechEngine", return_value=fake_engine), \
             mock.patch.object(build_twin, "build_neutral_profile", side_effect=lambda p:p), \
             mock.patch.object(build_twin, "detect_opensim_status", return_value={}), \
             mock.patch.object(build_twin, "solve_skeleton", return_value={}), \
             mock.patch.object(build_twin, "compute_bone_deltas", return_value={}), \
             mock.patch.object(build_twin, "eval_all_zanatomy_muscles", return_value={}), \
             mock.patch.object(build_twin, "generate_markdown_report", return_value=""):
            build_twin.main()
        self.assertIn(self.marker, (self.local / self.names[0]).read_text(encoding="utf-8"))
        self.assert_public_unchanged()

    def test_motion_engine_only_writes_local(self):
        (self.root / "synthetic.mot").write_text("fixture", encoding="utf-8")
        spec = {"file": "synthetic.mot", "kind": "test", "id": "fixture", "name": "fixture",
                "category": "fixture", "source_note": "", "biomech_desc": "", "airborne": False,
                "focus_muscles": []}
        fake_engine = mock.Mock()
        fake_engine.eval_frame_opensim.return_value = {}
        rows = [{"pelvis_ty": 1.0}, {"pelvis_ty": 1.0}]
        with mock.patch.multiple(solver, PROFILE_PATH=self.profile, CATALOG_PATH=self.catalog,
                OPENCAP_DIR=self.root, OPENCAP_TRIALS=[spec], VIEWER_DATA_DIR=self.local), \
             mock.patch.object(solver, "OpenSimBiomechEngine", return_value=fake_engine), \
             mock.patch.object(solver, "build_neutral_profile", side_effect=lambda p:p), \
             mock.patch.object(solver, "solve_skeleton", return_value={}), \
             mock.patch.object(solver, "load_mot_file", return_value=([],rows)), \
             mock.patch.object(solver, "extract_clean_cycle", return_value=rows), \
             mock.patch.object(solver, "canonical_row", side_effect=lambda p:p), \
             mock.patch.object(solver, "solve_skeleton_from_opencap_row", return_value=({}, {"fixture":self.marker})), \
             mock.patch.object(solver, "mesh_deltas", return_value={}), \
             mock.patch.object(solver, "eval_exercise_frame_muscles", return_value={}):
            solver.build_all_opencap_motions()
        self.assertIn(self.marker, (self.local / self.names[1]).read_text(encoding="utf-8"))
        self.assert_public_unchanged()

    def test_actual_local_servers_prefer_local_and_fall_back(self):
        for mod, cls, server in (
            (desktop_app, desktop_app.QuietNoCacheHandler, desktop_app.ThreadedLocalServer),
            (serve_viewer, serve_viewer.NoCacheHandler, serve_viewer.ReusableTCPServer),
        ):
            with self.subTest(handler=cls.__name__), mock.patch.object(mod, "DIST_DIR", self.dist):
                self.local.mkdir(exist_ok=True)
                with server(("127.0.0.1", 0), cls) as httpd:
                    worker = threading.Thread(target=httpd.serve_forever, daemon=True)
                    worker.start()
                    try:
                        base = f"http://127.0.0.1:{httpd.server_address[1]}"
                        for name in self.names:
                            url = base + "/data/" + name + "?t=1"
                            with urlopen(url, timeout=3) as response:
                                self.assertEqual(response.read(), b'{"demo":true}')
                            f = self.local / name
                            f.write_text(self.marker, encoding="utf-8")
                            with urlopen(url, timeout=3) as response:
                                self.assertEqual(response.read().decode(), self.marker)
                                self.assertIn("no-store", response.headers["Cache-Control"])
                            f.unlink()
                    finally:
                        httpd.shutdown()
                        worker.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
