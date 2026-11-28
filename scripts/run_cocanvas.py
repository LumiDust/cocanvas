"""Convenience launcher; the same options as python -m cocanvas are accepted."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cocanvas.__main__ import main

if __name__ == "__main__":
    main()
