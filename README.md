# Thai Manga Translator v1.0.0 (Chrome Extension MV3)

**Version:** `v1.0.0` | **[ดาวน์โหลดไฟล์ติดตั้ง (.zip)](https://github.com/trpxmac/manga-translator/releases/latest)**

A standalone Manifest V3 Chrome Extension (zero Python, zero local backend server, zero build step) for translating foreign-language manga and manhwa web pages into Thai using Vision AI and HTML5 Canvas text replacement, with a continuous-scroll Side Panel reader.

## วิธีติดตั้งและใช้งาน (ภาษาไทย)

รองรับทั้ง **Google Chrome**, **Microsoft Edge** และ **Brave**

1. **ดาวน์โหลดไฟล์ส่วนขยาย**
   - ดาวน์โหลดไฟล์ `thai-manga-translator-v1.0.0.zip` จากหน้า **[Releases (v1.0.0)](https://github.com/trpxmac/manga-translator/releases/latest)** (หรือกดปุ่ม **Code → Download ZIP**)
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
