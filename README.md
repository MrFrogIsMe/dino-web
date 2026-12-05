# dino-web

手機網頁端的測試工具。目前只有一頁：用 Web Serial 經藍牙連 HC-05，量回音來回時間。

網址：https://mrfrogisme.github.io/dino-web/

## 使用

1. HC-05 的 TXD 接到自己的 RXD，VCC 接 5V，GND 接 GND。
2. Android 藍牙設定配對 HC-05。
3. 用手機 Chrome 開上面的網址，按「連接藍牙」，再按「測延遲 50 次」。

## 跳躍偵測

https://mrfrogisme.github.io/dino-web/jump.html

手機相機畫面縮成 40x60 灰階，和事先擷取的背景相減得到剪影，用剪影重心的上升量（佔身高比例）判斷起跳。

1. 手機直拿固定好，按開相機、擷取背景，3 秒內離開畫面。
2. 走回畫面全身入鏡，站著不動約 0.5 秒完成校正。
3. 跳 20 次，對照頁面上的次數；匯出 CSV 可以事後調門檻。

## 測試

```
node --test test/*.test.mjs
```
