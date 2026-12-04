# dino-web

手機網頁端的測試工具。目前只有一頁：用 Web Serial 經藍牙連 HC-05，量回音來回時間。

網址：https://mrfrogisme.github.io/dino-web/

## 使用

1. HC-05 的 TXD 接到自己的 RXD，VCC 接 5V，GND 接 GND。
2. Android 藍牙設定配對 HC-05。
3. 用手機 Chrome 開上面的網址，按「連接藍牙」，再按「測延遲 50 次」。

## 測試

```
node --test test/*.test.mjs
```
