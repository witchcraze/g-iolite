# 0001 言語・構成・使うソフトウェア

- 状態：決定（2026-12-18 初版、2026-12-20 改定・本人了承、2026-12-22 に M3 の方針を追加）。LICENSE は暫定を含む（下の「見直し」）。
- 経緯：初版は [#2](https://github.com/witchcraze/g-iolite/issues/2) とその[比較コメント](https://github.com/witchcraze/g-iolite/issues/2#issuecomment-7839669917) で M1 を Go として開始。M1 の第1段判定（#22・#51）完了後、[#41](https://github.com/witchcraze/g-iolite/issues/41)（本人合意：2026-12-19）および [#58](https://github.com/witchcraze/g-iolite/issues/58) で TypeScript（npm workspaces）統一構成へ移行し、Go 実装を退役した。

## 決めたこと

1. **言語は TypeScript で統一する**。シミュの中核（`packages/core`）・ボット（`packages/bots`）・一括実行（`packages/batch`）・セッション（`packages/session`）・ブラウザクライアント（`packages/web`）・サーバ（`packages/server`）を TypeScript（npm workspaces）で書き、ブラウザでは同じ中核を Web Worker で直接動かす（WebAssembly は使わない）。Node.js は 26 LTS を用いる。
2. **データベースは M1・M2 に入れない**。M3 で、消えると困る永続データのために MariaDB を、消えてもよい短期のデータ（ログインのセッション、OIDC の一時の状態、進行中のランのトークン、回数の制限）のために Valkey を入れる（Valkey は、ルームか複数のサーバプロセスのときに入れるとしていたのを早めた。本人合意：2026-12-19、[#45](https://github.com/witchcraze/g-iolite/issues/45)）。分け方は [0002 §9.4](0002-implementation-architecture.md#94-保存するデータの分け方m345) にある。
3. **Valkey は 9 系**（当初決定時は 9.2、本人の言葉「最終バージョンでいいよ」「9.2でいいよ」、2026-12-18 時点の最新は 9.2.2。のちのイメージタグ方針改定で `valkey/valkey:9` のメジャー固定とし、9 系の最新マイナーに追従する）。
4. **プロジェクトのライセンスは暫定で MIT**。使うソフトウェアがそろった時点で最終決定する（本人案）。
5. **すべて Docker で動かす**。ビルド・テスト・ボットの実行・サーバ・MariaDB・Valkey は Docker のコンテナで動かし、設定は docker compose の形式で書く（本人の言葉「すべてdocker で動作させること前提のプロジェクトにしてください。設定例はdocker compose形式で。」）。開発者の手元に要るのは Docker だけにする。ブラウザだけはコンテナの外、手元で動く。
6. **ログインは、Google と Microsoft の OIDC を `packages/server` の中の薄いクライアントで直接扱う**（本人合意：2026-12-19、[#44](https://github.com/witchcraze/g-iolite/issues/44)）。外部の認証サービス（Auth0・Clerk など）、専用の IdP コンテナ（Keycloak など）、多機能な認証フレームワーク（Better Auth など）は使わない。流れとセッションは [0002 §9.3](0002-implementation-architecture.md#93-ログインm344) にある。
7. **静的ファイルの配信と API は、1つのサーバ（`packages/server`）から行うのを既定にする**（[#49](https://github.com/witchcraze/g-iolite/issues/49)）。CDN への分離と API サーバを複数にすることは、要るまで後回しにする。中身は [0002 §9.5](0002-implementation-architecture.md#95-配信とサーバの構成m349) にある。

## 理由（要約）

初版の比較全文は #2 のコメント、TypeScript 統一への切替理由は #41 にある。

- **TypeScript 統一を選んだ理由**：
  - M1 は Go で試作し、第1段の7条件と記録済みリプレイを確定させた。M2 以降のブラウザ描画（60fps 補間・演出・Web Worker＋`TypedArray` 転送）を見据えたとき、Go＋WASM はバイナリサイズ（`cmd/sim` で約4.7MB / gzip 約1.3MB）と JS 境界の受け渡しコスト・二重言語の保守負担が大きい。
  - M1 で確定した決定性テストデータ（`testdata/conformance/*.json`）を適合テストとして移植した結果、TypeScript（Node.js 26）は Go とビット単位で完全一致しつつ、1ラン速度と並列掃引でも Go を上回る速度（`m1-first-play` 2,000 シードで Go 比 2.08 倍高速）を達成した（[#57](https://github.com/witchcraze/g-iolite/issues/57)）。
  - 計算の決定性は、ゲームの値を $2^{53}$ 未満の整数（`Math.imul` やビット演算を含む）で扱い、64bit が必要な乱数（SplitMix64）とハッシュ（FNV-1a）だけを 32bit×2 の補助関数（`packages/core/src/u64.ts`）で再現することで、毎ティック `BigInt` を使わずに満たしている（[規則 02 §2](../../.agents/rules/02-simulation-core.md#2-determinism)）。
- **保存**：リプレイ（シードと入力の列）と進み具合の大きさは、言語に依存しない JSON 形式にしているため変わらない。
- **書く人の効率と保守性**：ブラウザ・シミュ中核・ボット・サーバをすべて TypeScript の単一モノレポ（npm workspaces）で共有できるため、型の受け渡しや二重実装の負担がない。
- **ログインを薄いクライアントにした理由**：Google と Microsoft はどちらも標準の OIDC と PKCE に対応しているので、パスワードの保管・再設定やメールの送信を自分たちで持たずに済む。認証サービスや IdP コンテナを足すと運用するものと依存が増え、多機能なフレームワークは使わない機能のぶんまで攻撃面が増える（#44）。
- **M1・M2 に DB が要らない理由**：M1 は画面なしのシミュとボットで結果はファイルに出せば足りる。M2 のブラウザ版も、ゲストの進み具合はブラウザに保存する方針のため、DB なしで作れる見込み。

## 構成

| 場所 | 中身 | 必要になる時期 |
|---|---|---|
| `packages/core` | シミュの中核（`@g-iolite/core`）。外部依存・Node 組み込みなし。コンテンツ表（`src/content/`）および将来の `src/meta/` を含む | M1.5（実装済み） |
| `packages/bots` | ボット（`@g-iolite/bots`）。ブラウザ（Web Worker 副官）と Node.js の双方で動作 | M1.5（実装済み） |
| `packages/batch` | 一括実行・判定・画面なし CLI（`@g-iolite/batch`、Node.js `worker_threads` 並列実行）。設定ファイルは `packages/batch/configs/` | M1.5（実装済み） |
| `packages/session` | ブラウザ用ランセッション管理。Web Worker で実時間進行と命令の順序化を担う | M2 |
| `packages/web` | TypeScript のブラウザクライアント（描画・入力・表示名・文言） | M2 |
| `packages/server` | Node.js（TypeScript）の HTTP サーバ。`packages/web` のビルド結果の配信、再実行の検証・ランキング・ログイン・保存・（将来の）ルーム | M3（配信と API の入口は #208 で実装済み） |

リポジトリは1つ。ルートの `package.json` で `packages/*` を管理する npm workspaces 構成とする。

## Docker での動かし方

- ルートの `compose.yaml` にサービスを書く。現在は Node.js / TypeScript のビルド・整形・検査・テスト・シミュ実行用の `node` サービスを置く。例：`docker compose run --rm node npm test`。
- `node` サービスは手元の利用者と同じ uid・gid で動かし、書いたファイルが root のものにならないようにする。Linux では最初に `.env` に `UID` と `GID` を書く（`compose.yaml` の先頭に手順）。npm のキャッシュはリポジトリ内の `.cache/npm`（git の対象外）に置く。
- イメージは公式のものを使い、タグは各ソフトウェアのサポート期間の単位と破壊的変更のリスクに合わせて系列固定する（例：Node.js はメジャー版＋OS バリアント `node:26-bookworm-slim`、Valkey はメジャー版 `valkey/valkey:9`、MariaDB は LTS マイナー系列 `mariadb:12.3`）。`latest` や `lts`、`stable` のように版を持たない動くタグは使わない。固定する系列を上げるときは PR で `compose.yaml` とこの文書の表を一緒に変える。
- CI（GitHub Actions）も同じ `compose.yaml` を使い、手元と同じコンテナで確かめる。
- M2 以降：クライアントのビルドも `node` コンテナ（`docker compose run --rm node npm run build:web`）で行い、開発サーバは `web` サービス（`docker compose up web`、`http://localhost:5173`）、ビルド済み静的ファイルの配信確認は `web-preview` サービス（`docker compose up web-preview`、`http://localhost:4173`）で動かし、手元のブラウザで開く。ブラウザで動く試験（Playwright、#102）は、公式イメージ `mcr.microsoft.com/playwright:v1.66.1-noble` の `e2e` サービス（`docker compose run --rm e2e`）で動かす。試験のブラウザはこのコンテナの中の Chromium で、手元のブラウザは使わない。
- M3 以降：ゲームの配信と API を1つにまとめたサーバは `server` サービス（`docker compose up server`、`http://localhost:8080`）で動かす（#208）。起動のときにクライアントをビルドする。
- MariaDB と Valkey は、初めて使う PR（M3）で `compose.yaml` に足す。Valkey は短期のデータだけを置くので、ディスクに書かない設定にし、ボリュームも付けない。そのときの設定例：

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
    command: ["valkey-server", "--save", "", "--appendonly", "no"]
    healthcheck:
      test: ["CMD", "valkey-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  mariadb-data:
```

  既定のパスワードは手元の開発用で、ポートは手元に公開せず同じ compose の中のサービスからだけつなぐ。本番の値は `.env`（git の対象外）で上書きする。`${VAR:?}` のように値を必須にすると、`.env` のない人は `node` サービスも動かせなくなる（compose はファイル全体の変数を先に展開する）ので使わない。

## 使うソフトウェア

版は 2026-12-20 時点。「採用時の最新」としたものは、入れる PR で版を決めて記録する（[規則 01 §6](../../.agents/rules/01-development-workflow.md#6-dependencies-and-licenses)）。

| 用途 | ソフトウェア | 版 | ライセンス | 入れる時期 |
|---|---|---|---|---|
| 実行基盤 | Node.js（公式イメージ `node:26-bookworm-slim`） | 26 LTS（積極サポート 2027-10-27、セキュリティ 2029-04-30 まで） | MIT | M1.5（導入済み） |
| 言語 | TypeScript | 6.0.3（`package-lock.json` で固定） | Apache-2.0 | M1.5（導入済み） |
| テスト | Vitest | 5.1.2（`package-lock.json` で固定） | MIT | M1.5（導入済み） |
| 静的検査 | ESLint（`@eslint/js`、`typescript-eslint`、`eslint-config-prettier`） | ESLint 10.17.0（`package-lock.json` で固定） | MIT | M1.5（導入済み） |
| 整形 | Prettier | 3.10.3（`package-lock.json` で固定） | MIT | M1.5（導入済み） |
| CI | GitHub Actions | ― | 公開リポジトリは無料 | M1（導入済み） |
| クライアントのビルド | Vite | 8.4.5（`package-lock.json` で固定） | MIT | M2（#64 導入済み） |
| 2D 描画 | PixiJS v8 | 8.24.0（`package-lock.json` で固定） | MIT | M2（#64 導入済み） |
| ブラウザの試験 | Playwright（`@playwright/test` と公式イメージ `mcr.microsoft.com/playwright:v1.66.1-noble`） | 1.66.1（`package-lock.json` で固定） | Apache-2.0 | M2（#102 導入済み） |
| サーバ | Node.js 標準の `node:http`（薄い標準構成、TypeScript） | Node.js に同梱 | MIT | M3（#208 導入済み） |
| ログイン（OIDC のクライアント） | `openid-client`（選んだ理由は下の「OIDC のクライアントの候補」） | 導入する PR で固定 | MIT | M3（ログイン） |
| RDB | MariaDB（公式イメージ `mariadb:12.3`） | 12.3 LTS（2026-12-18 時点 12.3.4）。コミュニティサポート 2029-06-12 まで | GPL-2.0（サーバ） | M3（ログインした人の保存・ランキング） |
| RDB の接続 | 候補は `mysql2`（MariaDB 公式の `mariadb` は LGPL-2.1-or-later なので使わない） | 採用する PR で固定 | MIT | M3（MariaDB と同時） |
| 短期のデータ | Valkey（公式イメージ `valkey/valkey:9`） | 9 系（2026-12-18 時点 9.2.2）。9.2 の保守は 2029-11-19 まで | BSD-3-Clause | M3（短期のデータ。ログインと同時） |
| Valkey の接続 | 候補は `redis`（node-redis）【おすすめ】か `ioredis`（下の「DB と Valkey のクライアントの候補」） | 採用する PR で固定 | どちらも MIT | Valkey と同時 |
| コンテナ | Docker Engine と Compose プラグイン、または Docker Desktop | 手元の最新 | Apache-2.0（Docker Engine） | M1（導入済み） |

### OIDC のクライアントの候補

`openid-client` を使う。導入と版の固定は、ログインを入れる PR（[#209](https://github.com/witchcraze/g-iolite/issues/209)）で行い、そのときに保守の状態とライセンスを確かめ直す。[0002 §2](0002-implementation-architecture.md#2-パッケージと依存の向き決定) でいう「承認済み」になるのは、版を固定したその PR から。

選ぶ条件は、広く使われていること、保守が続いていること、ライセンスが依存先も含めて[規則 01 §6](../../.agents/rules/01-development-workflow.md#6-dependencies-and-licenses) の範囲にあること、Google と Microsoft の両方を1つで扱えること。npm の登録情報と各プロジェクトの公式リポジトリを 2026-12-22 に確かめた。

| 候補 | 最新版（公開日） | ライセンス | 依存 | 判断 |
|---|---|---|---|---|
| `openid-client`【採用】 | 6.9.1（2026-11-20） | MIT | `jose`・`oauth4webapi`（どちらも MIT、その先の依存なし） | 2016年から続き、2026年も版が出ている。OpenID Certified（Basic・FAPI の Relying Party）。発行者の設定の読み込みと ID トークンの検査まで持つ |
| `Arctic` | 3.7.0（2025-05-21） | MIT | `@oslojs/*`（MIT） | 使わない。作者が2026年7月に非推奨とし、もう手を入れないとしている |
| `oauth4webapi` | 3.8.9（2026-11-20） | MIT | なし | `openid-client` と同じ作者の低い層の部品。`openid-client` が中で使っているので、直接使うと書く量が増えるだけになる |
| `passport` | 0.7.0（2023-11-27） | MIT | 3つ（提供元ごとの部品が別に要る） | 使わない。提供元ごとに別のパッケージが要り、`passport-google-oauth20` は2019年から版が出ていない |
| `google-auth-library` と `@azure/msal-node` | 11.4.1（2026-12-14）と 7.2.5（2026-12-18） | Apache-2.0 と MIT | それぞれ複数 | 使わない。各社の公式だが、2つの書き方を並べて持つことになる |

- **広さ**：`openid-client` の週の取得数は2千万回を超える（npm の集計を載せる [Socket](https://socket.dev/npm/package/openid-client/overview/6.8.1) と [npm-compare](https://npm-compare.com/openid-client) の表示。数字は2つで違う）。
- **弱み**：`openid-client` と依存先2つは、どれも同じ1人の作者が保守している。保守が止まったときに替えられるよう、使う所は `packages/server` のログインの部分だけに閉じ込める。

### DB と Valkey のクライアントの候補

npm の登録情報と各パッケージの README を 2026-12-22 に確かめた。採用と版の固定は、初めて使う PR で行う。

| 用途 | 候補 | 最新版 | ライセンス | 状態 |
|---|---|---|---|---|
| Valkey | `redis`（node-redis）【おすすめ】 | 6.4.0 | MIT（依存も MIT） | 保守されている |
| Valkey | `ioredis` | 6.2.0 | MIT（依存は MIT と Apache-2.0） | 保守はできる範囲で行うとし、新しいプロジェクトには node-redis をすすめると README に書いてある |
| MariaDB | `mysql2` | 3.27.0 | MIT（依存は MIT と Apache-2.0） | 保守されている |

- 上の設定例のコンテナ（Valkey 9.2.2、MariaDB 12.3.4）に、3つとも Node.js 22 からつなぎ、期限つきの書き込み・取り出して消す操作・JSON の列の読み書きができた。Node.js 26 では採用する PR で確かめる。
- 2つの Valkey 用クライアントの README が対応をうたうのは Redis の版で、Valkey は挙げていない。採用した PR のテストで、使う命令が Valkey で動くことを確かめ続ける。

### 版の決め方

- コンテナイメージの固定粒度は、サポート期間の単位と破壊的変更のリスクで決める（Node.js はメジャー版＋OS バリアント、Valkey はメジャー版、MariaDB は LTS マイナー系列）。Playwright だけは、イメージの中のブラウザと `@playwright/test` の版が同じでないと起動しないので、パッチ版まで固定し、上げるときは `compose.yaml` と `packages/web/package.json`・`packages/server/package.json` を一緒に変える。パッチ版ごとの手動更新は求めず、版を持たない動くタグ（`latest`、`lts`、`stable` 等）を禁止する。
- MariaDB は最新の LTS 系列に固定し、サポート期間内に次の LTS へ上げる。
- Valkey には LTS がない。各マイナー版は最初の公開から3年間バグとセキュリティの修正を受け、メジャーごとの最後のマイナー版だけがセキュリティ修正を5年間受ける。そのためメジャー固定（`valkey/valkey:9`）で同一メジャー内の最新マイナー版に追従し、保守期間内に次のメジャーへ上げる（9.3 が出れば 9.2 のセキュリティ修正は3年で終わる）。
- DB は、それを初めて使うマイルストーンで入れる。そのときにサポート期限を確かめ直し、新しい LTS（Valkey なら新しいメジャーまたはマイナー版）が出ていればそちらにする。
- ライブラリは標準的・デファクトスタンダードなものを優先し、ベストエフォートで最新安定版を追従する（再現性はロックファイルで担保する）。

## ライセンスの方針

- **私たちのコードに組み込むもの**（クライアント・サーバ・ツールに同梱する npm パッケージ）は MIT、BSD、Apache-2.0、ISC、MPL-2.0 に限る。クライアントのコードはすべてのブラウザへ配られるので、GPL・LGPL・AGPL のコードが入るとその条件が配布物にかかる。
- **MPL-2.0** はファイル単位の条件。そのまま使う限り私たちのコードに条件はかからず、MPL のファイルを変えたときはそのファイルを MPL で公開する。
- **別プロセスの GPL サーバ**（MariaDB）は、ネットワーク越しに使う限り私たちのコードのライセンスに影響しない。MariaDB を同梱したイメージを自分たちで作って配ると、ソースを提供する義務が生じるので、公式イメージを使う。LGPL のドライバ（例：LGPL 版コネクタ）は使わず、MIT / Apache-2.0 / BSD / ISC 等の純粋な JS/TS ドライバを選ぶ。
- **避けたもの**：
  - Redis：7.4〜7.x は RSALv2/SSPLv1（オープンソースではない）。Redis 8 で AGPLv3 も選べるようになったが、2024年以降ライセンスが2回変わっている。BSD-3-Clause で Linux Foundation が運営する Valkey にした。
  - MongoDB（SSPL）、HashiCorp の Terraform・Vault（BSL 1.1。必要なら MPL-2.0 の OpenTofu・OpenBao）、MinIO・Grafana（AGPL。監視が要るなら Apache-2.0 の Prometheus）。いずれもいまは不要。
  - Docker Desktop は必須にしない（大きな会社では有料の契約が要る）。Linux では Docker Engine、Windows・Mac では Docker Desktop など、compose が動くものならよい。Podman は確かめていない（rootless では uid の対応づけに追加の設定が要る）。
- **プロジェクト自身**は暫定で MIT（ルートの `LICENSE`）。最終決定のときに Apache-2.0（特許の扱いを明記する）なども比べる。絵や音のライセンスは別に決める。

## 見直し

- 入力の列・リプレイ・ボットの結果は言語に依存しない形式（JSON）にし、決定性テストに使う適合テストデータ（`testdata/conformance/*.json`）を残している。将来ランタイムや実装を差し替える場合も、同じ適合テストで一致を確かめられる。
- LICENSE は、使うソフトウェアがそろった時点で最終決定する。

## 出典（2026-12-18 確認、2026-12-20 更新）

- MariaDB：[endoflife.date/mariadb](https://endoflife.date/mariadb)、[MariaDB の 2026年第3四半期保守リリース](https://mariadb.org/?p=41784)
- Valkey：[Releases and versioning schema](https://valkey.io/topics/releases/)、[endoflife.date/valkey](https://www.endoflife.date/valkey)
- Node.js：[endoflife.date/nodejs](https://endoflife.date/nodejs)
- OIDC のクライアント（2026-12-22 確認）：[openid-client](https://github.com/panva/openid-client)、[oauth4webapi](https://github.com/panva/oauth4webapi)、[jose](https://github.com/panva/jose)、[Arctic](https://github.com/pilcrowonpaper/arctic) と[非推奨の知らせ](https://pilcrowonpaper.com/blog/18)、[passport](https://www.npmjs.com/package/passport)、[google-auth-library](https://www.npmjs.com/package/google-auth-library)、[@azure/msal-node](https://www.npmjs.com/package/@azure/msal-node)
- DB と Valkey のクライアント（2026-12-22 確認）：[redis](https://www.npmjs.com/package/redis)、[ioredis](https://www.npmjs.com/package/ioredis)、[mysql2](https://www.npmjs.com/package/mysql2)、[mariadb](https://www.npmjs.com/package/mariadb)
- Redis のライセンス：[redis.io/legal/licenses](https://redis.io/legal/licenses/)
