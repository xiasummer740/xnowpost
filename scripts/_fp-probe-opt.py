"""一次性探针 v2：验证两条可执行优化是否真的生效。

A) pin_cpu_cores=True → navigator.hardwareConcurrency 是否保留指纹值（8），
   而不是退回宿主核数（12）。
B) 把 fingerprint.screen 改成 1536x864（>= MODERN_SCREEN_FLOOR 1366x768）
   → 启动后 screen.width 是否还是 1536，不被 raise_screen_to_modern_floor 提到 1366。

只读，不登录，不复用账号 profile 目录。
"""
import asyncio
import copy
import json

from camoufox.async_api import AsyncCamoufox

FP_PATH = r"E:\software\FoxProfile\camoufox_data\TK01\fingerprint.json"
with open(FP_PATH, encoding="utf-8") as f:
    BASE = json.load(f)["fingerprint"]

PROBE = """() => ({
  cores: navigator.hardwareConcurrency,
  screenWH: [screen.width, screen.height, screen.availWidth, screen.availHeight],
  outerInner: [outerWidth, outerHeight, innerWidth, innerHeight],
  dpr: window.devicePixelRatio,
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  langs: navigator.languages,
})"""


async def run(label, fp, extra):
    cfg = {
        "headless": True,
        "os": "windows",
        "fingerprint": fp,
        "humanize": True,
        "config": {"timezone": "America/Los_Angeles"},
        "locale": "en-US",
        **extra,
    }
    async with AsyncCamoufox(**cfg) as browser:
        page = await browser.new_page()
        got = await page.evaluate(PROBE)
    print(f"--- {label} ---")
    print(f"  指纹里 cores={fp.get('navigator', {}).get('hardwareConcurrency')}  "
          f"screen={fp.get('screen', {}).get('width')}x{fp.get('screen', {}).get('height')}")
    print(f"  实际: cores={got['cores']}  screen={got['screenWH'][0]}x{got['screenWH'][1]}  "
          f"avail={got['screenWH'][2]}x{got['screenWH'][3]}  dpr={got['dpr']}")
    print(f"  窗口: outer={got['outerInner'][0]}x{got['outerInner'][1]}  "
          f"inner={got['outerInner'][2]}x{got['outerInner'][3]}")
    print()
    return got


async def main():
    print(f"宿主 CPU 逻辑核数 = {__import__('os').cpu_count()}\n")

    # A) 原样启动（基线，已知会退回宿主核数）
    base = await run("A 基线（不传 pin_cpu_cores）", copy.deepcopy(BASE), {})

    # B) 打开 pin_cpu_cores
    pinned = await run("B pin_cpu_cores=True", copy.deepcopy(BASE), {"pin_cpu_cores": True})

    # C) 指纹 screen 改成 1536x864 + pin
    fp3 = copy.deepcopy(BASE)
    fp3["screen"].update({
        "width": 1536, "height": 864,
        "availWidth": 1536, "availHeight": 824,   # 保留 40px 任务栏差
    })
    fp3["window"].update({
        "outerWidth": 1536, "outerHeight": 824,
        "innerWidth": 1520, "innerHeight": 741,
        "screenX": 0, "screenY": 0,
    })
    wide = await run("C screen=1536x864 + pin_cpu_cores", fp3, {"pin_cpu_cores": True})

    print("=== 结论 ===")
    print(f"  pin_cpu_cores 是否让核数跟随指纹(8): "
          f"{'是 ✅ 8 → ' + str(pinned['cores']) if pinned['cores'] == 8 else '否 ❌ 仍是 ' + str(pinned['cores'])}")
    print(f"  screen>=1366 是否免于被 floor 提: "
          f"{'是 ✅ 1536 → ' + str(wide['screenWH'][0]) if wide['screenWH'][0] == 1536 else '否 ❌ 变成 ' + str(wide['screenWH'][0])}")


asyncio.run(main())
