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

画面の合否は撮影した画像で決めません（#347）。戦士や敵の形・色・大きさ、部隊の表示と行き先、戦闘演出の出現・進み方・消失、地面の描画データ、灯喰いの表示位置は、固定シード・View・ティックと描画時刻から確かめます。Playwright はビルドした画面の実際の PixiJS 描画オブジェクト、テクスチャを作る指示と地面への描画入力を調べ、地図操作では実際の画面から Worker への命令を調べます。連打の抑止は実ボタン・ポインター入力の時刻を固定して499ms／500msを、速度は Worker の固定時計で進むティック数を確かめます。成功時の画像撮影・画素数による合否はありません（失敗時の撮影は診断用です）。

描画と入力の検査だけを反復するときは、画面をビルドしたあとに次を実行します。固定ティックの見本や配色の期待値を変えるときは、その仕様・描画への意図的な変更と、前後で何が変わったかを PR に書きます。単にテストを通すために時刻・値・判定を緩めません。

```sh
docker compose run --rm node npm run build:web
docker compose run --rm e2e npm run test:e2e -w @g-iolite/web -- combat.e2e.ts terrain.e2e.ts news.e2e.ts map.e2e.ts speed.e2e.ts --repeat-each=3
docker compose run --rm e2e npm run test:e2e -w @g-iolite/web -- formation.e2e.ts -g 'second press is blocked' --repeat-each=3
```

**任意の外観確認（実GPU）:** 普通の CI とは別に、`docker compose up web-preview` で画面を出し、ハードウェアアクセラレーションが有効な手元のブラウザ（既定 `http://127.0.0.1:4173`）で確認します。

- `/?mode=debug&seed=1&setup=first_state&debug`：初期の青い戦士・部隊の輪・出張所、地形の区別とその暗さを確認。命令なしなら戦士は16.8秒で倒れるので、その後はダウン時の表示になる。
- `/?mode=debug&seed=1&setup=default&debug`：女神をオンにして戦闘を進め、敵と職の見分け、数字や斬撃・矢・魔法、重なりや消え方を確認する（`Shift+A` で女神、`f` で速度を切り替えられる）。
- 横長の画面と幅360px／780×360px程度の画面でも、部隊と予告、ニュース・操作欄との重なり、地図を動かしたあとの見やすさを確認する。

非撮影テストは描画する内容と配置・入力の正しさを検証しますが、GPU／ドライバ固有のシェーダー、テクスチャ欠損、色の合成、アンチエイリアス、実際の文字の読みやすさまでは保証しません。必要ならこの任意確認で画像を撮って比較します。通常 CI の合否には使いません。

最後の `db-test` は、サーバの保存（`packages/server/src/store/` と `shortTerm/`）を使い捨ての MariaDB と Valkey で確かめます。`npm test` には入っていません。

画面なしの実行ツールは `docker compose run --rm node npm run typecheck`（または `npm test`）でビルドしたあと、`docker compose run --rm node npm run sim -- -seed 1` で動き、1ランの結果を JSON の1行で出します。`-inputs <ファイル>` で命令の記録（JSON の配列）を渡せます。`-bot reactive -bot-seed <数>` ならボットが遊び、`-breakdown` を付けると点数・届いた段と灯喰い・破壊した巣・戦利品の獲得と使い道・毎分の命令数の内訳を表で出します。

ボットを多くのシードでまとめて回すときは `batch` を使います。ボットごとの中央値とぶれの表を出し、`-runs` にランごとの結果（JSON Lines）、`-summary` に集計（JSON）を書きます。表には最初の3分に倒れた冒険者の数（`downs <3:00`）も出し、表の下に1:00から1分ごとの、マップにいる敵の数の中央値と p90 を出します（#122）。買い物の数と間隔、報酬のない時間、1分ごとの毎秒の攻撃も出し、目安は[試作仕様 §7.4](docs/design/prototype-spec.md) にあります（#133）。設定は `packages/batch/configs/` のファイルか、`-bots`・`-seed-start`・`-seeds`・`-bot-seed` で渡します。

