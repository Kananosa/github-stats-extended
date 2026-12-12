"""Measure serial, uncached requests in a fresh workerd process for each card."""

import ctypes
import http.client
import json
import math
from pathlib import Path
import subprocess
import sys
import time
from urllib.parse import urlencode
from xml.etree import ElementTree


HERE = Path(__file__).resolve().parent
USER = "anuraghazra"
ACTIVITY = "prs_authored,prs_commented,prs_reviewed,issues_authored,issues_commented"
CASES = {
    "stats": ("/api", {
        "username": USER, "include_all_commits": "true", "show_icons": "true",
        "show": ACTIVITY + ",reviews,prs_merged,prs_merged_percentage,discussions_started,"
        "discussions_answered,contributions,all_time_contribs",
    }),
    "top-langs": ("/api/top-langs", {"username": USER, "layout": "donut-vertical", "langs_count": 20}),
    "pin": ("/api/pin", {"username": USER, "repo": "github-readme-stats", "show": ACTIVITY}),
    "gist": ("/api/gist", {"id": "bbfce31e0217a3689c8d961a356cb10d", "show_owner": "true"}),
    "wakatime": ("/api/wakatime", {"username": "alan", "langs_count": 12}),
}


def cpu_reader(pid):
    if sys.platform == "darwin":
        # libproc reports CPU in Mach ticks. The conversion differs on x86 and ARM.
        libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
        timebase = (ctypes.c_uint32 * 2)()
        ctypes.CDLL("/usr/lib/libSystem.B.dylib").mach_timebase_info(timebase)
        buffer = (ctypes.c_uint64 * 128)()

        def cpu_ms():
            if libproc.proc_pid_rusage(pid, 0, buffer) != 0:
                raise OSError(ctypes.get_errno(), "proc_pid_rusage failed")
            # rusage_info_v0 starts with a 16-byte UUID, then user and system ticks.
            return (buffer[2] + buffer[3]) * timebase[0] / timebase[1] / 1e6

        return cpu_ms

    # Linux provides a per-process CPU clock including all threads.
    clock = ctypes.c_int()
    error = ctypes.CDLL(None).clock_getcpuclockid(pid, ctypes.byref(clock))
    if error:
        raise OSError(error, "clock_getcpuclockid failed")
    return lambda: time.clock_gettime_ns(clock.value) / 1e6


def percentile(values, quantile):
    return round(sorted(values)[math.ceil(len(values) * quantile) - 1], 3)


def measure(workerd, path, params, samples=200):
    process = subprocess.Popen(
        [workerd, "serve", "--control-fd=1", "spike.capnp"],
        stdout=subprocess.PIPE, cwd=HERE,
    )
    try:
        port = json.loads(process.stdout.readline())["port"]
        cpu_ms = cpu_reader(process.pid)
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        target = path + "?" + urlencode(params)
        wall = []
        cpu = []
        for index in range(samples):
            before = cpu_ms()
            start = time.perf_counter()
            client.request("GET", target)
            response = client.getresponse()
            svg = response.read()
            wall.append(1000 * (time.perf_counter() - start))
            cpu.append(cpu_ms() - before)
            if response.status != 200:
                raise RuntimeError(svg.decode()[:1200])
            if index == 0:
                if ElementTree.fromstring(svg).tag != "{http://www.w3.org/2000/svg}svg":
                    raise ValueError("Expected an SVG card")
        client.close()
    finally:
        # This process serves only the in-memory spike. End it without drain time.
        process.kill()
        process.wait(timeout=5)
        process.stdout.close()
    return {
        "samples": samples,
        "svg_bytes": len(svg),
        "first_cpu_ms": round(cpu[0], 3),
        "warm_cpu_mean_ms": round(sum(cpu[1:]) / (samples - 1), 3),
        "warm_cpu_p95_ms": percentile(cpu[1:], 0.95),
        "first_wall_ms": round(wall[0], 3),
        "warm_wall_p95_ms": percentile(wall[1:], 0.95),
    }


if __name__ == "__main__":
    # Ask the workerd package for the native executable. CPU counters on a CLI
    # launcher would report only the idle parent process awaiting its child.
    binary = subprocess.check_output(
        ["node", "-p", 'require("workerd").default'],
        cwd=HERE.parents[1] / "apps" / "workers", text=True,
    ).strip()
    for name, (path, params) in CASES.items():
        print(name, json.dumps(measure(binary, path, params)), flush=True)
