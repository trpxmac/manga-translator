# Thai Manga Translator v1.3.0 (Chrome Extension MV3)

**Version:** `v1.3.0` | **[ดาวน์โหลดไฟล์ติดตั้ง (.zip)](https://github.com/trpxmac/manga-translator/releases/latest)**

A standalone Manifest V3 Chrome Extension (zero Python, zero local backend server, zero build step) for translating foreign-language manga and manhwa web pages into Thai using Vision AI and HTML5 Canvas text replacement, with a continuous-scroll Side Panel reader.

## วิธีติดตั้งและใช้งาน (ภาษาไทย)

รองรับทั้ง **Google Chrome**, **Microsoft Edge** และ **Brave**

1. **ดาวน์โหลดไฟล์ส่วนขยาย**
   - ดาวน์โหลดไฟล์ `thai-manga-translator-v1.3.0.zip` จากหน้า **[Releases (v1.3.0)](https://github.com/trpxmac/manga-translator/releases/latest)** (หรือกดปุ่ม **Code → Download ZIP**)
   - แตกไฟล์ `.zip` เก็บไว้ในโฟลเดอร์ถาวร (เช่น `C:\thai-manga-translator`) — **ห้ามลบหรือย้ายโฟลเดอร์นี้หลังติดตั้ง**
2. **ติดตั้งลงเบราว์เซอร์**
   - เปิดหน้า `chrome://extensions/` (สำหรับ Edge เข้า `edge://extensions/`)
   - เปิดสวิตช์ **Developer mode (โหมดนักพัฒนาซอฟต์แวร์)** ที่มุมขวาบน
   - กดปุ่ม **Load unpacked (โหลดส่วนขยายที่ไม่ได้แพ็ก)** แล้วเลือกโฟลเดอร์ที่แตกไฟล์ไว้ (โฟลเดอร์ที่มีไฟล์ `manifest.json` อยู่ข้างใน)
3. **ตั้งค่า API Key และเริ่มแปล**
   - คลิกไอคอนรูปจิ๊กซอว์มุมขวาบนของเบราว์เซอร์ → ปักหมุดและคลิก **Thai Manga Translator** เพื่อเปิดแถบด้านข้าง (Side Panel)
   - กด **ตั้งค่า** → เลือกผู้ให้บริการ (ค่าเริ่มต้น **Gemini**, Model `gemini-2.5-flash` หรือเปลี่ยนเป็น Claude / OpenAI Compatible ได้)
   - กรอก **API Key** ของตัวเองแล้วกด **บันทึก** *(API Key ถูกเก็บไว้เฉพาะในเบราว์เซอร์ของเครื่องคุณผ่าน `chrome.storage.local` ไม่มีการส่งออกไปยังเซิร์ฟเวอร์อื่น)*
   - เปิดหน้าตอนมังงะที่ต้องการอ่าน แล้วกดปุ่ม **แปลหน้านี้**

## คีย์ลัดและวิธีซ่อน Side Panel (ภาษาไทย)

- **การซ่อน / ปิด Side Panel เพื่ออ่านเต็มจอ:**
  - กดปุ่ม **`×`** มุมขวาบนของแถบ `Thai Manga Translator` (หรือกดไอคอน Side Panel ของ Chrome ด้านบน)
  - หากแปลเสร็จแล้ว สามารถกด `×` ปิด Side Panel เพื่ออ่านเต็มจอได้ทันที — ภาพแปลบนหน้าเว็บ, แถบ Floating HUD และคีย์ลัดทั้งหมดจะยังทำงานครบ
  - *(ข้อควรทราบ)* ขณะที่คิวกำลังแปลค้างอยู่ กรุณาเปิด Side Panel ทิ้งไว้ (หรือลากขอบให้แคบลง / เปิด **`แปลตามที่เลื่อนจอ`** ในตั้งค่า) เพราะคิวแปลปัจจุบันทำงานในหน้า Side Panel
- **คีย์ลัดบนหน้ามังงะ** *(คลิกที่หน้ามังงะก่อนกด)*:

| คีย์ลัด / การกด | การทำงาน |
| :--- | :--- |
| **`T`** หรือ **`Shift + O`** | สลับ **ดูต้นฉบับ / ดูฉบับแปล** แบบถาวร |
| **`O`** (กดค้าง) หรือ **กดเมาส์ค้างบนรูป** | แอบดูต้นฉบับชั่วคราว (ปล่อยมือกลับมาเป็นภาษาไทย) |
| **`A`** | เปิด / ปิด **Auto-Scroll** |
| **`Space`** | พัก / เล่นต่อ Auto-Scroll *(หากไม่ได้เปิด Auto-Scroll จะเป็นการกดค้างแอบดูต้นฉบับ)* |
| **คลิกขวาบนรูปภาพ** | สั่ง **แปลรูปนี้ใหม่** หรือเลือกคำสั่งด่วน (`ลองโมเดลสำรอง`, `ปรับสำนวนธรรมชาติขึ้น`, `คงทับศัพท์อังกฤษ`, `เน้นจับกรอบข้อความละเอียด`) |

## Features

- **Multi-Provider Vision AI**: Supports Gemini (`generateContent`), Claude (`/v1/messages`), and OpenAI-compatible (`/chat/completions`) endpoints.
- **Translation Style Modes**:
  - `wuxia` (**กำลังภายใน**): Wuxia/Murim register (e.g. ข้า/เจ้า/ท่าน/ศิษย์พี่, avoiding ครับ/ค่ะ/คุณ).
  - `general` (**ทั่วไป**): Natural everyday Thai dialogue.
  - `fantasy` (**แฟนตาซี**): Fantasy/Isekai register.
- **SFX Preservation & Noise Filtering**: Optional skip/preserve SFX (`STEP`, `BOOM`, `SWISH`) and deterministic filtering of lone stray ASCII letters.
- **Cost & Bandwidth Optimization**: Compresses outgoing Vision AI payloads (default max width `1000px` JPEG) while rendering translated Thai text onto full-resolution originals.
- **Local Caching & Per-Series Glossary**:
  - `IndexedDB` (`manga_translator_cache`) stores translated regions and panel data locally for instant Side Panel reopening, View Original (`ดูต้นฉบับ`) toggling, font-size re-rendering, and single-panel retry.
  - `chrome.storage.local` stores Settings and persistent Per-Series Glossaries keyed by normalized series URL prefix.
- **Bundled Thai Fonts**: Uses bundled `fonts/NotoSansThai-Regular.ttf` and `fonts/NotoSansThai-Bold.ttf`.
- **Phase 1 Enhancements (`v1.1.0`)**:
  - **Viewport-First Lazy Translation (`P1`)**: Optional mode translating visible panels + prefetch ahead (`3`) first, resuming on scroll and auto-aborting if you navigate away or close the chapter tab.
  - **Kakao-Style True Black UI (`P6`)**: True Black Side Panel (`#09090B` / `#141417` / `#FACC15`), 2px top progress bar, auto-hide glassmorphism floating HUD, fade-in reveal, Kakao Theater Mode (`65%` / `80%` / `100%` column widths, clutter hiding), and Hold-to-Peek (`Space` / `O` / long-press).
  - **Cache Auto-LRU & Glossary JSON I/O (`P17`)**: Enforces configurable IndexedDB cache ceiling (default `200 MB`) by evicting oldest image blobs while keeping translated regions, releases duplicate offscreen canvases/bitmaps, displays per-series cache stats & clear controls, and supports JSON Export/Import for glossaries.
  - **Smart Panel Batching (`P19`)**: Optional mode stitching 2–3 contiguous short panels vertically into one Vision AI request to cut API calls on multi-slice chapters.
- **Reading & Controls Pack (`v1.2.0`)**:
  - **Hotkeys, Context Menu & Force Re-translate (`P2`)**: Press `T` or `Shift+O` to persistently toggle Original/Translated overlays, hold `O` (or `Space` when Auto-Scroll is idle) to peek at originals, right-click any manga image (`"แปลรูปนี้ใหม่ (Thai Manga Translator)"`) to re-translate a single panel, or click **แปลใหม่ทั้งหน้า** in the Side Panel to clear chapter cache and re-translate cleanly.
  - **Next Chapter & Per-Site Auto-Translate (`P7`)**: Detects Next Chapter links on the page to show a **ตอนถัดไป** HUD button and supports per-hostname Auto-Translate so navigating to Chapter 2 starts translating automatically.
  - **Auto-Scroll Reader Mode (`P14`)**: Smooth adjustable Auto-Scroll (`15–300 px/s`) controlled from the floating HUD or Side Panel (`A` toggles start/stop, `Space` pauses/resumes while active).
  - **Night Dimmer & Warm Paper (`P21`)**: Live brightness dimmer (`70–100%`) and optional warm sepia filter (`Warm Paper`) applied across both in-page overlays and the Side Panel reader.
  - **Distraction-Free Clutter Hider (`P29`)**: Toggleable setting (enabled by default) that automatically hides floating/fixed/sticky banners, ads, share bars, and comment widgets while Theater Mode is active.
- **Quota & AI Accuracy Pack (`v1.3.0`)**:
  - **Pre-API Credit & Blank Filtering (`P5`)**: Optional filter skipping scanlation credit/recruitment banners (by URL pattern) and blank/textless frames before calling Vision AI.
  - **OCR Pre-Sharpen & Contrast (`P16`)**: Optional contrast stretch + 3×3 sharpen pass applied strictly to temporary API-bound images to help lightweight models read blurry/small text cleanly without altering rendered art.
  - **Daily Quota & Latency Meter (`P18`)**: Live daily API counter, cache/skip savings, and average latency per image (`#quota-mini-badge` and Settings progress bar with daily rollover + reset button).
  - **Advanced Local Text Detector (`P24`)**: Zero-CDN in-browser detector for light/dark speech bubbles and borderless floating text over artwork, with WebGPU probe and pluggable local `.onnx` metadata support.
  - **Targeted Quick Re-translate (`P30`)**: Per-panel dropdown and right-click context submenu with instant strategies (*ลองโมเดลสำรอง*, *ปรับสำนวนธรรมชาติขึ้น*, *คงทับศัพท์อังกฤษ*, *แปลเสียงประกอบ (SFX) ด้วย*, *เน้นจับกรอบข้อความละเอียด*).
  - **Perceptual Image Hash Cache (`P32`)**: 256-bit area-averaged `dHash` reusing cached panel translations across domain changes, mirror CDN URLs, or repeated flashback scenes with zero repeat API calls.

## Loading the Extension in Chrome

1. Open `chrome://extensions/` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the extracted/repository root folder containing `manifest.json`.
4. Click the extension toolbar icon to open the Side Panel reader.

## Development & Testing

```powershell
# Install devDependencies (Playwright) without re-downloading Chromium if cached
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
npm install

# Run unit tests
npm run test:unit

# Run E2E tests
npm run test:e2e
```