```sh
docker compose run --rm node npm run sim -- batch \
  -config packages/batch/configs/m1-two-bots.json \
  -runs runs.jsonl -summary summary.json \
  -code-version "$(git describe --always --dirty)"
```

バランス検証の最新の比較結果は、目的ごとの [計測記録（packages/batch/records/）](packages/batch/records/README.md) に、測定時のコード・規則・準備・bot・seed・再現コマンドと一緒に残します。同じ目的は同じファイルを更新し、仕様や受入条件は Issue・仕様書を参照します。

バランスの継続観察には既存の生出力 `-runs` を `sim balance -runs <基準JSONL> -reference <bot> [-against <比較JSONL>] [-out <JSON>]` で比較できます（元の batch に完全な commit SHA の `-code-version` が必要）。点・長さ・到達・報酬空白・手数などの分布、同seedの戦略差、代表seedを読みやすく出します。体験の評価と採否は自動化せず、[体験から始めるバランス調整](docs/design/balance-review.md) の手順で実際の試遊・個別診断と合わせて行います。

`-judge` を付けると、表のあとに第1段の最初の判定（「守るだけでは負ける」と「判断の差」、Issue #20）を、条件ごとの値・目安・合否で出します。

女神（今の副官）のオン・オフと上手い人役の比べ（Issue #107・#110）は `packages/batch/configs/goddess-loot150.json`・`goddess-loot600.json`・`goddess-loot2400.json` で回します。最初のともしびだけが違い、点は段に応じて重くし（`kill_score_depth_step_percent: 50`【仮】）、敵の出る数も段に応じて増やしています（`spawn_depth_step_percent: 5`【仮】、#111）。どちらも既定ではオフです。シードは探る用の1〜100です。2,000シードで確かめるときは、ファイルの `seed_count` を `2000` に書き換えた写しで回します（`-config` は `-seeds` と一緒に使えません）。

新しい独立した4部隊の人役 `skilled_human`（#112）は、女神の判断を使わずに攻守の部隊を選び、全体の買い物を決めます。従来の `skilled_mix` と既定の女神、反応だけを1〜2秒にした女神との比較は、同じ #110 の3設定を使って次のコマンドで再現できます（第1引数はシード数、第2引数は並列数、第3引数は新規出力先。開発時は100、最終確認は2000）。各シードの結果と、点の中央値・新しい人役を上回る割合・15分残った割合を出します。

```sh
docker compose run --rm node npm run typecheck
docker compose run --rm node node scripts/compare-skilled.ts 2000 4 .cache/skilled-2000
```

開放前の最初の状態（部隊1つ・1人まで・戦士だけ・灯喰いは守りの固い巣だけ、試作仕様 §4.4、#120・#121・#160）は `packages/batch/configs/first-state.json` で、常に集結・反応型・見習い女神（`apprentice_all`）・今の女神（`goddess_all`）・上手い人役（`skilled_mix`）を回します。値は仮で、数字を出すだけです。部隊が1つのとき、反応型は攻める部隊がないので守るだけになります。開放の段2（部隊の数、#143）は、同じ形の `squads-2.json`・`squads-3.json`・`squads-4.json` で回します。段3の部隊の人数（#144）は `members-2.json`〜`members-5.json`、最初のともしびと毎秒の収入（#145）は `start-loot-up-1.json`・`income-up-1.json`・`start-loot-up-2.json`・`income-up-2.json` です。

開放がどのペースで開くか（#135）は `pace` で出します。最初の状態から、値段の安い順に項目を1つずつ開けた準備をボットが遊び、星章がたまりしだい次を開けながらランを重ねて、項目ごとの「開くまでのラン数と分」、準備ごとのランの長さと1分あたりの星章、1・2・3…ラン目の長さを並べます。合否は出しません。設定の既定は `packages/batch/configs/pace.json` で、上手い人役と見習い女神をシード1〜100と101〜200で回し、4,800ラン、4並列で5分ほどです。`-config` で別の設定を渡せ、`-out <ファイル>` で JSON にも書きます。準備と値段は開放チャート（`packages/core/src/meta/chart.ts`）から取るので、中核や値を変える前と後で回して比べられます。

