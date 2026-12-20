# 0001 言語・構成・使うソフトウェア

- 状態：決定（2026-12-18、本人）。言語と LICENSE は暫定を含む（下の「見直し」）。
- 経緯：[#2](https://github.com/witchcraze/g-iolite/issues/2) と、その[比較コメント](https://github.com/witchcraze/g-iolite/issues/2#issuecomment-7839669917)。

## 決めたこと

1. **言語は Go**。シミュの中核（core）・ボット・サーバは Go で書き、ブラウザでは同じ core を WebAssembly で動かす。描画と画面は TypeScript。本人の言葉：「途中で変更する可能性があることも考慮しつつ、いま見えている範囲のおすすめで進めてしまいましょう。さいあく言語の変更があるかもしれませんが許容しましょう。」
2. **データベースは M1 に入れない**。MariaDB はログインと開放チャートを作るときに、Valkey はルームか複数のサーバプロセスで状態を共有するときに入れる。
3. **Valkey は 9 系**（当初決定時は 9.2、本人の言葉「最終バージョンでいいよ」「9.2でいいよ」、2026-12-18 時点の最新は 9.2.2。のちのイメージタグ方針改定で `valkey/valkey:9` のメジャー固定とし、9 系の最新マイナーに追従する）。
4. **プロジェクトのライセンスは暫定で MIT**。使うソフトウェアがそろった時点で最終決定する（本人案）。
5. **すべて Docker で動かす**。ビルド・テスト・ボットの実行・サーバ・MariaDB・Valkey は Docker のコンテナで動かし、設定は docker compose の形式で書く（本人の言葉「すべてdocker で動作させること前提のプロジェクトにしてください。設定例はdocker compose形式で。」）。開発者の手元に要るのは Docker だけにする。ブラウザだけはコンテナの外、手元で動く。

## 理由（要約）

比較の全文は #2 のコメントにある。

- **Go を選んだ理由**：同じ入力から同じ結果を出すことが最優先で、Go は整数型があるので、整数か固定小数点で計算する（[規則 02 §2](../../.agents/rules/02-simulation-core.md#2-determinism) の計算の決まりを守る方法の1つ）のが自然に書ける。ボットを大量に回すのも、サーバでの再実行も、ネイティブなので安い。
- **保存**：リプレイ（シードと入力の列）と進み具合の大きさは、どの言語でも同じ形式にできるので差がない。
- **書く人の効率**：Go はコーディングエージェントがよく書け、本人も別の Go のプロジェクトを持っている。ウェブ側の貢献者は TypeScript のほうが多い。
- **周辺のソフトウェア**：サーバは Go の標準ライブラリで足りる。描画と画面はどの案でも TypeScript になる。
- **Go の弱み**：ブラウザ用の WASM は約2MB（gzip で約500KB）で、JavaScript との受け渡しにも手間がかかる。受け渡しは1ティックに1回、まとまったスナップショットかイベントの列にする。
- **小さな試作（スパイク）はしていない**。ブラウザ（WASM）とネイティブで結果が一致するかと速さは、第2段の前に確かめる。
- **次点は TypeScript で統一する案**。ブラウザ側の弱みが第2段で大きいと分かったら、これに切り替える。Rust は試行錯誤が遅くなるので見送り、二重実装は保守の負担が続くので不採用。
- **M1 に DB が要らない理由**：M1 は画面なしのシミュとボットで、結果はファイルに出せば足りる。最初のブラウザ版も、再実行の検証は状態を持たず（シードと入力の列から結果を出すだけ）、ゲストの進み具合はブラウザに残るので、DB なしで作れる見込み。

## 構成

| 場所 | 中身 | 必要になる時期 |
|---|---|---|
| `core/` | シミュの中核。Go の標準ライブラリだけを使う | M1 |
| `bots/`、`cmd/sim/` | ボットと、画面なしでまとめて回す実行ツール。結果は JSON Lines か CSV | M1 |
| `cmd/wasm/` | ブラウザ向けの入口。`core` を包み、`syscall/js` で JavaScript とやりとりする（`core` 自身は `syscall/js` を使わない） | 第2段 |
| `web/` | TypeScript のクライアント。`cmd/wasm/` から作った WASM を読む | 第2段 |
| `server/` | Go の HTTP サーバ。再実行の検証とエージェント用 API | 第2段以降 |

リポジトリは1つ。Go のモジュール1つと、`web/` の npm パッケージ1つにする。

## Docker での動かし方

- ルートの `compose.yaml` にサービスを書く。M1 は Go のビルド・テスト用の `go` サービスだけを置く。例：`docker compose run --rm go go test ./...`。
- `go` サービスは手元の利用者と同じ uid・gid で動かし、書いたファイルが root のものにならないようにする。Linux では最初に `.env` に `UID` と `GID` を書く（`compose.yaml` の先頭に手順）。Go のキャッシュはリポジトリ内の `.cache/`（git の対象外）に置く。
- イメージは公式のものを使い、タグは各ソフトウェアのサポート期間の単位と破壊的変更のリスクに合わせて系列固定する（例：Node.js はメジャー版＋OS バリアント `node:26-bookworm-slim`、Valkey はメジャー版 `valkey/valkey:9`、MariaDB は LTS マイナー系列 `mariadb:12.3`、Go は保守マイナー系列 `golang:1.27`）。`latest` や `lts`、`stable` のように版を持たない動くタグは使わない。固定する系列を上げるときは PR で `compose.yaml` とこの文書の表を一緒に変える。
- CI（GitHub Actions）も同じ `compose.yaml` を使い、手元と同じコンテナで確かめる。
- 第2段以降：クライアントのビルドは Node.js のコンテナで行い、できたファイルを手元のブラウザで開く。ブラウザで動く試験（Playwright）は Playwright の公式イメージを使う。
- MariaDB と Valkey は、初めて使うマイルストーンで `compose.yaml` に足す。そのときの設定例：

```yaml
services:
  mariadb:
    image: mariadb:12.3
    environment:
      MARIADB_DATABASE: giolite
      MARIADB_USER: giolite
      MARIADB_PASSWORD: ${MARIADB_PASSWORD:-giolite-dev}
      MARIADB_ROOT_PASSWORD: ${MARIADB_ROOT_PASSWORD:-giolite-dev-root}
    volumes:
      - mariadb-data:/var/lib/mysql
    healthcheck:
      test: ["CMD", "healthcheck.sh", "--connect", "--innodb_initialized"]
      start_period: 30s
      interval: 10s
      timeout: 5s
      retries: 5

  valkey:
    image: valkey/valkey:9
    volumes:
      - valkey-data:/data
    healthcheck:
      test: ["CMD", "valkey-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  mariadb-data:
  valkey-data:
```

  既定のパスワードは手元の開発用で、ポートは手元に公開せず同じ compose の中のサービスからだけつなぐ。本番の値は `.env`（git の対象外）で上書きする。`${VAR:?}` のように値を必須にすると、`.env` のない人は `go` サービスも動かせなくなる（compose はファイル全体の変数を先に展開する）ので使わない。

## 使うソフトウェア

版は 2026-12-18 時点。「採用時の最新」としたものは、入れる PR で版を決めて記録する（[規則 01 §6](../../.agents/rules/01-development-workflow.md#6-dependencies-and-licenses)）。

| 用途 | ソフトウェア | 版 | ライセンス | 入れる時期 |
|---|---|---|---|---|
| 言語 | Go（公式イメージ `golang:1.27`） | 1.27（2026-12-18 時点 1.27.5）。Go は最新2系統を保守するので、1.29 が出るまで保守される | BSD-3-Clause | M1 |
| 整形・検査・テスト | gofmt、go vet、go test | Go に同梱 | BSD-3-Clause | M1 |
| 追加の静的検査 | staticcheck | 採用時の最新 | MIT | M1 以降 |
| CI | GitHub Actions | ― | 公開リポジトリは無料 | M1 |
| クライアントのビルド | Node.js（公式イメージ `node:26-bookworm-slim`） | 26 LTS（積極サポート 2027-10-27、セキュリティ 2029-04-30 まで） | MIT | 第2段 |
| クライアント | TypeScript、Vite、Vitest、ESLint、Prettier | 採用時の最新 | Apache-2.0、MIT、MIT、MIT、MIT | 第2段 |
| 2D 描画 | PixiJS v8（代わり：Phaser） | 採用時の最新 | MIT | 第2段で小さな試作をして選ぶ |
| ブラウザの試験 | Playwright | 採用時の最新 | Apache-2.0 | 第2段 |
| サーバ | Go の `net/http`（フレームワークなし） | Go に同梱 | BSD-3-Clause | 第2段以降 |
| RDB | MariaDB（公式イメージ `mariadb:12.3`） | 12.3 LTS（2026-12-18 時点 12.3.4）。コミュニティサポート 2029-06-12 まで | GPL-2.0（サーバ） | ログイン・開放チャート |
| RDB の接続 | go-sql-driver/mysql | 採用時の最新 | MPL-2.0 | MariaDB と同時 |
| 共有状態 | Valkey（公式イメージ `valkey/valkey:9`） | 9 系（2026-12-18 時点 9.2.2）。9.2 の保守は 2029-11-19 まで | BSD-3-Clause | ルームか複数サーバ |
| Valkey の接続 | valkey-go | 採用時の最新 | Apache-2.0 | Valkey と同時 |
| コンテナ | Docker Engine と Compose プラグイン、または Docker Desktop | 手元の最新 | Apache-2.0（Docker Engine） | M1 |

### 版の決め方

- コンテナイメージの固定粒度は、サポート期間の単位と破壊的変更のリスクで決める（Node.js はメジャー版＋OS バリアント、Valkey はメジャー版、MariaDB は LTS マイナー系列、Go は保守マイナー系列）。パッチ版ごとの手動更新は求めず、版を持たない動くタグ（`latest`、`lts`、`stable` 等）を禁止する。
- MariaDB は最新の LTS 系列に固定し、サポート期間内に次の LTS へ上げる。
- Valkey には LTS がない。各マイナー版は最初の公開から3年間バグとセキュリティの修正を受け、メジャーごとの最後のマイナー版だけがセキュリティ修正を5年間受ける。そのためメジャー固定（`valkey/valkey:9`）で同一メジャー内の最新マイナー版に追従し、保守期間内に次のメジャーへ上げる（9.3 が出れば 9.2 のセキュリティ修正は3年で終わる）。
- DB は、それを初めて使うマイルストーンで入れる。そのときにサポート期限を確かめ直し、新しい LTS（Valkey なら新しいメジャーまたはマイナー版）が出ていればそちらにする。
- ライブラリは標準的・デファクトスタンダードなものを優先し、ベストエフォートで最新安定版を追従する（再現性はロックファイルで担保する）。

## ライセンスの方針

- **私たちのコードに組み込むもの**（Go のモジュール、クライアントに同梱する npm パッケージ）は MIT、BSD、Apache-2.0、ISC、MPL-2.0 に限る。クライアントのコードはすべてのブラウザへ配られるので、GPL・LGPL・AGPL のコードが入るとその条件が配布物にかかる。
- **MPL-2.0** はファイル単位の条件。そのまま使う限り私たちのコードに条件はかからず、MPL のファイルを変えたときはそのファイルを MPL で公開する。
- **別プロセスの GPL サーバ**（MariaDB）は、ネットワーク越しに使う限り私たちのコードのライセンスに影響しない。MariaDB を同梱したイメージを自分たちで作って配ると、ソースを提供する義務が生じるので、公式イメージを使う。LGPL の MariaDB Connector/C は使わず、純粋な Go のドライバを使う。
- **避けたもの**：
  - Redis：7.4〜7.x は RSALv2/SSPLv1（オープンソースではない）。Redis 8 で AGPLv3 も選べるようになったが、2024年以降ライセンスが2回変わっている。BSD-3-Clause で Linux Foundation が運営する Valkey にした。
  - MongoDB（SSPL）、HashiCorp の Terraform・Vault（BSL 1.1。必要なら MPL-2.0 の OpenTofu・OpenBao）、MinIO・Grafana（AGPL。監視が要るなら Apache-2.0 の Prometheus）。いずれもいまは不要。
  - Docker Desktop は必須にしない（大きな会社では有料の契約が要る）。Linux では Docker Engine、Windows・Mac では Docker Desktop など、compose が動くものならよい。Podman は確かめていない（rootless では uid の対応づけに追加の設定が要る）。
- **プロジェクト自身**は暫定で MIT（ルートの `LICENSE`）。最終決定のときに Apache-2.0（特許の扱いを明記する）なども比べる。絵や音のライセンスは別に決める。

## 見直し

- 言語は途中で変えることがある。第2段で、WASM の大きさや JavaScript との受け渡しの重さが遊びに響くと分かったら、TypeScript で統一する案を検討する。
- 変える費用を小さくするため、入力の列・リプレイ・ボットの結果は言語に依存しない形式（JSON など）にし、決定性テストに使う記録済みのリプレイを残す。新しい実装は同じ記録から同じ結果を出せば移行できる。
- LICENSE は、使うソフトウェアがそろった時点で最終決定する。

## 出典（2026-12-18 確認）

- MariaDB：[endoflife.date/mariadb](https://endoflife.date/mariadb)、[MariaDB の 2026年第3四半期保守リリース](https://mariadb.org/?p=41784)
- Valkey：[Releases and versioning schema](https://valkey.io/topics/releases/)、[endoflife.date/valkey](https://www.endoflife.date/valkey)
- Go：[endoflife.date/go](https://endoflife.date/go)。Node.js：[endoflife.date/nodejs](https://endoflife.date/nodejs)
- [go-sql-driver/mysql](https://pkg.go.dev/github.com/go-sql-driver/mysql@v1.10.1)、[valkey-go](https://pkg.go.dev/github.com/valkey-io/valkey-go)
- Redis のライセンス：[redis.io/legal/licenses](https://redis.io/legal/licenses/)
- Go の WASM の大きさ：[Go Wiki: WebAssembly](https://go.dev/wiki/WebAssembly)
