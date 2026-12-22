# g-iolite

ブラウザで遊ぶ時間制インクリメンタルゲームの OSS プロジェクトです。シミュの中核・ボット・一括実行・ブラウザクライアント・サーバを TypeScript（npm workspaces）で統一し、ブラウザでは同じ中核を Web Worker で直接動かします。構成と使うソフトウェアは [docs/architecture/0001](docs/architecture/0001-language-and-software.md) にあります。

ゲームの設計は [docs/](docs/README.md) にあります。

開発は AI エージェントと人が Issue と PR を中心に進めます。エージェント向けの規則は [AGENTS.md](AGENTS.md) にあります。

## 動かし方

すべて Docker で動かします。手元に要るのは Docker（Compose プラグインつき）だけです。

```sh
# Linux では最初に一度だけ（コンテナが自分の uid でファイルを書けるようにする。.env がすでにあれば2行を書き足す）
printf 'UID=%s\nGID=%s\n' "$(id -u)" "$(id -g)" > .env

docker compose run --rm node npm ci
docker compose run --rm node npm test
```

コードを変えたら、PR の前に次を通します（CI も同じコマンドを同じコンテナで動かします）。

```sh
docker compose run --rm node npm run format:check
docker compose run --rm node npm run lint
docker compose run --rm node npm run typecheck
docker compose run --rm node npm test
docker compose run --rm e2e
docker compose run --rm db-test
```

`e2e` はブラウザの自動テスト（Playwright）です。画面をビルドし、Playwright の公式イメージに入っている Chromium で開いて、1ランが結果画面まで進むことと、結果が Node.js で動かしたときと一致することを確かめます。手元のブラウザは使いません。初回はイメージ（約1GB）を取得します。1つの準備だけを回すときは、ビルドしたあとに `docker compose run --rm e2e npm run test:e2e -w @g-iolite/web -- -g first_state` のように絞れます。失敗したときの画面は `.cache/playwright/` に残ります。

最後の `db-test` は、サーバの保存（`packages/server/src/store/`）を使い捨ての MariaDB で確かめます。`npm test` には入っていません。

画面なしの実行ツールは `docker compose run --rm node npm run typecheck`（または `npm test`）でビルドしたあと、`docker compose run --rm node npm run sim -- -seed 1` で動き、1ランの結果を JSON の1行で出します。`-inputs <ファイル>` で命令の記録（JSON の配列）を渡せます。`-bot reactive -bot-seed <数>` ならボットが遊び、`-breakdown` を付けると点数・届いた段と灯喰い・破壊した巣・戦利品の獲得と使い道・毎分の命令数の内訳を表で出します。

ボットを多くのシードでまとめて回すときは `batch` を使います。ボットごとの中央値とぶれの表を出し、`-runs` にランごとの結果（JSON Lines）、`-summary` に集計（JSON）を書きます。表には最初の3分に倒れた冒険者の数（`downs <3:00`）も出し、表の下に1:00から1分ごとの、マップにいる敵の数の中央値と p90 を出します（#122）。買い物の数と間隔、報酬のない時間、1分ごとの毎秒の攻撃も出し、目安は[試作仕様 §7.4](docs/design/prototype-spec.md) にあります（#133）。設定は `packages/batch/configs/` のファイルか、`-bots`・`-seed-start`・`-seeds`・`-bot-seed` で渡します。

```sh
docker compose run --rm node npm run sim -- batch \
  -config packages/batch/configs/m1-two-bots.json \
  -runs runs.jsonl -summary summary.json \
  -code-version "$(git describe --always --dirty)"
```

`-judge` を付けると、表のあとに第1段の最初の判定（「守るだけでは負ける」と「判断の差」、Issue #20）を、条件ごとの値・目安・合否で出します。

女神（今の副官）のオン・オフと上手い人役の比べ（Issue #107・#110）は `packages/batch/configs/goddess-loot150.json`・`goddess-loot600.json`・`goddess-loot2400.json` で回します。最初のともしびだけが違い、点は段に応じて重くし（`kill_score_depth_step_percent: 50`【仮】）、敵の出る数も段に応じて増やしています（`spawn_depth_step_percent: 5`【仮】、#111）。どちらも既定ではオフです。シードは探る用の1〜100です。2,000シードで確かめるときは、ファイルの `seed_count` を `2000` に書き換えた写しで回します（`-config` は `-seeds` と一緒に使えません）。

開放前の最初の状態（部隊1つ・1人まで・戦士だけ・灯喰いは守りの固い巣だけ、試作仕様 §4.4、#120・#121・#160）は `packages/batch/configs/first-state.json` で、常に集結・反応型・見習い女神（`apprentice_all`）・今の女神（`goddess_all`）・上手い人役（`skilled_mix`）を回します。値は仮で、数字を出すだけです。部隊が1つのとき、反応型は攻める部隊がないので守るだけになります。開放の段2（部隊の数、#143）は、同じ形の `squads-2.json`・`squads-3.json`・`squads-4.json` で回します。

開放の段ごとに、どの選択肢も上位に入る場面があるか、段が上がると点が伸びるかを並べる点検（Issue #117・#118）は `diversity` で回します。合否は出さず、CI でも回しません。中核を変えたとき、ジョブやアビリティを足したときに手で回します。測り方は [試作仕様 §6.3](docs/design/prototype-spec.md) にあります。

