import sys
from PIL import Image
img = Image.open(sys.argv[1]).convert("RGB")
W, H = img.size
px = img.load()
bands = []
step = 16
for y0 in range(0, H, step):
    bright = total = 0
    for y in range(y0, min(y0+step, H), 2):
        for x in range(0, W, 4):
            r, g, b = px[x, y]
            total += 1
            if r > 235 and g > 235 and b > 235:
                bright += 1
    pct = bright / max(1, total)
    if pct > 0.004:
        bands.append((y0, y0+step, pct*100))
print(f"副幕尺寸: {W}x{H}")
print("检测到的高亮文字带（白色像素 > 0.4%）：")
for a, b, p in bands:
    print(f"  y {a:>4}–{b:<4}  {p:.2f}%")
safe_top, safe_bottom = 269, H - 672
print(f"\nIns 安全区: y {safe_top} ~ {safe_bottom}")
bad = [b for b in bands if b[1] > safe_bottom or b[0] < safe_top]
print("✅ 所有文字带都在安全区内" if not bad else f"⚠️ {len(bad)} 条超出: {bad}")
