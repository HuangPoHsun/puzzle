# 森林拼圖 Forest Puzzle

小魚爹學習樂園系列兒童學習遊戲：森林主題拼圖遊戲。

## 怎麼玩

靜態網站，部署到 GitHub Pages / Cloudflare Pages 即可遊玩。

本機測試時請用簡單的網頁伺服器開啟（直接雙擊 `index.html` 時，瀏覽器會擋下 WebGL 讀取本機圖片）：

```bash
cd puzzle
python3 -m http.server 8000
# 打開 http://localhost:8000/
```

## 技術說明

- 拼圖畫面用 three.js（WebGL）繪製：真正的凹凸拼圖形狀、厚度斜角、陰影、拖曳浮起與吸附動畫。
- `vendor/three.min.js` 是 three.js r187（MIT 授權）打包成的單一檔案，提供全域 `THREE`，不依賴外部 CDN。
  重新產生方式：`npm i three@0.187.0 esbuild`，再執行
  `echo "export * from 'three';" > entry.js && npx esbuild entry.js --bundle --format=iife --global-name=THREE --minify --outfile=vendor/three.min.js`。
- 選單、計時器、預覽與慶祝畫面仍是一般 HTML/CSS。

## 注意

- `shared/` 是小魚爹學習樂園共用的站台外框與版權保護腳本，遊戲載入時需要它，請勿刪除。
