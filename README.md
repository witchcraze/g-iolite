# g-iolite

ブラウザで遊ぶ時間制インクリメンタルゲームの OSS プロジェクトです。シミュの中核・ボット・サーバは Go で書き、ブラウザでは同じ中核を WebAssembly で動かします。構成と使うソフトウェアは [docs/architecture/0001](docs/architecture/0001-language-and-software.md) にあります。

ゲームの設計は [docs/](docs/README.md) にあります。

開発は AI エージェントと人が Issue と PR を中心に進めます。エージェント向けの規則は [AGENTS.md](AGENTS.md) にあります。

## 動かし方

すべて Docker で動かします。手元に要るのは Docker（Compose プラグインつき）だけです。

```sh
# Linux では最初に一度だけ（コンテナが自分の uid でファイルを書けるようにする。.env がすでにあれば2行を書き足す）
printf 'UID=%s\nGID=%s\n' "$(id -u)" "$(id -g)" > .env

docker compose run --rm go go test ./...
```

ブラウザで遊ぶ版ができたら、ブラウザだけは手元で動かします。

## ライセンス

暫定で [MIT](LICENSE) です。使うソフトウェアがそろった時点で最終決定します。
