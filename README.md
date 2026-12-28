# YouTube to Live

把本機影片檔案推成真正的 YouTube Live 直播，不使用 YouTube Premiere。核心做法是：

1. 用 YouTube Live Streaming API 建立 `liveBroadcast`。
2. 建立 `liveStream` 並 bind 到 broadcast。
3. 用 ffmpeg 以接近即時速度把本機檔案推到 YouTube RTMP/RTMPS ingestion URL。
4. 等 YouTube 收到資料後，把 broadcast transition 到 `live`。

這個專案也提供不走 API 的備援模式：你可以在 YouTube Studio 手動建立直播並取得 stream key，再用本工具推流。

## 下載與安裝

### Mac：下載 GitHub Release 安裝包

1. 在本專案的 GitHub 頁面開啟 **Releases**，下載最新的 `YouTube to Live-*-universal.dmg`。
2. 在自己的 Mac 另外安裝 [FFmpeg](https://ffmpeg.org/download.html)，再用 `ffmpeg -version` 檢查。如已安裝 Homebrew，可執行 `brew install ffmpeg`。安裝包不包含 FFmpeg；毋須另裝 Node.js 或 npm。
3. 打開 DMG，把 **YouTube to Live** 拖到 **Applications**。安裝包支援 Intel 和 Apple Silicon Mac。
4. 此版本未經 Apple Developer 簽名。首次開啟時如被 macOS 阻擋，請在 Finder 對 App 按右鍵，選 **Open**。
5. 在自己的 Google Cloud 專案啟用 YouTube Data API v3，建立 **Desktop app** 類型的 OAuth Client 並下載 JSON。於 App 內按「選擇」載入 JSON，再按「Google 授權」，用自己的 YouTube 帳號登入。若 OAuth app 仍處於 Testing，須先把自己的帳號加入 test users。

安裝包不包含作者的 OAuth JSON、token、排程、影片或縮圖。每位使用者都要自行建立憑證並授權；資料保存在自己的電腦。

### 原始碼：下載後自行執行

在 GitHub 頁面按 **Code → Download ZIP** 並解壓，或用 Git 複製本倉庫。在專案根目錄執行：

```bash
npm ci
npm run check
npm run electron
```

這條路徑需要 Node.js 20+、npm 和已安裝的 FFmpeg。`npm run electron` 會先編譯再啟動桌面版。如想檢查命令列環境，可執行 `npm run dev -- doctor`。Mac 使用者亦可執行 `npm run dist:transfer:mac`，從原始碼建立不包含 FFmpeg 的 Universal DMG。

## 系統需求

- GitHub Release 安裝包：Intel 或 Apple Silicon Mac，並須另外安裝 FFmpeg。
- 從原始碼執行：Node.js 20+、npm、FFmpeg；ffprobe 可選，沒有時會用 FFmpeg 偵測媒體流。
- YouTube 帳號已啟用直播功能
- 若使用全自動模式，需要 Google Cloud 專案已啟用 YouTube Data API v3

第一次啟用 YouTube Live 的頻道可能需要等待 YouTube 開通時間；若 API 回報 `liveStreamingNotEnabled` 或 `livePermissionBlocked`，請先到 YouTube Studio/頻道功能資格確認。

## Electron 桌面版

```bash
npm run electron
```

桌面版提供：

- 拖放或選擇本機影片。
- 自動 API 模式：建立 YouTube Live、建立 ingestion stream、綁定、推流、等 YouTube 收到資料後轉成 live。
- Google OAuth 授權、停止目前直播、ffmpeg logs。
- 排程直播：選定影片和未來時間後，由 Electron 主進程在時間到達時自動建立 YouTube Live 並推流。
- Electron 版沒有「立即開始直播」按鈕；正式直播只會由排程時間觸發。
- 自動標題：選擇影片後會用檔名去副檔名作為直播標題；排程建立時也會用同一規則寫入 YouTube broadcast title。
- 自訂縮圖：可選 JPG/PNG 圖片，排程觸發後會呼叫 YouTube `thumbnails.set` 設定該場直播縮圖。

自動 API 模式需要 Google OAuth，不是只登入 YouTube Studio 就夠。你需要先在 Google Cloud Console：

1. 啟用 YouTube Data API v3。
2. 建立 OAuth Client，類型選 Desktop app。
3. 下載 `client_secret.json`。
4. 在桌面版按「選擇」載入 JSON，再按「Google 授權」。

如果你的 OAuth app 還在 Testing，請把要使用的 Google 帳號加入 OAuth consent screen 的 test users。第一次授權時瀏覽器可能顯示 unverified app，這是 Google OAuth 測試 app 常見狀態，不代表本機程式已經開播。

### 排程直播

在桌面版中：

1. 選擇本機影片。
2. App 會自動把影片檔名去副檔名填入「標題」。
3. 選擇 JPG/PNG 直播縮圖，或留空使用 YouTube 預設。
4. 填好描述、隱私和編碼設定；隱私預設為 `Public`，也可手動改成 `Unlisted` 或 `Private`。
5. 在「排程直播」選擇未來的開播時間。
6. 按「加入排程」。

排程資料會存到 Electron 的本機 app data 目錄，例如 macOS：

```text
~/Library/Application Support/youtube-to-live/schedules.json
```

到達時間時，主進程會建立新的 YouTube `liveBroadcast` 和 `liveStream`，再用 ffmpeg 透過 YouTube RTMP ingestion 推送影片。broadcast 會關閉 monitor stream，開啟 YouTube auto-start，並在 YouTube stream status 變成 `active` 後由 app 呼叫 `liveBroadcasts.transition(..., "live")`；不需要再到 YouTube Studio 手動按「開始直播」。影片播放完畢後，若「結束時關閉直播」有勾選，app 會自動把直播 transition 到 `complete`。

如果排程包含縮圖，app 會在建立 broadcast 後、開始 ffmpeg 推流前呼叫 YouTube `thumbnails.set`。縮圖目前接受 `.jpg`、`.jpeg`、`.png`，並會在排程建立時檢查檔案可讀且不超過 10 MB。YouTube thumbnail upload API 仍有 2 MB 上傳限制；超過 2 MB 的圖片會先在本機自動壓縮成暫存 JPEG 再上傳。

目前排程依賴 Electron app 本身仍在執行；如果 app 關閉、電腦睡眠、或時間到達時已有另一場直播在推流，該排程不會成功開播。要做系統級保證，可以再加 macOS `launchd`/登入自動啟動或背景 daemon。

### 打包成 macOS App

```bash
# 產生 release/mac/YouTube to Live.app
npm run pack:mac

# 產生 release/YouTube to Live-0.1.0-x64.dmg
npm run dist:mac
```

本機版沒有 Apple Developer 簽名；第一次打開時 macOS 可能會阻擋，請在 Finder 右鍵 app 選 Open。App 會沿用既有資料目錄：

```text
~/Library/Application Support/youtube-to-live
```

從 Finder/Dock 啟動時，app 會搜尋已安裝的 FFmpeg，包括 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`；可以在 App 頂部確認 `ffmpeg: OK`。

### 傳送到另一台 Mac

```bash
npm run dist:transfer:mac
```

這會在 `transfer-release/` 建立一個同時支援 Intel 和 Apple Silicon 的 Universal DMG。安裝包不包含 FFmpeg，使用者須在各自的 Mac 安裝。輸出目錄與本機使用的 `release/` 分開，不會覆蓋現有 App；OAuth JSON、Token、排程及影片亦不會被放入安裝包。

把 DMG 透過 GitHub Release、AirDrop、USB 或雲端硬碟傳到另一台 Mac。該電腦須另外安裝 FFmpeg；打開 DMG 後把 App 拖到 Applications。第一次開啟時，在 Finder 右鍵 App 選「Open」；然後於 App 內選擇該電腦使用的 Desktop OAuth JSON，再用該電腦使用者自己的 YouTube 帳號授權。

## 快速模式：手動 stream key 推流

在 YouTube Studio 建立直播，複製 Stream URL 與 Stream Key：

```bash
npm run dev -- stream "./video.mp4" \
  --rtmp-url "rtmp://a.rtmp.youtube.com/live2" \
  --stream-key "xxxx-xxxx-xxxx-xxxx" \
  --video-bitrate 4500k \
  --fps 30
```

如果你從 YouTube 拿到的是 RTMPS：

```bash
npm run dev -- stream "./video.mp4" \
  --destination "rtmps://a.rtmps.youtube.com/live2/YOUR_STREAM_KEY"
```

## 全自動模式：建立並開始 YouTube Live

### 1. 建立 OAuth credentials

1. 到 Google Cloud Console 建立或選擇專案。
2. 啟用 YouTube Data API v3。
3. 建立 OAuth Client，類型選 Desktop app。
4. 下載 `client_secret.json` 到本專案資料夾，或把 client id/secret 放到 `.env`。

`.env` 範例：

```bash
GOOGLE_CLIENT_ID="..."
GOOGLE_CLIENT_SECRET="..."
```

或：

```bash
GOOGLE_CLIENT_SECRETS="./client_secret.json"
```

### 2. 授權

```bash
npm run dev -- auth
```

token 預設會存在：

```text
~/.config/youtube-to-live/token.json
```

### 3. 建立直播並推流

```bash
npm run dev -- go-live "./video.mp4" \
  --title "Local file live test" \
  --privacy public \
  --video-bitrate 4500k \
  --fps 30
```

預設會：

- 建立 public 的真正直播事件；也可用 `--privacy unlisted` 或 `--privacy private` 改成其他隱私。
- 建立一次性的 YouTube ingestion stream。
- 用 RTMPS 推流。
- 等 YouTube stream status 變成 `active` 後 transition 到 `live`。
- ffmpeg 結束後 transition 到 `complete`。

### 常用選項

```bash
# 重複播放檔案，適合 24/7 或長時間播放
npm run dev -- go-live "./video.mp4" --title "Loop live" --loop --privacy public

# 不自動結束 YouTube 直播
npm run dev -- go-live "./video.mp4" --title "Manual end" --no-complete

# 使用 YouTube auto-start/auto-stop
npm run dev -- go-live "./video.mp4" --title "Auto lifecycle" --transition auto

# 來源已是 H.264 + AAC 時可嘗試 copy，CPU 會低很多
npm run dev -- stream "./ready.mp4" --destination "rtmps://..." --copy
```

## ffmpeg 預設策略

預設不是單純上傳檔案，而是以直播速度推流：

- `-re`：依照媒體時間讀取，不會瞬間灌完檔案。
- H.264 + AAC：符合 YouTube Live 常見 ingestion。
- keyframe interval 約 2 秒。
- CBR 風格：使用 `-b:v`、`-maxrate`、`-bufsize`。
- 如果影片沒有音軌，預設會補一條靜音 AAC，避免 YouTube 回報 no audio。

YouTube 官方建議直播使用 RTMP/RTMPS、H.264、AAC/MP3、CBR、最多 60fps，keyframe 建議 2 秒且不要超過 4 秒。

## 注意事項

- 請確認你擁有影片內容的直播權利；YouTube 仍可能做 Content ID 或版權檢查。
- OAuth token 是私密憑證，不要提交到 Git；本專案已將 `.env`、`client_secret*.json`、`token*.json` 加入 `.gitignore`。
- API quota、直播權限、頻道驗證狀態都可能影響自動建立直播。
- 正式排程路徑會自動等待 YouTube stream `active` 並呼叫 `liveBroadcasts.transition(..., "live")`；若 YouTube API 或頻道權限拒絕 transition，app 會在 logs 顯示原因。

## 參考文件

- [YouTube Live Streaming API Overview](https://developers.google.com/youtube/v3/live/getting-started)
- [liveBroadcasts resource](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts)
- [liveBroadcasts.transition](https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/transition)
- [liveStreams resource](https://developers.google.com/youtube/v3/live/docs/liveStreams)
- [OAuth 2.0 for Mobile & Desktop Apps](https://developers.google.com/youtube/v3/guides/auth/installed-apps)
- [YouTube live encoder settings](https://support.google.com/youtube/answer/2853702)
