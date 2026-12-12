"""自動更新の入口（launchd から毎晩）。install.sh が内蔵ディスクへ写して使う
（外付けの 4TB が外れていても、そのことを知らせられるように）。

★launchd には bash ではなく Python（uv）を直接起動させる。bash を入口にすると、macOS が外付けディスクへの
  書き込みを許さなかった（2026-12-13 に確認。uv・python は許可済み）。
"""

import glob
import os
import subprocess
import sys

ROOT = "/Volumes/4TB/KansuiAuto"
home = os.path.expanduser("~")
node = sorted(glob.glob(f"{home}/.nvm/versions/node/v22.*/bin"),
              key=lambda p: [int(x) for x in p.split("/v")[-1].split("/")[0].split(".")])[-1:]
# ★/usr/bin を /usr/local/bin より前に置く（/usr/local/bin/python3 は壊れている。2026-12-10）
env = {k: v for k, v in os.environ.items() if k in ("HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK")}
env.update(LANG="ja_JP.UTF-8", PYTHONUNBUFFERED="1", PATH=":".join(
    [*node, f"{home}/.local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]))
try:
    open(f"{ROOT}/state.json").close()
except OSError as e:
    print(e, flush=True)
    subprocess.run(["/usr/bin/osascript", "-e", 'display notification "外付けの 4TB を読めないため、今夜は何もしません" '
                    'with title "冠水ナビのデータ更新"'], check=False)
    sys.exit(1)
sys.exit(subprocess.run(
    ["/usr/bin/caffeinate", "-i", "uv", "run", "--locked", "python", "tools/auto_update/run.py", *(sys.argv[1:] or ["nightly"])],
    cwd=f"{ROOT}/repo/preprocess", env=env).returncode)
