# ゲーム設計

この下にあるのは、ゲームの設計と構成の決定です。リポジトリの規則は [AGENTS.md](../AGENTS.md) と `.agents/rules/` にあります。

## 文書と優先順位

食い違ったときは、上にあるものが優先します。

1. この文書の「試作仕様のあとに決まったこと」
2. [design/prototype-spec.md](design/prototype-spec.md)：試作仕様。実装の基準
3. [design/concept.md](design/concept.md)：企画書第4版の要約。狙い・長期の到達像・コンセプトイメージ（画風と全体構造の基準）を知るための背景

試作仕様 §6.3・§7 の測定と実プレイの反復手順は [design/balance-review.md](design/balance-review.md) にあります。現在のゲーム規則・判定条件の数値・仮の目安は変更せず、開発中の最低点検と土台の後の正式調整を区別します（#399）。

構成の決定は [architecture/](architecture/) に番号つきで置きます。

- [architecture/0001-language-and-software.md](architecture/0001-language-and-software.md)：言語・構成・使うソフトウェア・ライセンスの方針
- [architecture/0002-implementation-architecture.md](architecture/0002-implementation-architecture.md)：パッケージと依存の向き、中核の入力と出力と版、記録と保存、コンテンツをデータで足す形、検証の時間予算、ブラウザ・サーバとの継ぎ目
- [architecture/0003-asset-and-vfx-pipeline.md](architecture/0003-asset-and-vfx-pipeline.md)：画像と演出の制作方法、戦闘用画像の暫定規格、アセットの出所・ライセンス管理

ゲームの振る舞いを扱う Issue は、試作仕様の節を「`docs/design/prototype-spec.md` §4.1」のように指します。試作仕様にない振る舞いが要るときは、`status/needs-spec` の Issue にして本人の判断を待ちます。

## 試作仕様のあとに決まったこと

