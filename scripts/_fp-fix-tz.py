"""一次性：把 TK07 / TK09 的时区改成代理出口实际所在的 America/New_York。

实测出口（socks5 直连 ip-api）：
  TK07  192.204.18.214  United States/Virginia/Leesburg   -> America/New_York
  TK09  198.65.60.7     United States/New York/New York   -> America/New_York
而 profiles.json 里两条都写着 America/Los_Angeles —— 东岸 IP 配西岸时区，
是浏览器指纹里最好查的矛盾之一。其余 9 个 TK 号出口在洛杉矶，保持不动。

只改这两个的 timezone，其它字段一字不动。
"""
import json

P = r"E:\software\FoxProfile\profiles.json"
d = json.load(open(P, encoding="utf-8"))

fix = {"TK07": "America/New_York", "TK09": "America/New_York"}
for env, tz in fix.items():
    if env not in d:
        print(f"{env} 不存在，跳过")
        continue
    old = d[env].get("timezone")
    d[env]["timezone"] = tz
    print(f"{env}: {old} -> {tz}")

json.dump(d, open(P, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("已写盘\n")

print("=== 复核全部 16 个 ===")
d2 = json.load(open(P, encoding="utf-8"))
for k in sorted(d2):
    v = d2[k]
    proxy = v.get("proxy", "")
    print(f"{k:<6} {proxy:<30} tz={v.get('timezone')}  locale={v.get('locale')}")
