# soundplayer（タグプレイヤー）

音声ファイル（MP3 / WAV など）を再生し、止めた位置に「時間＋タイトル」のタグを付けて、あとからそこへ飛べる iPhone 向け Web アプリ。

- 続きから再生（再生位置を自動保存）
- 一時停止した位置にタイトル付きタグ、タグを押すとそこから再生
- ロック画面での再生・一時停止・15秒送り/戻し
- 再生速度 0.75〜2倍、タグの書き出し（コピー）

音声・タグ・再生位置はすべて端末内（IndexedDB）に保存され、サーバーには送られない。

## 開発

```
npm run build   # dist/index.html を作る（依存パッケージなし）
```

- `src/index.html` … 画面とスタイル（`/*APP*/` の位置に app.js が埋め込まれる）
- `src/app.js` … アプリ本体
- `public/` … アイコンとマニフェスト

Vercel では `npm run build` → `dist/` を公開する（`vercel.json`）。

## iPhone での使い方

公開URL: https://soundplayer-puce.vercel.app/

Safari で開き、共有 →「ホーム画面に追加」。`main` に push すると Vercel が自動で更新する。