- **言語と構成**：TypeScript（npm workspaces）に統一しました（ブラウザでは同じ中核を Web Worker で直接動かします）。M1 は Go で試作・検証したのち、[#41](https://github.com/witchcraze/g-iolite/issues/41) で TypeScript へ移行・一本化しました。[architecture/0001](architecture/0001-language-and-software.md) にあります。
- **Docker**：ビルド・テスト・ボット・サーバ・データベースはすべて Docker で動かし、設定は docker compose の形式で書きます。ブラウザだけは手元で動きます。
- **データベース**：M1 には入れません。M3 で、永続するデータのために MariaDB を、消えてもよい短期のデータのために Valkey（9系）を入れます（[#45](https://github.com/witchcraze/g-iolite/issues/45)）。版と理由は [architecture/0001](architecture/0001-language-and-software.md)、分け方は [architecture/0002 §9.4](architecture/0002-implementation-architecture.md#94-保存するデータの分け方m345) にあります。
- **ライセンス**：コードは暫定で MIT です（[LICENSE](../LICENSE)）。使うソフトウェアがそろった時点で最終決定します。企画書第4版の「ライセンスは【未決】」より、こちらが優先します。絵や音はコードと分けて出所と利用条件を管理します。具体的なアセットのライセンスは未決です（[architecture/0003](architecture/0003-asset-and-vfx-pipeline.md)、#43）。
- **計算**：「計算は負荷と保存コストを優先し、精度は粗くてよい。ただし同じ入力から同じ結果が出ることは守る」（本人の言葉）。規則としては [規則 02 §2](../.agents/rules/02-simulation-core.md#2-determinism) にあります。
- **世界観と表示名**：世界観は「闇と灯」（[#97](https://github.com/witchcraze/g-iolite/issues/97)、2026-12-21）。2026-12-24 本人最終決定として、ラン中は灯火（TP、`loot`）、ラン間の恒久開放に使う別の資源はメガミックポイント（MP、`stars`）。出張所（`guild`）、闇だまり（`nest`）、灯喰い（`apex`）は現行表記。通常UIは略称・アイコン中心、説明文や必要な文書は正式名称、アイコンだけでは分からない場面では説明を用意する。詳しくは [企画の概要 §1.4](design/concept.md) と [試作仕様 §2.1](design/prototype-spec.md#21-表示名とコードの対応)。資源の画面表記は #365 で略称・説明に反映した。コード識別子・保存形式・ルールは変更しない。過去の計測や記録の「ともしび」「星章」は旧表記。英語の正式表示名・タイトルは未決。
- **女神の名称と階級の扱い**：ゲーム内の補助の総称は女神（従来の副官）。外部AIエージェントは事務員・秘書役（#86）で別の存在。2026-12-24 本人決定（[#93](https://github.com/witchcraze/g-iolite/issues/93)、[#182](https://github.com/witchcraze/g-iolite/issues/182)）の個人名はアイオライト（初期・見習い）、パイライト（攻め）、ターコイズ（守り）、セレナイト（灯喰い狩り）、シトリン（買い物上手）、マイカ（複数部隊が得意）。初期の仮名タルクは不採用。見習い・上位・超上位は内部の3階級で、各3〜4人ずつの方向。通常の画面は個人名を使い、階級差はグラフィックでも分かる方向。ほかの5名の所属、追加名、最終人数、開放順・能力値・共有操作枠の具体値は #91・#318 の設計と再検証で決める。旧6人案は比較資料であり、新構成に採用済みではない。詳しくは [企画の概要 §4.1](design/concept.md)・[試作仕様 §6.2](design/prototype-spec.md)。コード名（`adjutant` など）、保存/リプレイ・規則は変えず、画面の文言実装は別 Issue。正式タイトルは未決。
- **開放の段1の表示名**：既決の名称を維持し、初期の画面・説明で使う用語とコード識別子、未決の名前を確認する条件を [試作仕様 §2.1](design/prototype-spec.md#21-表示名とコードの対応) に整理しました（[#176](https://github.com/witchcraze/g-iolite/issues/176)）。新しい名称の採用や画面・ゲームの規則変更は行いません。
- **開放順と開発順**：2026-12-24 23:36 本人決定（[#399](https://github.com/witchcraze/g-iolite/issues/399)）。プレイヤーの開放の段1〜7は維持し、各段では動作・決定性・操作・重大な破綻の点検と粗い比較を行います。旧の数値の正式合格は後続機能の着工条件にせず、機能・仕様の依存は守り、敵・職・能力・必殺技・女神・部隊規模/操作などの土台がそろった後に全段を横断再評価します。詳しくは [試作仕様 §4.4](design/prototype-spec.md#44-最初の状態と開放の段120)・[反復バランス調整](design/balance-review.md)。
- **復活**：倒れた冒険者は一定時間後にギルドで復活し、資源を払えばその場ですぐ復活できます。試作仕様の §2 と §4.1 に反映済みです。
- **職**：どの職を使うかは編成で部隊ごとに決め、ラン中は変えません。ラン中の転職は無くしました（[#267](https://github.com/witchcraze/g-iolite/issues/267)）。試作仕様の §4.1 と §5.2.3 に反映済みです。

## 決まっていないこと

試作仕様の独立評価で指摘された点のうち、戦闘の規則、ギルドの耐久、強化1段の強さ、巣の体力と開いている時間、巣を壊したボーナスの重ね方、部隊の割り当て、行き先の巣が壊れたあとの動きは、[試作仕様 §5.1](design/prototype-spec.md#51-最初のシミュの規則と仮の値) に仮の値を置きました。判断しない基準のボットの職の構成は、部隊1だけに増員する常に集結に、全部隊に職を混ぜて増員する `gather_mix` を並べて「守るだけでは負ける」を判定する形に決まりました（[#22](https://github.com/witchcraze/g-iolite/issues/22)、[PR #50](https://github.com/witchcraze/g-iolite/pull/50)）。残りは次のとおりです。

- 時間とともに強くなる敵と、増員・強化の費用の釣り合い（指数で伸びる数字が崩れないか）。#22 で定点混成防衛の抜け道が見つかり、#51 で累進強化コスト・範囲巻き込み上限・終盤敵総数・ジョブ/アビリティ値を再調整して第1段の7条件を再検証しました。全段がそろってからの詰めは [#140](https://github.com/witchcraze/g-iolite/issues/140) で行います
- 使われない要素の検査（[規則 02 §3](../.agents/rules/02-simulation-core.md#3-verification-by-bots)）を、試作仕様 §7 の合格条件に入れるか。どの選択肢も上位に入るかを並べる多様性の点検（[試作仕様 §6.3](design/prototype-spec.md#63-組み合わせが増えても検証を有限にする)、#117）はありますが、合否は出しません
- #21 で置いたジョブ・アビリティ・編成と、中ボス・ボスをまとめた灯喰い（#99）の値と規則（[試作仕様 §5.2](design/prototype-spec.md#52-21-の中身の仮の値)）。【提案】の印のものは本人の確認待ち。僧侶と「癒し」の回復を入れたこと、護衛と取り巻きがギルドへ歩かないことも含む
- 反応型は守りの部隊1を動かさないので、灯喰い（#99）をほとんど倒せない（2,000シードで撃破数の中央値0）。反応型の規則を変えるか、灯喰いの体力と段ゲージを合わせるか
- 突撃は、同じ移動の命令を出し直すたびに5秒間速くなる。命令を多く使うほど速く動けるのを認めるか