```sh
docker compose run --rm node npm run sim -- pace \
  -out pace.json -code-version "$(git describe --always --dirty)"
```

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

開放の段ごとの点検は、段ごとに分けた設定と記録で回します。段1（#133）は `packages/batch/configs/diversity-step-1.json` と `packages/batch/records/diversity-step-1.json` で、660ラン、1分以内です。段2（#134）は `diversity-step-2.json` という名前で同じ2つの場所にあり、4,400ラン、4並列で1分ほどです。段3（#135）は `diversity-step-3.json` で、9,900ラン、4並列で10分ほどです。

前に出て道を押さえるのと、出張所で守るのと、どちらが得かは `packages/batch/configs/diversity-roads.json` で比べます（#304）。部隊3つと4つの準備で `hold_roads` と `gather_mix` をシード1〜50と101〜150で回し、404ラン、4並列で1分以内です。記録は置きません。

`-compare` と `-added` は記録の中に残した設定で回し、`-out <ファイル>` で結果を JSON にも書きます。設定ファイルを変えたときは、点検を全部回して記録を書き換えます。コードの規則の版か調整値の既定が記録のときと違えば出力に出ますが、設定ファイルと記録の設定との違いは出ません。走る前にラン数と見込みの時間を出し、設定の `budget_minutes` を超えるなら始めません。見込みは `run_ms`（1ランの時間）と並列の数（`-workers`、省略時はコア数）で決まります。

第1段の全6条件の判定（固定手順の探索、暗記テスト、全ボットの攻守メトリクスを含む、Issue #22）は `search` と `stage1` で回します。

```sh
# 1. 訓練シードで固定手順（編成＋手順）を探索して保存する
docker compose run --rm node npm run sim -- search \
  -train-seed-start 100001 -train-seeds 10 -search-seed 1 -budget 1000 -out fixed.json

# 2. テストシード（1〜2,000）で全6条件と攻守メトリクスを判定する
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
# MariaDB と Valkey も一緒に起きる。手元以外で動かすときは、先に .env で MARIADB_PASSWORD と MARIADB_ROOT_PASSWORD を決める
docker compose up server

# 静的ファイルだけをビルド（出力先：packages/web/dist/app）
docker compose run --rm node npm run build:web
```

#### デバッグモードですぐ試遊する

開発サーバまたはプレビューを起動したら、通常の編成画面で「デバッグモードへ」を選ぶか、開いているゲームのURL末尾に `?mode=debug` を付けます。たとえば `docker compose up web-preview` の場合は次のURLです。

