# ゲーム設計

この下にあるのは、ゲームの設計と構成の決定です。リポジトリの規則は [AGENTS.md](../AGENTS.md) と `.agents/rules/` にあります。

## 文書と優先順位

食い違ったときは、上にあるものが優先します。

1. この文書の「試作仕様のあとに決まったこと」
2. [design/prototype-spec.md](design/prototype-spec.md)：試作仕様。実装の基準
3. [design/concept.md](design/concept.md)：企画書第4版の要約。狙いと長期の方向を知るための背景

構成の決定は [architecture/](architecture/) に番号つきで置きます。

- [architecture/0001-language-and-software.md](architecture/0001-language-and-software.md)：言語・構成・使うソフトウェア・ライセンスの方針
- [architecture/0002-implementation-architecture.md](architecture/0002-implementation-architecture.md)：パッケージと依存の向き、中核の入力と出力と版、記録と保存、コンテンツをデータで足す形、検証の時間予算、ブラウザ・サーバとの継ぎ目

ゲームの振る舞いを扱う Issue は、試作仕様の節を「`docs/design/prototype-spec.md` §4.1」のように指します。試作仕様にない振る舞いが要るときは、`status/needs-spec` の Issue にして本人の判断を待ちます。

## 試作仕様のあとに決まったこと

- **言語と構成**：Go に決まりました（ブラウザでは WebAssembly）。途中で変えることもあります。[architecture/0001](architecture/0001-language-and-software.md) にあります。
- **Docker**：ビルド・テスト・ボット・サーバ・データベースはすべて Docker で動かし、設定は docker compose の形式で書きます。ブラウザだけは手元で動きます。
- **データベース**：M1 には入れません。MariaDB はログインと開放チャートのとき、Valkey（9.2）はルームか複数サーバのときに入れます。版と理由は [architecture/0001](architecture/0001-language-and-software.md) にあります。
- **ライセンス**：暫定で MIT です（[LICENSE](../LICENSE)）。使うソフトウェアがそろった時点で最終決定します。企画書第4版の「ライセンスは【未決】」より、こちらが優先します。
- **計算**：「計算は負荷と保存コストを優先し、精度は粗くてよい。ただし同じ入力から同じ結果が出ることは守る」（本人の言葉）。規則としては [規則 02 §2](../.agents/rules/02-simulation-core.md#2-determinism) にあります。
- **復活**：倒れた冒険者は一定時間後にギルドで復活し、資源を払えばその場ですぐ復活できます。試作仕様の §2 と §4.1 に反映済みです。

## 決まっていないこと

試作仕様の独立評価で指摘された点のうち、戦闘の規則、ギルドの耐久、強化1段の強さ、巣の体力と開いている時間、巣を壊したボーナスの重ね方、部隊の割り当て、行き先の巣が壊れたあとの動きは、[試作仕様 §5.1](design/prototype-spec.md#51-最初のシミュの規則と仮の値) に仮の値を置きました。残りは次のとおりです。

- 時間とともに強くなる敵と、増員・強化の費用の釣り合い（指数で伸びる数字が崩れないか）。§5.1.12 に最初の見積もりがあり、#20 の最初の判定（試作仕様 §7.3 の測り方）では崩れていませんでした。中身が増える #21・#22 で測り直します
- 使われない要素の検査（[規則 02 §3](../.agents/rules/02-simulation-core.md#3-verification-by-bots)）を、試作仕様 §7 の合格条件に入れるか
- #21 で置いたジョブ・アビリティ・中ボス・ボス・編成の値と規則（[試作仕様 §5.2](design/prototype-spec.md#52-21-の中身の仮の値)）。【提案】の印のものは本人の確認待ち。僧侶と「癒し」の回復を入れたこと、護衛と取り巻きがギルドへ歩かないことも含む
