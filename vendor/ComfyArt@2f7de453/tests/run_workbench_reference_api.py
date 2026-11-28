"""Run the HTTP reference-context integration with the existing Python runtime."""
from pathlib import Path
import runpy
runpy.run_path(str(Path(__file__).with_name('test_workbench_reference_context.py')), run_name='__main__')
