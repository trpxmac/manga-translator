"""
Script ดาวน์โหลดฟอนต์ Kanit จาก Github แบบเต็ม (Full Font)
รัน: python download_font.py
"""
import urllib.request
import os
from pathlib import Path

FONTS_DIR = Path(__file__).parent / "backend" / "fonts"
FONTS_DIR.mkdir(parents=True, exist_ok=True)

# Direct URLs to the Kanit font on GitHub (Google Fonts repo)
FONT_URLS = {
    "Kanit-Bold.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-Bold.ttf",
    "Kanit-Regular.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-Regular.ttf"
}

def download_font(url, dest_path):
    print(f"Downloading {dest_path.name}...")
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req) as response:
            with open(dest_path, "wb") as f:
                f.write(response.read())
        print(f"  [OK] Saved to {dest_path}")
        return True
    except Exception as e:
        print(f"  [FAIL] Error: {e}")
        return False

if __name__ == "__main__":
    print("=== Downloading Thai Fonts ===\n")
    success = True
    for filename, url in FONT_URLS.items():
        # We save Kanit as NotoSansThai so we don't have to change backend code
        if "Bold" in filename:
            dest_name = "NotoSansThai-Bold.ttf"
        else:
            dest_name = "NotoSansThai-Regular.ttf"
            
        if not download_font(url, FONTS_DIR / dest_name):
            success = False

    if success:
        print("\n[SUCCESS] Font(s) downloaded successfully! (Full version with Thai support)")
    else:
        print("\n[WARNING] Could not download fonts automatically.")
        print("Please download manually and place .ttf files in: ", FONTS_DIR)
