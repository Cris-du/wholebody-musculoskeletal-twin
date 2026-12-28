"""Resolve the two viewer resource URLs to local-only data when available."""
from pathlib import Path


def resolve_local_data_request(static_path: str, dist_dir: Path) -> str:
    """Use normalized static paths; do not expose a local directory."""
    requested = Path(static_path)
    for name in ("twin_data.json", "exercises_data.json"):
        if requested == dist_dir / "data" / name:
            local_file = dist_dir.parent / "local_data" / name
            if local_file.is_file():
                return str(local_file)
    return static_path
