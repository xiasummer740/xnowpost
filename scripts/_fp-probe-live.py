"""一次性探针：验证 FoxProfile 实际启动时，指纹 dict 与 config.timezone/locale 的优先级。

只读——不登录、不导航到任何平台、不复用任何账号的 user_data_dir。
目的是回答：fingerprint.json 里的 intl.timeZone（Europe/Paris 之类）和
profiles.json 里配的 America/Los_Angeles，哪一个真的生效。
"""
import asyncio
import json

from camoufox.async_api import AsyncCamoufox

FP_PATH = r"E:\software\FoxProfile\camoufox_data\TK01\fingerprint.json"
with open(FP_PATH, encoding="utf-8") as f:
    FP = json.load(f)["fingerprint"]

PROBE = """() => {
  const n = navigator;
  const c = document.createElement('canvas');
  const g = c.getContext('webgl');
  const dbg = g && g.getExtension('WEBGL_debug_renderer_info');
  const tz = Intl.DateTimeFormat().resolvedOptions();
  return {
    ua: n.userAgent,
    languages: n.languages,
    language: n.language,
    platform: n.platform,
    oscpu: n.oscpu || null,
    hardwareConcurrency: n.hardwareConcurrency,
    deviceMemory: n.deviceMemory === undefined ? 'undefined' : n.deviceMemory,
    maxTouchPoints: n.maxTouchPoints,
    screenWH: [screen.width, screen.height, screen.availWidth, screen.availHeight],
    colorDepth: screen.colorDepth,
    dpr: window.devicePixelRatio,
    outerInner: [outerWidth, outerHeight, innerWidth, innerHeight],
    timeZone: tz.timeZone,
    intlLocale: tz.locale,
    webglVendor: dbg ? g.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    webglRenderer: dbg ? g.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
  };
}"""


async def main():
    # 完全照 runner.py:153 的 launch_config 形状，只把 headless 打开
    cfg = {
        "headless": True,
        "os": "windows",
        "fingerprint": FP,
        "humanize": True,
        "config": {"timezone": "America/Los_Angeles"},
        "locale": "en-US",
    }
    print("=== 传入的配置 ===")
    print("  fingerprint.intl  =", json.dumps(FP.get("intl"), ensure_ascii=False))
    print("  fingerprint.screen=", json.dumps(FP.get("screen"), ensure_ascii=False))
    print("  config.timezone   = America/Los_Angeles")
    print("  locale            = en-US")
    print()
    async with AsyncCamoufox(**cfg) as browser:
        page = await browser.new_page()
        got = await page.evaluate(PROBE)
        print("=== 浏览器里实际读到的 ===")
        print(json.dumps(got, indent=2, ensure_ascii=False))
        print()
        print("=== 判定 ===")
        fp_tz = FP.get("intl", {}).get("timeZone")
        print(f"  fingerprint 想要 timeZone={fp_tz} / config 想要 America/Los_Angeles")
        print(f"  实际 = {got['timeZone']}  → {'config 赢（符合预期）' if got['timeZone'] == 'America/Los_Angeles' else '指纹赢（配置被忽略！）'}")
        fp_langs = FP.get("navigator", {}).get("languages")
        print(f"  fingerprint languages={fp_langs} / 配置 locale=en-US")
        print(f"  实际 = {got['languages']}  → {'跟随 locale' if got['languages'][0].lower().startswith('en') else '跟随指纹（与 locale 矛盾）'}")
        print(f"  screen 实际 = {got['screenWH']}  (fingerprint 存的是 1292x1024)")


asyncio.run(main())
