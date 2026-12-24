# 最新測定の記録

バランスの検証結果は、目的ごとに最新の1ファイルを `packages/batch/records/measure-<purpose>.json` に置く（例：[最初の状態のボット比較](measure-first-state-bots.json)）。目的が同じなら新しい名前や日付付きのファイルを増やさずに更新する。過去の測定は Git 履歴（`git log -- packages/batch/records/measure-<purpose>.json`）で見る。判断の理由と受入条件は Issue・[試作仕様](../../../docs/design/prototype-spec.md) に残し、Issue には測定結果の要点と記録への参照を残す。この記録は仕様の正本でも、Issue の進捗台帳でもない。

既存の `diversity*.json` は `sim diversity -compare/-added/-record` 用の固有形式を使い続ける（[試作仕様 §6.3](../../../docs/design/prototype-spec.md#63-組み合わせが増えても検証を有限にする)）。この測定形式への全件移行は不要。通常の CI で毎回すべての測定を回すものでもない。

## 形式（measurement_format: 1）

| 項目 | 内容 |
| --- | --- |
| `measurement_format` | 1（この記録の形式。ゲームの規則版とは別） |
| `purpose`, `measured_at` | 測る目的、実測の日時（UTC）。各条件の日時が異なるときは各 case にも実測日時を記録 |
| `sources` | 測ったコードを名前で参照する表。各 source に `kind`（測定時の `main` または `experiment`）、完全な commit SHA、tree SHA、`rules`（RULES_VERSION）、必要に応じた `tables`（要素表ハッシュ）、`input_objects`（影響する入力の Git object SHA。core、bots、測定コード、設定、lockfile 等）、実際の runtime。試作コードは基準と候補を別 source とし、差分も再取得できるようにする |
| `cases` | 条件・シード組ごとの比較。各 case に名前、`role`（`baseline` または `candidate`）、`source`（上のキー）、実効 `config`（準備、調整値、bot の種類・設定、ラン seed の範囲/リストと bot seed）、`sample_count`（全ラン数） |
| 各 case の `reproduction`, `metrics` | 実行コマンド、指標ごとの集計とサンプル数。既存の batch の JSON を利用できる。通常の集計にない指標も追加できるが、単位、集計方法、対象母集団を明記。必要なら `summary_sha256`（未加工の出力のハッシュ）や再現用の証跡参照も記録 |
| `metric_notes`, `conclusion`, `limitations` | 指標の定義・単位・集計方法、人が読む比較・結論、前提と未検証項目（合否未判定や再検証が必要な範囲も含む） |

- 同一コードで調整値だけを変える場合も、その条件を `candidate` として基準条件と区別し、同じ source を参照する。コード自体が候補なら `experiment` の source を参照する。本番の実測と混同しない。候補の commit や再適用可能な差分が失われる場合、その証拠は再現可能と扱えない。
- 基準と候補は同一ファイルに置き、比較に必要な条件（変更した項目以外の準備、bot、seed、bot seed、指標）を揃える。異なるシード組や条件の集計を混ぜない。探索と確認を分ける検証はその区別も残す。集計の母集団が全ランでない場合は、その指標の件数も残す（例：陥落時刻は実際に陥落したランのみ）。
- 記録するのは判断に用いた集計と再現に必要な入力。ラン別 JSONL、巨大な探索ログ、録画、一時生成物は `.cache/` など Git 管理外へ出す。独自の計算や設定が必要なら、再取得／再実行できるコード・設定・差分を参照する（一時フォルダのパスだけでは不十分）。

## 保存・更新・再実行

1. 測るコードの commit/tree と、実際に使う規則・準備・bot・seed を確定する。未保存の変更や古いビルドを基準の測定と呼ばない。新しい checkout なら通常の依存導入とビルドを行う。設定は既存の `packages/batch/configs/` を使うか、実効設定を記録する。
2. 既存の batch CLI の `-summary`（必要なら `-runs`）等で実測する。`-code-version` は測った完全な commit SHA を渡す。保存先は Git 管理外とする。集計と設定は出力 JSON から取り込めるので、値を手で転記する必要はない。
3. 実測の出力から各 case を作り、比較に必要な指標だけ抽出してよい。必要なすべての条件・シード組を確認してから、目的の `measure-*.json` を上の形式で置き換える。エラーや未完了に終わった測定で、前の完全な比較を上書きしない。部分的な計測を残すなら範囲と未検証項目を明示する。`git status --short packages/batch/records/` と `git diff -- packages/batch/records/` で対象ファイルの差だけか確認し、通常の PR で保存する。昔の値を並べるための別ファイルは作らない。
4. 再実行時は保存した source の commit を別の checkout などで用意し、case の設定・コマンド・実際の環境を使う。保存した各指標・件数と照合する。再現した記録を最新として採用するなら、その計測日時・出所も含めて同じファイルを更新する。

### 実測例：最初の状態

[measure-first-state-bots.json](measure-first-state-bots.json) は、その時点の main の `first-state.json` を5ボット×100シードで回した集計。規則版14、ラン seed 1〜100、bot seed の基準値1で、陥落時刻・得点・到達段・灯喰い撃破数の p10/p50/p90 と件数を残す。特定の合格条件を判定したものではない。

記録の `sources.base.commit` を checkout し、case の `reproduction` の各コマンドを順に実行する。`-summary` に出た JSON の `header.config` が case の `config` と一致し、`bots` の `runs`、`won`、選んだ分布の `n/p10/p50/p90` が `metrics` と一致することを見る。また、同じコード版と設定なら、未加工の集計の SHA-256 も照合できる。

```sh
docker compose run --rm node sha256sum .cache/348/first-state-summary.json
```

同じ条件で2回測定しても上書きするのはこの同じ記録ファイルだけでよい。実際の測定環境やコード版を変更したなら、その情報も更新する。ハッシュは JSON の code_version を含む全バイトのものなので、別 commit で比較するときはハッシュだけでなく集計値を比較する。

### 実測例：攻撃処理能力

[#346 の測定記録](measure-attack-bottleneck.json) は、攻撃間隔・余剰ダメージ配分・範囲攻撃を同じシードで切り分けた比較検証。[実験の説明と再現方法](../experiments/README.md) の隔離スクリプトを使い、本番の規則・値は変えない。

## 以前の測定を使えるか

`latest` はその目的で最後に実施した測定の意味で、現在の main で有効とは限らない。commit が違うだけで失効とはしないが、同じ規則版だけで同じ結果と見なすこともしない。

- まず `git diff <記録のcommit> <今回のcommit>` 等で、ゲームのコード、要素表・既定値、準備、bot とその設定、測定・集計コード、依存・ビルドなど結果に影響する変更があるか確認する。`git rev-parse <今回のcommit>:<path>` で `input_objects` との同一性も調べられる。実測設定・seed・指標も合わせて確認する。
- 結果に影響しない文書や記録だけの変更なら一律に再計測しない。再利用した根拠と対象範囲を PR などに書く。
- 結果に影響する変更、入力の不一致、確認できない差分があれば、古い結論をそのまま現仕様の採否に使わない。必要な条件で再測定する。できなければ「未再検証」として保留し、旧記録を現在の測定に見せかけない。記録の `commit`・規則版を数字の再計測なしに差し替えない。
