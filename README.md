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

## 玩法特色

- 三種難度：簡單 2×2、中等 4×4、困難 6×6。
- 托盤會先出外框片，換一批會換成真正的新拼圖。
- 困難模式的拼圖一開始方向是亂的，點一下拼圖順時針轉 90°，轉正才放得進去。
- 依完成時間給 1～3 顆星；完成的動物會收進「動物圖鑑」（存在瀏覽器的 localStorage，key：`forest_puzzle_collection_v1`）。
  - 三顆星門檻：簡單 20 秒、中等 90 秒、困難 240 秒；兩顆星：45 / 180 / 480 秒。
- 拖曳時拼圖會依速度傾斜擺動，放開時像彈簧一樣回穩。
- 背景的剪紙森林會搖、落葉飄、光點閃（系統開啟「減少動態效果」時會停止）。
- 完成時拼圖一片片翻面，接著亮光掃過整張圖。

## 技術說明

- 拼圖畫面用 three.js（WebGL）繪製：真正的凹凸拼圖形狀、厚度斜角、陰影、拖曳浮起與吸附動畫。
- `vendor/three.min.js` 是 three.js r187（MIT 授權）打包成的單一檔案，提供全域 `THREE`，不依賴外部 CDN。
  重新產生方式：`npm i three@0.187.0 esbuild`，再執行
  `echo "export * from 'three';" > entry.js && npx esbuild entry.js --bundle --format=iife --global-name=THREE --minify --outfile=vendor/three.min.js`。
- 選單、計時器、預覽與慶祝畫面仍是一般 HTML/CSS。

## 注意

- `shared/` 是小魚爹學習樂園共用的站台外框與版權保護腳本，遊戲載入時需要它，請勿刪除。