```sh
# 記録と同じ編成・同じシードで回し直し、差を並べる（中核を変えたとき）
docker compose run --rm node npm run sim -- diversity \
  -compare packages/batch/records/diversity.json \
  -code-version "$(git describe --always --dirty)"

# 記録にないジョブ・アビリティの入った編成だけを回し、置き換えの検査をする（要素を足したとき）
docker compose run --rm node npm run sim -- diversity \
  -added packages/batch/records/diversity.json \
  -code-version "$(git describe --always --dirty)"

# 点検を全部回して記録を書き換える（理由を PR に書く）
docker compose run --rm node npm run sim -- diversity \
  -config packages/batch/configs/diversity.json \
  -record packages/batch/records/diversity.json \
  -code-version "$(git describe --always --dirty)"
```

開放の段ごとの点検は、段ごとに分けた設定と記録で回します。段1（#133）は `packages/batch/configs/diversity-step-1.json` と `packages/batch/records/diversity-step-1.json` で、660ラン、1分以内です。

`-compare` と `-added` は記録の中に残した設定で回し、`-out <ファイル>` で結果を JSON にも書きます。設定ファイルを変えたときは、点検を全部回して記録を書き換えます。コードの規則の版か調整値の既定が記録のときと違えば出力に出ますが、設定ファイルと記録の設定との違いは出ません。走る前にラン数と見込みの時間を出し、設定の `budget_minutes` を超えるなら始めません。見込みは `run_ms`（1ランの時間）と並列の数（`-workers`、省略時はコア数）で決まります。

第1段の全7条件の判定（固定手順の探索、暗記テスト、全ボットの攻守メトリクスを含む、Issue #22）は `search` と `stage1` で回します。

```sh
# 1. 訓練シードで固定手順（編成＋手順）を探索して保存する
docker compose run --rm node npm run sim -- search \
  -train-seed-start 100001 -train-seeds 10 -search-seed 1 -budget 1000 -out fixed.json

# 2. テストシード（1〜2,000）で全7条件と攻守メトリクスを判定する
docker compose run --rm node npm run sim -- stage1 \
  -config packages/batch/configs/m1-stage1.json -search-in fixed.json \
  -memo-seed-start 200001 -memo-seeds 20 \
  -code-version "$(git describe --always --dirty)"
```

### ブラウザ版（試作クライアント）

`packages/web` を Vite 開発サーバまたは静的プレビューで起動し、手元のブラウザで開きます。通常のプレイではランごとに新しいシードで始まり、画面にはシードを表示しません。

```sh
# 開発サーバ（http://localhost:5173）
docker compose up web

# 静的ファイルのビルドとプレビュー配信（http://localhost:4173）
docker compose up web-preview

# ゲームの配信と API を1つにまとめたサーバ（http://localhost:8080。動いているかは /api/health）。
# MariaDB も一緒に起きる。手元以外で動かすときは、先に .env で MARIADB_PASSWORD と MARIADB_ROOT_PASSWORD を決める
docker compose up server

# 静的ファイルだけをビルド（出力先：packages/web/dist/app）
docker compose run --rm node npm run build:web
```

#### 操作方法

- **部隊の選択**：画面下の部隊ボタン、またはキー `1`〜`4`
- **部隊の強さ**：部隊ボタンに、強化の段階（`Lv`）、攻撃と最大体力の合計を出す。強化を買うと、人が買っても女神が買っても上がる
- **移動モードの切替**：`戦闘あり移動`（キー `M`）／`戦闘なし移動`（キー `R`）
- **移動命令**：マップ上をクリックして選択中の部隊の行き先を指定（キー `G` で出張所へ集結）
- **スマホの縦向き**：操作はタップで同じ。パネルは地図に重ならず上下に並び、撃破数などの細かい数字・凡例・`新しいラン` は `詳細` ボタンで出す。ログは出ない
- **地形**：マップの灰色は通れない所、暗い黄土色は遅くなる所。赤い線は、開いている闇だまりから出張所まで敵が歩く道筋（遠回りする敵はこの線を通らない）
- **強化ツリー**：`強化ツリー (U)` ボタンまたはキー `U` で開閉し、増員・強化・転職・その場の復活を購入
- **女神（副官）の切替**：各部隊の `女神: ON/OFF` ボタンまたはキー `A` で選択中の部隊の女神をオン・オフ、`全女神 ON/OFF` ボタンまたは `Shift+A` で全部隊をまとめて切替。女神がオンの部隊は女神が自動で動かし、人の移動・買い物操作はロックされる（手動で操作したいときはその部隊の女神をオフにする）。ラン終了後の結果画面では、人と女神の手数を分けて確認できる
- **ログ表示**：左下のログパネルで `ERROR` / `WARN` / `INFO` ごとに表示・非表示を切り替え可能

#### テスト用の URL パラメータ

テストや再現確認でシードや準備を固定したいときは、URL クエリで指定できます。

- `?seed=<非負整数>`：指定したシードでランを開始・再実行する（省略時はランごとに新しいシードを生成）
- `&setup=<名前>`：準備を指定する（省略時と、知らない名前のときは `default`）。名前と中身は `packages/session/src/presets.ts` の表にあり、表に足せばそのまま指定できる。今ある名前は次のとおり
  - `default`：標準（ジョブとアビリティを全部開放）
  - `first_play`：初回の状態（戦士と弓使いだけ・アビリティなし。M1 の測り方のためのもの、試作仕様 §5.2.6）
  - `first_state`：開放前の最初の状態（部隊1つ・1人まで・戦士だけ、値は仮、試作仕様 §4.4）
  - `squads_2`・`squads_3`・`squads_4`：開放の段2。最初の状態の部隊を2〜4つに増やしたもの（名前と値は仮、#143）

## ライセンス

暫定で [MIT](LICENSE) です。使うソフトウェアがそろった時点で最終決定します。
