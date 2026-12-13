"""Export the wallpaper's assets from a locally installed Arknights PC client.

  python export/export.py --client "D:\\Games\\Arknights Game"

  --client DIR      the game folder (the one with Arknights.exe and Arknights_Data) or its Arknights_Data folder
  --out DIR         where the wallpaper reads its assets (default: wallpaper/assets of this repository)
  --jobs N          worker processes for the illustration stages (default: from the CPU and memory size)
  --only a,b        run these stages only: illust, dyn, bg, thumbs, fonts, bgm, catalog
  --gamedata DIR    the game data tables (skin_table.json, character_table.json, audio_data.json,
                    display_meta_table.json); by default they are downloaded once into the work directory
  --work DIR        metadata, caches and logs (default: export/.work)
  --redo            export everything again (also done by itself after the client updated)
  --no-vendor       do not fetch the wallpaper's script libraries (tools/get_vendor.py)

Every stage skips what an earlier run already exported, so an interrupted export continues where it stopped.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
STAGES = ('illust', 'dyn', 'bg', 'thumbs', 'fonts', 'bgm', 'catalog')
SCRIPTS = {'fonts': 'uifonts'}
GAMEDATA_URL = 'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/'
GAMEDATA_FILES = ('skin_table.json', 'character_table.json', 'audio_data.json', 'display_meta_table.json', 'data_version.txt')
GB_PER_JOB = 3          # peak memory of one illustration worker, with room to spare


def say(*a):
    print(*a, flush=True)


def total_ram_gb():
    try:
        if sys.platform == 'win32':
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong), ('ullTotalPhys', ctypes.c_ulonglong),
                            ('ullAvailPhys', ctypes.c_ulonglong), ('ullTotalPageFile', ctypes.c_ulonglong),
                            ('ullAvailPageFile', ctypes.c_ulonglong), ('ullTotalVirtual', ctypes.c_ulonglong),
                            ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]
            m = MS()
            m.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return m.ullTotalPhys / 2 ** 30
        return os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') / 2 ** 30
    except (AttributeError, ValueError, OSError):
        return None


def default_jobs():
    cpu = os.cpu_count() or 2
    ram = total_ram_gb() or 8
    return max(1, min(cpu - 1 if cpu > 2 else cpu, int(ram // GB_PER_JOB), 8))


def gamedata(args, work):
    """The directory of the game data tables: --gamedata, or a copy downloaded once into <work>/gamedata."""
    if args.gamedata:
        d = Path(args.gamedata).expanduser().resolve()
        miss = [f for f in GAMEDATA_FILES[:-1] if not (d / f).is_file()]
        if miss:
            raise SystemExit(f'--gamedata {d}: missing {", ".join(miss)}')
        return d
    d = work / 'gamedata'
    miss = [f for f in GAMEDATA_FILES if not (d / f).is_file()]
    if miss:
        d.mkdir(parents=True, exist_ok=True)
        say(f'downloading the game data tables from {args.gamedata_url} into {d}')
        for f in miss:
            url = args.gamedata_url + f
            try:
                with urllib.request.urlopen(url, timeout=120) as r:
                    data = r.read()
            except OSError as e:
                if f == 'data_version.txt':
                    say(f'  {f}: {e} (optional, skipped)')
                    continue
                raise SystemExit(f'could not download {url}: {e}\n  download the files by hand into {d}, or pass --gamedata')
            if f.endswith('.json'):
                json.loads(data)                            # a broken download is not kept
            tmp = d / f'.{f}.tmp'
            tmp.write_bytes(data)
            os.replace(tmp, d / f)
            say(f'  {f} {len(data) / 1e6:.1f} MB')
    return d


def check_client(path):
    """The Arknights_Data directory for the path given (the game folder or Arknights_Data itself), or an error."""
    p = Path(path).expanduser().resolve()
    for cand in (p, p / 'Arknights_Data'):
        if (cand / 'StreamingAssets' / 'AB' / 'Windows' / 'hot_update_list.json').is_file():
            return cand
    raise SystemExit(f'not an Arknights PC client: {p}\n'
                     f'  expected <game folder>/Arknights_Data/StreamingAssets/AB/Windows/hot_update_list.json')


def client_version(client):
    for p in (client / 'PersistentData' / 'Bundles' / 'hot_update_list.json',
              client / 'StreamingAssets' / 'AB' / 'Windows' / 'hot_update_list.json'):
        if p.is_file():
            return json.loads(p.read_text(encoding='utf-8'))['versionId']
    return None


def todo(stage, redo):
    """The items of a stage that still need exporting (None: the stage takes no item list)."""
    import common
    from common import ASSETS, meta_path

    def done(kind, key, file_of):
        p = meta_path(kind, key)
        if redo or not p.is_file():
            return False
        try:
            f = file_of(json.loads(p.read_text(encoding='utf-8')))
        except (ValueError, KeyError, TypeError):
            return False
        return bool(f) and (ASSETS / f).is_file()

    if stage == 'illust':
        from illust import skins_of
        return [s for s in skins_of(set(), all_=True) if not done('illust', s, lambda m: m['static']['img'])]
    if stage == 'dyn':
        from dyn import dyn_skins
        return [s for s in dyn_skins(set(), all_=True) if not done('dyn', s, lambda m: m['dynamic']['scene'])]
    if stage == 'bg':
        ids = [b['bgId'] for b in common.table('display_meta_table')['homeBackgroundData']['homeBgDataList']]
        return [b for b in ids if not done('bg', b, lambda m: not m.get('effectsPending') and m['forms'][0]['left'])]
    return None


def run_stage(stage, args, env, work, jobs, redo):
    items = todo(stage, redo)
    cmd = [sys.executable, '-X', 'utf8', str(HERE / f'{SCRIPTS.get(stage, stage)}.py')]
    if items is not None:
        if not items:
            say(f'== {stage}: nothing to do')
            return {'stage': stage, 'items': 0, 'errors': 0, 'skipped': 0, 'rc': 0, 'seconds': 0}
        lst = work / 'todo' / f'{stage}.txt'
        lst.parent.mkdir(parents=True, exist_ok=True)
        lst.write_text('\n'.join(items) + '\n', encoding='utf-8')
        cmd += ['--ids-file', str(lst)]
        if stage in ('illust', 'dyn'):
            cmd += ['--jobs', str(jobs)]
    elif redo and stage in ('thumbs', 'fonts', 'bgm'):
        cmd += ['--redo']
    log_path = work / 'logs' / f'{stage}.log'
    log_path.parent.mkdir(parents=True, exist_ok=True)
    say(f'== {stage}' + (f': {len(items)} to export' if items else '') + f'  (log: {log_path})')
    t, errors, skipped = time.time(), 0, 0
    with open(log_path, 'w', encoding='utf-8') as lf:
        p = subprocess.Popen(cmd, cwd=HERE, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             encoding='utf-8', errors='replace')
        for line in p.stdout:
            lf.write(line)
            if line.startswith('ERROR'):
                errors += 1
            elif line.startswith('SKIP'):
                skipped += 1
            if not line.startswith((' ', 'Traceback', '\t')) and '  File "' not in line:
                say('  ' + line.rstrip()[:200])
        rc = p.wait()
    res = {'stage': stage, 'items': len(items) if items else None, 'errors': errors, 'skipped': skipped, 'rc': rc,
           'seconds': round(time.time() - t)}
    try:
        import resource
        res['peakMB'] = round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024)   # largest process so far
    except ImportError:
        pass
    say(f'   {stage}: {res["seconds"]} s, rc {rc}, {errors} errors, {skipped} skipped')
    return res


def main():
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(errors='replace')
        except AttributeError:
            pass
    ap = argparse.ArgumentParser(description='Export the wallpaper assets from an Arknights PC client.')
    ap.add_argument('--client', required=True)
    ap.add_argument('--out', default=str(REPO / 'wallpaper' / 'assets'))
    ap.add_argument('--jobs', type=int)
    ap.add_argument('--only')
    ap.add_argument('--gamedata')
    ap.add_argument('--gamedata-url', default=GAMEDATA_URL)
    ap.add_argument('--work', default=str(HERE / '.work'))
    ap.add_argument('--redo', action='store_true')
    ap.add_argument('--no-vendor', action='store_true')
    args = ap.parse_args()
    if sys.version_info < (3, 10):
        raise SystemExit('Python 3.10 or newer is needed')
    stages = STAGES if not args.only else [s.strip() for s in args.only.split(',') if s.strip()]
    bad = [s for s in stages if s not in STAGES]
    if bad:
        raise SystemExit(f'unknown stage(s) {bad}; stages: {", ".join(STAGES)}')
    work = Path(args.work).expanduser().resolve()
    out = Path(args.out).expanduser().resolve()
    work.mkdir(parents=True, exist_ok=True)
    client = check_client(args.client)
    os.environ['AKLW_WORK'] = str(work)          # all four before common is imported: it reads them once
    os.environ['AKLW_OUT'] = str(out)
    os.environ['AKLW_CLIENT'] = str(client)
    os.environ['AKLW_GAMEDATA'] = str(gamedata(args, work))
    sys.path.insert(0, str(HERE))
    jobs = args.jobs or default_jobs()
    version = client_version(client)
    state_p = work / 'state.json'
    state = json.loads(state_p.read_text(encoding='utf-8')) if state_p.is_file() else {}
    redo = args.redo
    if state.get('client') and state['client'] != version and state.get('out') == str(out):
        say(f'the client changed ({state["client"]} → {version}): exporting everything again')
        redo = True
    say(f'client {client} ({version})\nassets {out}\nwork   {work}\njobs   {jobs}   stages {", ".join(stages)}')
    env = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8')
    t0, results = time.time(), []
    for stage in stages:
        r = run_stage(stage, args, env, work, jobs, redo)
        results.append(r)
        if r['rc'] and stage == 'catalog':
            raise SystemExit(f'catalog failed: see {work / "logs" / "catalog.log"}')
    state_p.write_text(json.dumps({'client': version, 'out': str(out)}), encoding='utf-8')
    (work / 'logs' / 'summary.json').write_text(json.dumps(results, indent=1), encoding='utf-8')
    if not args.no_vendor and 'catalog' in stages:
        gv = REPO / 'tools' / 'get_vendor.py'
        dest = out.parent / 'vendor'
        if not gv.is_file():
            say(f'note: {gv} not found; the wallpaper also needs its script libraries in {dest}')
        elif subprocess.call([sys.executable, str(gv), '--dest', str(dest)]) != 0:
            say(f'note: fetching the script libraries failed; run  python {gv} --dest "{dest}"  again later')
    errs = sum(r['errors'] for r in results)
    say(f'done in {(time.time() - t0) / 60:.1f} min' + (f'; {errs} items failed, see {work / "logs"}' if errs else ''))
    return 1 if any(r['rc'] and not r['errors'] for r in results) else 0


if __name__ == '__main__':
    sys.exit(main())
