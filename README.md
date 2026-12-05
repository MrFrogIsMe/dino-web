# dino-web

手機網頁端的測試工具。目前只有一頁：用 Web Serial 經藍牙連 HC-05，量回音來回時間。

網址：https://mrfrogisme.github.io/dino-web/

## 使用

1. HC-05 的 TXD 接到自己的 RXD，VCC 接 5V，GND 接 GND。
2. Android 藍牙設定配對 HC-05。
3. 用手機 Chrome 開上面的網址，按「連接藍牙」，再按「測延遲 50 次」。

## 跳躍偵測

https://mrfrogisme.github.io/dino-web/jump.html

手機相機畫面縮成 40x60 灰階，和事先擷取的背景相減得到剪影，每列只留左右邊界。頭頂（最上面連續兩列都有剪影的那一列）比站姿高 3 列以上就算起跳，規則和 FPGA 的 jump_detect 相同；起跳門檻滑桿（1..10 列）對應板子上的 3 + SW4..SW2 − 2 × SW5。雙手舉高也會觸發。

1. 手機直拿固定好，按開相機、擷取背景，3 秒內離開畫面。
2. 走回畫面全身入鏡，站著不動約 0.5 秒完成校正。
3. 跳 20 次，對照頁面上的次數；匯出 CSV 可以事後調門檻。

### 送剪影給 DE10-Lite

DE10-Lite 燒 `silhouette_top` 後，在跳躍偵測頁按連接藍牙。每幀 122 bytes（開頭 0xFE、60 列左右邊界、XOR 檢查碼），FPGA 每幀回 0x06 或 0x15，網頁最多讓 4 幀在路上等回覆。格式見 verilog_demo 的 docs/design.md 第 9 節。

## 測試

```
node --test test/*.test.mjs
```