- [デバッグ設定画面](http://localhost:4173/?mode=debug)：準備・シード・詳細表示を選んで開始。
- [敵拠点別の構成・相性女神](http://localhost:4173/?mode=debug&setup=nest_composition_trial)：群れ・強敵・速敵の構成、出現予告と派遣先の判断を試す。
- [複数アビリティ枠](http://localhost:4173/?mode=debug&setup=ability_slots_trial)：1〜3枠の固定装備を試す。
- [遠距離の新敵](http://localhost:4173/?mode=debug&setup=ranged_enemy_trial)：新種確認用の進行早送り準備。通常のバランス値ではない。
- [8部隊の順次出撃](http://localhost:4173/?mode=debug&setup=squads_8_trial)：4職×2、空枠を順番に出撃させて複数方面や操作を試す。通常の開放上限は4部隊のまま。

開発サーバならポートを `5173`、API付きサーバなら `8080` に読み替えてください。`&seed=1` で同じシードを、`&debug` で詳細表示を指定できます。デバッグランは通常のMP・編成・保存に影響しません。全準備とパラメータの詳細は[テスト用の URL パラメータ](#テスト用の-url-パラメータ)を参照してください。

試遊が終わったら結果画面の「リプレイ保存」からJSONを保存できます（通常の結果画面にはありません）。ダウンロードした `g-iolite-replay.json` をリポジトリの作業ディレクトリに置き、同じ規則版のコードで画面なしに再実行できます。プロフィールや認証情報はファイルに含まれません。

```sh
docker compose run --rm node npm run typecheck
docker compose run --rm node npm run sim -- replay -input g-iolite-replay.json -breakdown
```

`-breakdown` を省くと照合と再実行結果をJSONで返します。`match` は全命令の消費・結果ハッシュとチェックポイントの一致、`mismatch` は同版での不一致、`unverified` は規則版または形式版が異なるため再実行できないことを示します。不正なファイルも未検証としてエラーにします。照合に成功した場合のみ終了コードが0になります。デバッグ記録の由来は、通常の報酬やランキング資格の証明にはなりません。

#### ログインの設定（任意）

設定しなければ画面にログインは出ず、全員がゲストとして今までどおり遊べます。使うには、自分で提供元にアプリを登録し、もらった値を `.env`（git の対象外）に書いて `server` を起こし直します。片方の提供元だけでも動きます。

1. **登録する**（画面の名前は変わることがあるので、公式の手順に従う）
   - Google：[OpenID Connect の手順](https://developers.google.com/identity/openid-connect/openid-connect)で、種類が「ウェブ アプリケーション」の OAuth クライアントを作る
   - Microsoft：[アプリの登録の手順](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)で、アカウントの種類を「個人用 Microsoft アカウントのみ」、プラットフォームを「Web」にして登録し、クライアント シークレットを作る。公開したあとに登録を作り直すと、同じ人を見分けられなくなる
2. **戻り先（リダイレクト URI）を登録する**：`<PUBLIC_URL>/api/login/google/callback` と `<PUBLIC_URL>/api/login/microsoft/callback`。手元なら `http://localhost:8080/api/login/google/callback` など
3. **`.env` に書く**

```sh
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
MICROSOFT_CLIENT_ID=...
MICROSOFT_CLIENT_SECRET=...
# 遊ぶ人が開くアドレス。手元の http://localhost:8080 なら要らない。ほかは https だけ
PUBLIC_URL=https://game.example
# サーバの前に置いた中継（リバースプロキシ）の数。なければ書かない
TRUSTED_PROXIES=1
```

ログインの開始は、同じ IP アドレスから10分に30回までです。中継を置いたのに `TRUSTED_PROXIES` を書かないと、全員が1つのアドレスに見え、合わせて30回になります。中継は、接続してきた相手のアドレスを `X-Forwarded-For` の後ろに足すように設定してください（[0002 §9.4](docs/architecture/0002-implementation-architecture.md#94-保存するデータの分け方m345)）。

ゲームは `PUBLIC_URL` と同じアドレスで開きます（`localhost` のかわりに `127.0.0.1` で開くと、ログインが完了しません）。本物の提供元とのやりとりは自動のテストでは確かめていないので、登録したら一度ログインとログアウトを試してください。公開の前には、年齢の確かめ方と個人の情報の扱いについて法律の確認が要ります（[0002 §9.3](docs/architecture/0002-implementation-architecture.md#93-ログインm344) の L4、[§9.4](docs/architecture/0002-implementation-architecture.md#94-保存するデータの分け方m345)）。

#### 操作方法

- **編成画面**：ページを開くと出る。初めては部隊1つ・1人の状態から始まる。ランが終わると点に応じてMPが増え（何で入ったかは結果画面に出る）、結果画面の `編成画面へ` で戻って、開放チャートの項目をMPで開けると次のランから使える。今は段2〜段5の実装済み項目が対象で、2つ目のアビリティ枠・職やアビリティの強化・女神の階級はまだ開けられない。開放チャートは幹（部隊の数・1部隊の人数）と枝（初期TP・毎秒のTP収入・職・アビリティ）に分かれて並び、前提を満たしてMPが足りる項目をその場で開けられる。編成では部隊ごとに開いた職と初期女神アイオライトのオン・オフを選べる。開いたアビリティはどの職にも1つまで付けられ、同じ職の部隊は同じアビリティを使う。外すときは「なし」を選ぶ。選んだ編成は次のランやページを開き直したあとも残る。従来の4職・12アビリティを全部開いた状態で試すには `?mode=debug&setup=default` を付けて開く（下の「テスト用の URL パラメータ」）
- **資源の表記**：ラン内の灯火（TP）は出撃・増員・強化・その場の復活に使い持ち越さない。ラン結果で得るメガミックポイント（MP）は編成画面の恒久開放に使う。HUD・購入・開放・結果の通常表示は TP／MP。編成画面・操作メニュー・結果内訳で正式名称と用途を確認できる（#365）。保存キー `stars`、識別子 `loot` は従来どおり
- **画面の並び**：地図をブラウザの表示領域いっぱいに出し、上に知らせ（TP・夜の深さ・経過時間と、灯喰いの出現予告・出張所の耐久が残り30%以下になったとき・操作できなかった理由など）、下に操作（部隊・買い物・女神・速さ・全体表示・メニュー）を重ねる。上の知らせにクリックやタップをしても下の地図に届く。小さい画面では下の操作を折り返して表示する。ボタンは絵・数字・略称を中心に、マウスを乗せるか指で長押しすると、何のボタンかと今の中身が文字で出る（長押しでは押したことにならない）
- **部隊の選択**：部隊ボタン、またはキー `1`〜`4`。通常のランは部隊1の1人から開始する。未出撃の準備枠のうち次の出撃先を点線で示し、手動で出撃できてTPが足りると黄色く光る
- **部隊の強さ**：部隊ボタンに、強化の段階（`Lv`）と2人以上なら人数を出す。攻撃と最大体力の合計は、ボタンの説明に出る。強化を買うと、人が買っても女神が買っても上がる。全員が倒れている部隊は赤くなる
- **移動命令**：マップ上をクリックまたはタップして選択中の出撃済み部隊の行き先を指定（キー `G` で出張所へ集結）。途中で敵が射程に入れば止まって戦う。命令は離したときに出る
- **マップの移動と拡大縮小**：ドラッグで動かし、マウスホイール（スマホは2本指）で拡大縮小する。動かしたときは命令は出ない。何もしなければ、始めは出張所のまわりの闇だまりが収まる範囲を映し、闇だまりが遠くに出るようになるたびに引いて、最後は使う範囲の全体（縦長の画面では闇だまりが収まる所まで）を映す。予告の出た灯喰いが収まらないときも、それが収まるまで引く。上の知らせと下の操作に隠れる所は除いて合わせる。使う範囲の外は、端へ行くほど暗い。自分で動かしたあとは変わらず、`全体表示` のボタンで元に戻る
- **マップの絵**：家は出張所（下の帯が耐久）、紫の穴は闇だまり、赤い光は次に敵が出る所。灰色は通れない所、暗い黄土色は遅くなる所。人と敵の絵は、触れ合う近さがいちばん短い射程と同じになる大きさで描く（小さすぎて見分けられない画面では、それより大きくする）。薄い赤い線は、開いている闇だまりから出張所まで敵が歩く道筋（遠回りする敵はこの線を通らない）
- **戦闘の見え方**：攻撃する側が踏み込んだり反動で動いたりし、近接は斬撃、遠距離は矢、範囲攻撃は広がる光で描く。被弾は光やダメージの数字で示す。倒れた場所に輪が広がり、倒された敵の絵は傾きながら消える。これは表示の演出で、実際の攻撃の位置・ダメージ・撃破の判定は変わらない
- **早送り**：速さのボタンまたはキー `F` を押すたびに 1倍 → 2倍 → 4倍 → 1倍 と変わる。ページを開き直すまで次のランにも続く。進む速さだけが変わり、同じ命令なら結果は同じ
- **強化ツリー**：未出撃の部隊には「出撃」、出撃済みの部隊には同じボタンで「増員」。出撃は準備順で次の枠に1人だけ置き、費用は既存の増員と同じ計算。出撃済みなら強化・その場の復活も購入できる。TPが足りて買えるものは光る。全滅しても出撃済みの枠を維持する（#388）
- **女神（副官）の切替**：アイオライトのボタンまたはキー `A` で選択中の部隊の女神をオン・オフ、メニューの `アイオライト 全部隊 ON/OFF` または `Shift+A` で全部隊をまとめて切替。旧来の全開放などのテスト用準備では未命名の「女神」・「全女神」と表示する。女神がオンの部隊は女神が出撃も含めて自動で操作し、人の移動・買い物操作はロックされる（手動で操作したいときはその部隊の女神をオフにする）。ラン終了後の結果画面では、人と女神の手数を分けて確認できる
- **セーブデータ**：進み具合（開けた項目・MP・最後の編成）は、ログインしなくてもこのブラウザに残る。編成画面と結果画面の `セーブデータ` で、文字列としてコピーしたり、別の文字列を読み込んだりできる
- **メニュー**：女神の全部隊一括切替・`新しいラン`・ログイン（使えるとき）・地面の色の説明

#### テスト用の URL パラメータ

テストや再現確認でシードや準備を固定したいときは、URL クエリで指定できます。指定したランは、編成画面を出さずにすぐ始まり、セーブデータを使わず、書き換えもしません。URL の `setup` は次の一覧にある名前付きの準備を指定するものです。編成画面で自由に選んだ職・アビリティ・女神の初期設定を URL に書き出す機能ではありません。

通常プレイが既定です。編成画面の「ランを始める」は従来どおり1回で開始します。「デバッグモードへ」を選ぶと試遊専用の設定画面が開き、名前付き準備・任意のシード・詳細表示を選べます。直接URLで開くなら `?mode=debug` だけで設定画面、次のパラメータを組み合わせた場合はすぐに試遊を開始します。通常プレイではこれらのパラメータを指定しても無視します。

デバッグの画面には「デバッグ・MPなし」と表示し、通常プロフィールを読み書きせず、恒久開放・編成保存・セーブの出し入れ・ログイン・MP獲得もありません。ラン中のメニューまたは結果から試遊の設定や通常プレイに戻れます。モード変更では旧ランを終えて新しいページを開き、リロードはURLのモードを保ちます。

- `&seed=<非負整数>`：指定したシードでランを開始・再実行する（省略時はランごとに新しいシードを生成）
- `&setup=<名前>`：準備を指定する（省略時と、知らない名前のときは `default`）。名前と中身は `packages/session/src/presets.ts` の表にあり、表に足せばそのまま指定できる。今ある名前は次のとおり
  - `default`：標準（従来の4職と12アビリティを開放。過去の比較用準備を維持）
  - `jobs_bronze`・`jobs_silver`・`jobs_gold`：#52 の12職の仮性能を試す準備。4部隊・TP600・装備アビリティなしで、各階級の戦士系と弓系が部隊1に1人ずつ、部隊2〜4は空の準備枠として始まる（土台の条件は #390、出撃の規則は現行）。各部隊を順番に出撃させ、同階級の4職を操作できる。試遊名と上位職の値は仮のまま。通常のMP開放は別経路で、#173 では同系統の基本職→上位職（2,400 MP）→超上位職（4,800 MP）を順に購入し、編成で購入済み職を選ぶ（戦士は初期開放）。通常の能力装備は1枠。#450 からシルバー・ゴールド職は職の購入と同時に必殺技も開き、選んだ部隊で使用可能（追加MP購入なし）。複数枠などのデバッグ特例は入らない。価格・技性能は正式バランス未評価。
  - `stage4_bronze`・`stage4_silver`・`stage4_gold`：購入条件を満たした同階級4系統の通常編成から作る段4の代表準備。4部隊・各3人まで・TP600・毎秒TP5、部隊1に1人、部隊2〜4は未出撃、能力装備なし。旧 `jobs_*` の混成初期配置とは別。#450 後も段4最低点検時の技なし対照を維持する。実際の通常プロフィールは選んだ上位職の技を使用する。
  - `jobs_silver_ultimate`・`jobs_gold_ultimate`：#156 の必殺技中核試遊。各階級の技なし準備と同戦力・TP600、技の許可だけを追加。明示debugのSession命令 `{ type: "ultimate", squad: N }` で使える（初出撃から60秒の共通CD【仮】、実位置に有効対象があるときのみ）。選択部隊の必殺技ボタン1タップで発動できる（残CD・不可理由を表示、担当女神ON中は操作不可）。対象に職系統・階級別の簡素な演出が出て、結果内訳とリプレイに発動を記録する（#157）。従来の女神判断はそのままなので、この準備での技は手動発動用。この任意試遊準備を通常プレイへ流用することはできない。通常で技を使う場合は購入済み職を編成し、通常の準備生成経路から始める。
  - `jobs_silver_ultimate_goddess`・`jobs_gold_ultimate_goddess`：#158 の女神判断試遊。上の技あり準備と同じ戦力・設定で、担当女神をONにすると公開された実効量・対象数・待ち時間から必殺技を判断する（手数・購入・移動との競合を考慮）。例：`/?mode=debug&setup=jobs_silver_ultimate_goddess&seed=1` で開始し、メニューの「全女神 ON」または部隊の担当ON。手動準備の旧名・結果、通常プロフィールは不変。通常ランのアイオライトも #450 で同じ状況型判断（自身の反応下限3秒）を使用し、担当ONの上位職部隊の技を共有手数の残りで発動する。
  - `squads_8_trial`：#433 の技術試遊。基本4職×2の8枠、TP600、装備アビリティなし、部隊1に2人。順番にTPで出撃し、数字付きの部隊ボタン（狭画面では横スクロール）、キー1〜8、部隊別女神ON/OFFを使う。総人数上限40・共通命令枠は従来どおり。12〜20枠は内部の技術検証であり正式開放は未採用。
  - `ability_slots_trial`：#184 の固定装備試遊。戦士1枠・レンジャー2枠・アークメイジ／セイント3枠（名称・上限とも試遊候補）。デバッグ起動画面で装備名を確認できる。通常の編成・MP開放は従来の1枠のまま。
  - `nest_composition_trial`：闇だまり別の「群れ・強敵・速敵」の出現構成を試す仮の準備（#413、試作仕様 §3.4）。戦力は `jobs_bronze` と同じ。深さと攻略に応じて混合率が上がる試遊で、旧 Strong エスカレーションは重ねない。地図の三つの形と読み取り専用の短い説明で、現在の構成傾向と直近の決定済み予定（普通/強敵/速敵の頭数・1体あたり重み）を別々に表示する（#414）。試遊の準備画面ではこの準備では詳細デバッグ表示を既定OFFとし、必要なら従来どおり明示的にONにできる。女神は同じ公開情報で相性を小さく判断する（#415）。通常MP・保存・既存の準備やランには適用しない。
  - `ranged_enemy_trial`：進行早送り・新種確認（#416）。基本4職の試遊で巣/深さ・敵の成長などをデバッグ用に変更し、遠距離の強敵が少数から増える段階を短時間で確認する。射程170の候補は通常準備に出ず、MP・保存なし。通常のバランス値ではない。
  - `first_play`：初回の状態（戦士と弓使いだけ・アビリティなし。M1 の測り方のためのもの、試作仕様 §5.2.6）
  - `first_state`：開放前の最初の状態（部隊1つ・1人まで・戦士だけ、値は仮、試作仕様 §4.4）
  - `squads_2`・`squads_3`・`squads_4`：開放の段2。最初の状態の部隊を2〜4つに増やし、最初のともしびを変えたもの（名前と値は仮、#143、#134）
  - `members_2`・`members_3`・`members_4`・`members_5`：開放の段3。部隊4つで、1部隊の人数の上限を2〜5人に増やし、灯喰いの型を3つにそろえたもの（名前と値は仮、#144）
  - `start_loot_up_1`・`income_up_1`・`start_loot_up_2`・`income_up_2`：開放の段3で、最初のともしびか毎秒の収入の、その項目までを値段の順に全部開けた状態（名前と値は仮、#145、試作仕様 §4.4）

デバッグモードで `&debug` を付けると、細かい数字（撃破数・手数・fps など）、敵の出現予告の一覧、ログ、くっきりした敵の道筋が出ます。詳細な出現予告とログは1つのデバッグパネルにまとまり、パネルにマウスを乗せると透けて後ろの地図を見られます。詳細表示は `&debug` を指定したデバッグランだけに出ます。

## ライセンス

暫定で [MIT](LICENSE) です。使うソフトウェアがそろった時点で最終決定します。
