# On2（NY / マンボ）のタイミング・用語・リード/フォローの仕組み

対象: ユーザーが踊る **Salsa On2（Eddie Torres 系 = ET2 を主、Power On2 / Palladium を従）**。
既存の `docs/salsa-partnerwork-reference.md`（§1.3 On2 の足順、B/C 章の技辞書）と
`docs/salsa-move-grammar.md`（部品と推定規則）と重ならないよう、**カウントの根拠・流派差・用語の定義争い・映像の手がかり**に絞った。

凡例:
- 「L」= リーダー、「F」= フォロワー。左右は L の体を基準にする（move-grammar §0 と同じ）。
- 【確認】= 本文を取得して確認した出典。【要約】= 本文が 403 などで取れず、検索エンジンの要約・抜粋だけで確認した出典（主に Salsaforums と Reddit）。【推論】= 出典の組み合わせから筆者が導いたもの。
- ⚠ = 出典どうしで食い違う点。

---

## 1. On2 の拍の骨格（前提）

| 項目 | 内容 | 出典 |
|---|---|---|
| On2 の定義 | 方向が変わる一歩（ブレイク）が **2 と 6** に来る。最初の一歩が 2 とは限らない | 【確認】https://thedancedojo.com/salsa-timing/ ・ https://www.salsavida.com/sf/on-2-new-york-style-salsa |
| ET2（Eddie Torres On2） | **1-2-3 / 5-6-7** で踏み、4 と 8 は休む。ブレイクは 2・6 | 【確認】https://www.salsavida.com/sf/on-2-new-york-style-salsa ・ https://tucsonsalsa.com/node/459 |
| Power On2 / Palladium / Razz M'Tazz | **2-3-4 / 6-7-8** で踏み、1 と 5 は休む。ブレイクは同じく 2・6 | 【確認】https://en.wikipedia.org/wiki/Mambo_(dance) ・ https://www.dancesportstudio.com/mambo/ ・ https://thedancedojo.com/salsa-timing-on1-on2-on3/ |
| どちらが前に出るか | 2 で **F が前**、L が後ろ。6 で L が前、F が後ろ | 【確認】https://www.salsavida.com/?p=26487 ・ https://en.wikipedia.org/wiki/Salsa_(dance) |
| F の ET2 足運び | 1 で右足を小さく（準備）、2 で左足を大きく前へ | 【要約】https://www.salsaforums.com/threads/what-is-the-eddie-torres-technique.24330/post-274986 |
| L の ET2 足運び | 1 が小さな後ろの準備、2 が後ろブレイク、3 が戻し。5 が前の準備、6 が前ブレイク、7 が戻し | 【確認】https://www.dance-forums.com/blog/salsa-on1-vs-on2-timing/ |
| **踏む足（技によらず不変）** | **L: 1=左 2=右 3=左（4 休）5=右 6=左 7=右（8 休）。F はその逆: 1=右 2=左 3=右 5=左 6=右 7=左。** どの拍にどちらの足を踏むかは技に関係なく常に同じ。**前／後ろは技しだい**（ベーシックなら L は 2 で右足を大きく後ろ・6 で左足を大きく前、1 は左足を右足の少し後ろ、3 は左足を 1 の靴 1/4 前、5 は右足前、7 は右足を 5 の靴 1/4 後ろ。両足が揃う瞬間は無い。8AND・4AND から次の足が動き出す）。CBL・ターンでは前後が変わるので、前後の手がかりはベーシックの区間でだけ使う | 【ユーザー確認済み（3D ベーシック On2・2026-12-05 の訂正）】`src/engine/scriptedClip.ts` の `basicFootKeys`・`CBL_FOOT_SPEC` |
| その他の On2 | チャチャ On2（2-3-4-4.5-5）、シンコペーテッド On2（2-3-4.5）、On Clave（2-3-5 など） | 【確認】https://thedancedojo.com/salsa-timing-on1-on2-on3/ |
| 歴史 | Eddie Torres は On2 を発明したのではなく、**数えて教えられる形に整えた**。技に名前を付けた最初期の体系 | 【確認】https://www.salsavida.com/sf/on-2-new-york-style-salsa ・ https://www.salsavida.com/fr/instructors/eddie-torres/ |
| 歴史（学術） | McMains の著書に「On-1 vs. On-2: Rhythm Debates」の章がある。1-2-3 / 5-6-7 で数える整理は Torres と June LaBerta による | 【要約】https://academic.oup.com/book/9865 ・ https://www.forsyths.co.uk/music/books/200288-mcmains-juliet-spinning-mambo-into-salsa.html |

- ⚠ **「On2」の意味**: La Voz del Mambo は「最初の一歩が 2」を On2 と書く。Dance Dojo と Salsa Vida は「ブレイクが 2」と定義し、最初の一歩ではないと明記している。
  - 「最初の一歩」説: https://www.lavozdelmambo.com/salsa-encyclopedia
  - 「ブレイク」説: https://thedancedojo.com/salsa-timing/
  - 解析では「**ブレイク（方向転換）が 2・6**」で判定する（ET2 も Power2 も同じになるため）。
- ⚠ ボールルームのマンボは On1 で数える。名前が同じでも別物（https://www.salsavida.com/salsa-dance-terms/mambo ）。

---

## 2. 質問 1 — CBL・ターンで何拍目に何が起きるか（On2）

### 2.1 出典ごとの記述

| 出典 | L が開く（スロットを空ける） | F が L の前を通る | F の回転・ピボット | プレップ |
|---|---|---|---|---|
| Dance Dojo（On2 CBL）【確認】https://thedancedojo.com/blog/beginner-salsa-step-cross-body-lead/ | 6 で前ブレイクし、**6-7-1** でラインから外れる | **2-3-5** で横断 | （明記なし。3〜5 の間で ½ 回転になる） | — |
| Salsaforums の On2 CBL スレッド群【要約】https://www.salsaforums.com/threads/how-do-you-do-an-on2-cross-body-lead.12516/ ・ https://www.salsaforums.com/threads/leaders-how-do-you-lead-cross-body.18322/ | **1** で体ごと開く（On1 の 3-4 に当たる） | **2** で横切る | **3** で回る（"follow turning on 3/7"） | — |
| Reddit r/Salsa【要約】https://reddit.birdcat.cafe/r/Salsa/comments/1jyoaw5/on_1_vs_on_2 | — | — | 回転への一歩目が **2**。**2-3-（休み）-5** と回り、6 で後ろへ | — |
| Salsaforums「prepping for spins on 2」【要約】https://www.salsaforums.com/threads/prepping-for-spins-on-2.5191/post-52980 | — | — | 右ターン（スピン）は **1 から**（早ければ 8） | 5 で中立、6 で下・左へ半月、7 で上へ振り、**1 で頂点**（三日月 / 逆 C プレップ）。F が 7 でプレップすれば 8 から回せる |
| Salsaforums「porting On1 patterns to On2」【要約】https://www.salsaforums.com/threads/porting-over-on-1-patterns-to-on-2-et2.6078/ | — | — | 回転はブレイクの上か直後に起きる | On2 では 5-6-7 で準備し、1-2-3 で実行する |
| Salsaforums「prepping for traveling turns」【要約】https://www.salsaforums.com/threads/prepping-for-traveling-turns-on1-vs-on2.38239/ | — | — | — | On2 の教室では、移動しながらの inside / outside にプレップを**ほぼ入れない**ことが多い。F が 1 で既に前進しているため |
| Dance Dojo（On1 / On2 の違い）【確認】https://thedancedojo.com/blog/salsa-timing-the-difference-between-salsa-on1-and-on2/ | — | — | On2 はブレイク直後に slow が来るので、**回転中に休み（4）が入り時間が長い** | — |

### 2.2 まとめ（ET2 で書く）

| 拍 | L | F（CBL / インサイドターン付き CBL） | 信頼度 |
|---|---|---|---|
| 5-6-7 | 6 で前ブレイク。**右ターンのプレップ窓**（手が 6 で下がり、7 で上がる） | 6 で後ろブレイク。7 で戻す | 高 |
| 7〜1 | **左へ約 90° 開いてラインから外れる**（1 で完了） | 1 で右足を小さく前へ。横断を始める | 中〜高 |
| 2 | 右足で後ろブレイク、または入れ替わるために回り込む | 左足で前へ。**L の左を通過**。インサイドターンはここで左回転に入る | 中 |
| 3 | 戻す・閉じる（"close the door"） | CBL なら **3 付近で ½ 左回転**。ターン付きなら回転中 | 中 |
| 4 | 休み | 休み。On2 ではこの休みが**回転の途中**に来る | 中 |
| 5 | 正面に戻る | 回り終わり、後ろへ着地（6 の後ろブレイクにつなぐ） | 中〜高 |

- ⚠ **F のピボットの拍が「2」か「3」か**:
  - 2 で回り始める: Reddit。「左回転は左足で回る」という技術則とも合う【要約】https://www.salsaforums.com/threads/beginners-corner.180/post-1166
  - 3 で回る: Salsaforums の CBL スレッド。Dance Dojo の「2-3-5」も、半回転が 3〜5 の間に入ることを示す。
  - 【推論】素の CBL（½）は 3 前後、インサイドターン（1½）は 2 から回り始めて 5 で終わる。食い違いは「どこから回転と呼ぶか」の差と見られる。
- ⚠ **On1 からの写し方が「+4 拍」か「+5 拍」か**:
  - +4 拍説（F は 1-2-3 で動き、ピボットは 2〜3）: 既存の `salsa-partnerwork-reference.md` §1.3 と Salsaforums の「1-2-3 で実行」。
  - +5 拍説（ブレイクに合わせ、L は 6-7-1、F は 2-3-5）: Dance Dojo。
  - 【推論】On2 は On1 よりブレイクが 1 拍遅い。そのため、「足を踏む拍」で写すと +4、「ブレイク」で写すと +5 になる。映像では **F の横断の中心が 2〜3**、**回り終わりが 5** と見るのが両説に共通する。
- ⚠ **プレップの有無**: 右ターン（その場）は 5-6-7 でプレップを入れる、という点で一致している。移動しながらのインサイド / アウトサイドは、On2 では「プレップ無し」が多いという報告がある。一方、L が F の左側にいるアウトサイドには軽いプレップを入れる派もいる（38239 スレッド【要約】）。握り方（LA のピストルグリップか、NY のオーバーハンドか）でも変わる。
- ⚠ **ET2 と Power2 の差**: CBL のカウントを Power2 で書いた一次資料は見つからなかった。
  - 【推論】ブレイクは同じ 2・6 なので、F の通過・回転のタイミングはほぼ同じになる。違うのは準備の一歩で、ET2 は 1 で踏み、Power2 は 4・8 で閉じる。L が開く拍は、ET2 なら 7〜1、Power2 なら 7〜8 になると見られる（信頼度: 低）。
- 少数・低品質の記述（採らない）:
  - 「ターンは 1 か 5 で始め、4・8 でプレップ」: https://rfdance.com/blog/salsa-spin-master-5-vital-tricks-perfect-turns/
  - 「インサイドターンは 1 で踏み出し、3 で終える」: https://rfdance.com/blog/salsa-dance-turns-step-by-step-guide-for-new-dancers/
  - どちらも On1 / On2 を区別していない一般論。

---

## 3. 質問 2 — インサイド / アウトサイドの定義

| 定義の流儀 | インサイド | アウトサイド | 出典 |
|---|---|---|---|
| A. 回転方向（サルサで最も一般的） | F の**左回転（CCW）** | F の**右回転（CW）** | 【確認】https://en.wikipedia.org/wiki/Glossary_of_dance_moves ・ https://thedancedojo.com/blog/9-salsa-turns-and-how-to-use-them/ ・ https://thedancedojo.com/blog/beginner-salsa-step-outside-turn/ |
| B. L に向かうか離れるか（Dance Dojo の言い方） | CBL ＋ 1½ 回転で **L の方へ**回る（左） | L から**離れる方へ**回る（右） | 【確認】https://thedancedojo.com/blog/inside-outside-turns-salsa-bachata/ |
| C. 腕の軌道（スウィング・バチャータ由来） | つないだ手が 2 人の**間（内側）**へ動き始める／F の腕が**体の前を横切る** | 手が外側へ動く／F の腕が体から離れる | 【確認】https://en.wikipedia.org/wiki/Direction_of_movement ・ https://thedancedojo.com/blog/inside-outside-turns-salsa-bachata/ |
| D. WCS | **上げた手の方へ**回る | 上げた手から離れる方へ回る | 【確認】https://westiefied.com/west-coast-swing-definitions/ |

- A・B・C は、**基本の片手（L 左手 × F 右手）で向かい合うとき**だけ同じ結論になる。Wikipedia は、この形の下では inside = 左、outside = 右と説明している。
- ⚠ **持ち手が変わると食い違う**:
  - Wikipedia（C 系）: F の**左腕**でリードすると向きが逆になり得る。例えば L 右手 × F 左手なら、腕が内側に入るのは F の右回転になる（https://en.wikipedia.org/wiki/Direction_of_movement ）。
  - Dance Dojo（A 系）: 「Right to left parallel」や「Right to right handshake」でも、右回転を一貫して **Outside Turn** と呼ぶ（https://thedancedojo.com/blog/7-salsa-outside-turn-variations/ ）。交差持ちの左回転（Butterfly）も **Inside Turn** の変化形に入れている（https://thedancedojo.com/blog/7-salsa-inside-turn-variations-you-should-know/ ）。
  - つまり Dojo は持ち手に関係なく回転方向で呼ぶ。腕の軌道の流儀では、RL 持ち・交差持ちのとき呼び名が逆転し得る。
- ⚠ **CBL を含むかどうか**:
  - 含む: Dojo は「inside turn = CBL ＋ 1½」と定義する。
  - 含まない: Wikipedia や swing では、位置を入れ替えない単なる左右の腕下ターンにも使う。
  - 名称だけで「位置が入れ替わったか」は決められない。
- **語源**: スウィング（リンディホップ）にも同じ語がある。スウィングアウトの終わりにする inside / outside turn で、どちらも L 左手 × F 右手で行う（【確認】https://en.wikibooks.org/wiki/Swing_Dancing/Lindy_Hop ）。サルサの定義もこの「腕を内側へ導く」発想と共通する（Wikipedia Direction of movement）。バレエの en dedans / en dehors は**支持脚基準**の別概念で、混同しやすい（同ページ）。サルサへの伝来を直接示す一次資料は見つからなかった（推論、信頼度: 低）。

---

## 4. 質問 3 — On2 の標準用語とカウント（ET2 基準）

カウントの欄で【推論】としたものは、On1 の記述を §2.2 の規則で写したもの。

| 用語 | 定義 | On2（ET2）のカウント | 出典 |
|---|---|---|---|
| Basic / Mambo basic | 前後のベーシック。ブレイクは 2・6 | L: 2 後ろ、6 前。F: 2 前、6 後ろ | https://www.salsavida.com/?p=26487 |
| Break step | 方向を変える一歩 | 2・6 | https://thedancedojo.com/salsa-dance-terms/ |
| Open break | 2 人が同時に後ろへ離れて「ゴムの張り」を作る | 【推論】L の後ろブレイク（2）に F も後ろで合わせる。Dojo の Cross Body Open は On1 の 5-7 | https://thedancedojo.com/blog/cross-body-lead-open-break/ ・ https://rounddancing.net/dance/figures/salsa.html |
| CBL（Cross Body Lead） | F をスロットの反対端へ送り、場所を入れ替える。L は "open / close the door" | L: 6-7-1 で開く。F: 2-3-5 で横断し、½ 左回転 | https://thedancedojo.com/blog/beginner-salsa-step-cross-body-lead/ ・ https://www.salsavida.com/salsa-dance-terms/ |
| CBL with inside turn | CBL ＋ F の左 1½ | F: 2 で回り始め、2-3-(4)-5 | https://thedancedojo.com/blog/beginner-salsa-step-inside-turn/ ・ Reddit（§2.1） |
| CBL with outside turn | CBL ＋ F の右 1½ | 同上の窓。L が F の左側にいるときは 7 に軽いプレップを入れる派がある | https://thedancedojo.com/blog/beginner-salsa-step-outside-turn/ ・ Salsaforums 38239 |
| Reverse CBL / Right side pass | F が L の**右**を通る。F は右へ ½ | On1 では 3-7。【推論】On2 では 7〜5 | https://thedancedojo.com/blog/how-to-do-the-reverse-cross-body-lead-right-side-pass/ |
| Right turn（その場） | F の右 1 回転。右足で回る | プレップ 5-6-7、**1（または 8）から回り**、1-2-3 | Salsaforums 5191 ・ https://www.salsaforums.com/threads/beginners-corner.180/post-1166 |
| Left turn（その場） | F の左 1 回転。左足で回る。180° のピボットを 2 回 | 【推論】左足の 2 から（2-3） | https://thedancedojo.com/blog/left-turn-checks/ |
| Spot turn / Half spot turn | プレップの後その場で回る（左右どちらも）。Half は 180° | L は自分の前半（On2 では 5-6-7 側）で回ることが多い【推論】 | https://thedancedojo.com/blog/9-salsa-turns-and-how-to-use-them/ |
| Hook turn | 右足を後ろへフックしてその場で回る。L の CBL 中の回転 "Rejection" としても使う | 資料は On1 の 5-6-7 で書く。【推論】On2 では L の 5-6-7、F の 1-2-3 | https://thedancedojo.com/blog/add-turns-to-cross-body-lead/ ・ https://thedancedojo.com/blog/9-salsa-turns-and-how-to-use-them/ |
| Check | F を途中で止め、来た方へ戻す。Wrap の check は左 **1** 回転で止める | 止める拍は技しだい | https://thedancedojo.com/blog/left-turn-checks/ ・ https://thedancedojo.com/blog/7-salsa-inside-turn-variations-you-should-know/ |
| Copa | F が入ってきて、背中を向けたところで止め（check）、送り出す | Salsaforums の要約では **3 で止め、4 で出口を示す**（3-4 が見分けどころ）。数え方の流派は不明 | 【要約】https://www.salsaforums.com/threads/trouble-with-the-copa.3407/ ・ https://www.salsaforums.com/threads/is-copa-a-position-or-not.22365/ |
| Double / multiple spin | 2 回以上の連続スピン | ダブルは **8-1-2-3**（2 拍目には 2 回目に入っている、Magna Gopal の教え方とされる） | 【要約】Reddit / Salsaforums（§2.1） |
| Shine | 手を離した各自のフットワーク | 1×8 単位 | https://www.salsavida.com/salsa-dance-terms/ ・ https://en.wikipedia.org/wiki/Salsa_(dance) |
| Shine の名前（On2 Level II の必修） | Suzi Q、Cross points、Drunken Suzi、Polanco、Spiral、Half / Full Swing、Diamond、Slide、Grapevine | 各 1×8（カウントの詳細は出典になし） | https://dance.washington.edu/salsa-ii-placement-criteria |
| Shine の名前（その他） | Jazz square、Crossovers、Flares、Mambo taps（= double-time taps）、Pachanga | — | https://libraryofdance.org/dances/salsa-shines |
| Turn pattern | 技・ターン・スピンを組み合わせた連続 | — | https://thedancedojo.com/salsa-dance-terms/ |

- On2 Level II で必修として並ぶ技: Spot turn to R、Left turn、CBL、CBL with inside turn、Wrapped / checked CBL、Open break to double inside turn、Hammerlock、Illusion turns など（https://dance.washington.edu/salsa-ii-placement-criteria ）。
- 用語は教室ごとに揺れる（libraryofdance は「名前は標準化されていない」と明記: https://libraryofdance.org/dances/salsa ）。Super Mario（On1 / On2 の両方を教える）は技の名前よりリードの信号を重視する（https://www.goandance.com/en/artist/766/super-mario ）。

---

## 5. 質問 4 — 回転数と所要拍

| 技 | F の回転数 | 所要拍（On2） | 出典 / 信頼度 |
|---|---|---|---|
| CBL | 左 **½** | 横断 2-3、回転は 3〜5 | Dojo（On2 CBL）・ Wikipedia glossary。**高** |
| CBL インサイドターン | 左 **1½** | 2-3-(4)-5、約 3 拍 | Dojo（9 turns / inside turn / 7 variations）・ https://de.wikibooks.org/wiki/Tanzen:_Salsa:_Der_Figuren-Spickzettel:_Mittelstufe （「1,5 fache Linksdrehung」）。**高** |
| CBL アウトサイドターン | 右 **1½** | 同上 | Dojo（outside turn）・ de.wikibooks。**高** |
| ダブルインサイド（CBL） | 左 **2½** | 2-3-(4)-5、またはもっと早く入る | 【推論】既存 reference の B2。直接の出典は Salsaforums のスレッド名だけ（"Double inside turn on2"）。**中** |
| Wrap / checked inside | 左 **1** で止める | — | Dojo 7 inside variations。**高** |
| 右ターン（その場、シングル） | 右 **1** | 1-2-3（1 から回る）。180° を 2 回 | Salsaforums 5191 ・ Dojo left-turn-checks（左の場合）。**高** |
| ダブル | **2** | **8-1-2-3**（1 拍前倒し） | 【要約】Magna Gopal の教え方として。**中** |
| トリプル以上 | **3+** | 8 から入る必要がある（7 でプレップ） | 【要約】Salsaforums。**中** |

- 1 回転の所要時間の目安:
  - シングル: 約 2 拍（180° ピボット × 2）。
  - ダブル: 2 回転を約 3〜4 拍（8-1-2-3）、つまり 1 回転 ≈ 1.5〜2 拍。
  - トリプル: 3 回転を 3〜4 拍、1 回転 ≈ 1〜1.3 拍。
  - 【推論】回転数が増えても、1×4 の半小節に収める傾向がある。
- On2 では休み（4）が回転の途中に入るので、同じ回転数でも On1 より「ゆっくり・長く」見える（Dojo On1 / On2）。
- 「標準」の回数:
  - CBL 系は **1½** が基本形（Dojo・ de.wikibooks で一致。食い違いなし）。
  - その場の右ターンは **1** が基本形。
  - ダブルは中級の定番（Dojo 9 turns: "classic double turn"）。
  - UW の Level II は「Open break to **double** inside turn」を要求している。

---

## 6. 質問 5 — 映像で使える手がかり

| 手がかり | 何を示すか | 出典 / 信頼度 |
|---|---|---|
| **L の胴が 90° 以上開く**（On2 では 7〜1 に完了） | CBL 系が始まる。開く向きが左なら通常 CBL、右なら reverse | Dojo torso（"rotating your torso at least 90 degrees"）・ Dojo CBL。**高** |
| L の手首が上に返り、胴が左へ回る | インサイドターンの合図 | https://thedancedojo.com/blog/torso-lead-technique-salsa/ 。**高** |
| L の手が F の頭上で水平の円（halo） | 回転中。円の向き = 回転の向き | Dojo（halo 解説）・ https://www.salsaforums.com/threads/halo-during-spins-turns.2650/ 【要約】。**中〜高** |
| 6 で手が下・左、7 で上がり、1 で頂点（三日月） | **右ターン（スピン）のプレップ**。F は 1（〜8）から回る | Salsaforums 5191【要約】。**中** |
| 5→6→7 で手が右→左→右と揺れる | 別流儀の右ターンプレップ | 同上。**中** |
| 移動中なのにプレップが無い | On2 では普通。プレップが無いことはターン無しの証拠にならない | Salsaforums 38239【要約】。**中** |
| 手の高さの 3 段（目の高さ・腰・背中） | 目の高さ = ターン / ループ、腰 = 誘導、背中 = ハンマーロック系 | https://thedancedojo.com/blog/how-to-lead-and-follow-salsa-6-signals-to-master/ 。**中** |
| どちらの足がブレイクか（ET2） | L は 2 で**右足を後ろ**、6 で**左足を前**。F は 2 で**左足を前**（1 の右足は小さい）、6 で右足を後ろ | https://www.salsavida.com/?p=26487 ・ Salsaforums ET technique【要約】。**高** |
| 2 の時点で 2 人の距離が最も縮む・伸びる | 2 は F が前、L が後ろなので距離はあまり変わらない。6 は L が前、F が後ろ。CBL の横断は 2 の前後 | 【推論】。**中** |
| F の回転中に一拍「間」がある（4） | On2 の特徴（On1 は回り終わってから休む） | Dojo On1 / On2。**中** |
| 3 で F が止められ、4 で出口が示される | コパ（check → lead-out） | Salsaforums copa【要約】。**低〜中** |

---

## 7. 食い違いのまとめ（⚠）

| 論点 | 立場 A | 立場 B | 本書の扱い |
|---|---|---|---|
| On2 の定義 | 最初の一歩が 2（La Voz del Mambo） | ブレイクが 2（Dojo・ Salsa Vida・ Wikipedia） | B で判定する |
| F のピボットの拍 | 2 で回り始める（Reddit、左足ピボット則） | 3 で回る（Salsaforums CBL） | ½ は 3 前後、1½ は 2 から 5 まで |
| On1 → On2 の写し方 | +4 拍（F は 1-2-3。既存 reference・ Salsaforums porting） | +5 拍（L 6-7-1、F 2-3-5。Dojo） | 横断の中心が 2〜3、回り終わりが 5 という共通部分を使う |
| On2 の移動ターンのプレップ | ほぼ無し（NY の教室の多く） | 側と握りによって軽く入れる | プレップの有無でターンを否定しない |
| inside / outside | 回転方向で呼ぶ（Dojo。持ち手が変わっても同じ名前） | 腕の軌道で呼ぶ（Wikipedia / swing / バチャータ。持ち手で反転し得る） | **左回転 / 右回転を必ず併記**する |
| inside turn は CBL を含むか | 含む（Dojo: CBL ＋ 1½） | 含まない（一般の腕下ターン） | 位置が入れ替わったかを別に判定する |
| ET2 と Power2 の CBL 拍 | 一次資料なし | — | ブレイク基準で同じとみなす（低） |
| Palladium の basic | 2-3-4（Wikipedia Mambo・ Dojo「son timing」） | — | Power2 = Palladium 系として扱う |

---

## 8. 解析への示唆（analyzer / runner prompt 用ルール）

1. **カウントはブレイク基準で数える**: 2・6 で方向が変わる足を 1×8 の錨にする。ET2 か Power2 かは、休み拍（4・8 か、1・5 か）で見分ける。— 信頼度 **高**
2. **CBL 系の窓（ET2）**:
   - L が開くのは 7〜1。
   - F が横断するのは 1〜3（中心は 2）。
   - F が回り終わって着地するのは 5。
   - 「F の横断が 1×8 のどこにあるか」を観測値で書き、拍は ±1 の幅を持たせる。— 信頼度 **中〜高**
3. **右ターン（その場）の窓**:
   - プレップは 5-6-7（三日月 / 揺らし）。
   - 回り始めは 1（早ければ 8）。
   - ダブルは 8 から。8 に回り始めていればダブル以上を疑う。— 信頼度 **中**
4. **回転数の既定値**: CBL = ½、CBL ＋ ターン = **1½**（左 = inside、右 = outside）、その場ターン = 1、ダブル = 2（CBL ならダブルインサイド 2½）。見えた回転数が ½ 刻みでずれたら既定値に丸める。ただし、check（1 で止める）があり得るので「止めて戻したか」を確認する。— 信頼度 **高**
5. **時間から回転数の上限を決める**: 1 回転 ≈ 2 拍（シングル）、多回転では最短 ≈ 1 拍。隠れていた拍数 ÷ 1 より大きい回転数は採らない。On2 では回転中に休み（4）が入るので、1½ が約 3 拍かかっても普通。— 信頼度 **中**
6. **inside / outside は必ず回転方向で出力し、名称は従属させる**: `direction: left|right` を一次の値にし、`name` に inside / outside を添える。持ち手が RL・交差・握手のときは、名称の流派差を注記する。— 信頼度 **高**
7. **「インサイドターン」と書く条件**: 位置が入れ替わり、かつ F が左に ≥1 回転したとき。入れ替わりが無い左回転は `left_turn` にする。— 信頼度 **中〜高**
8. **プレップが無くてもターンを否定しない**: On2 の移動ターンはプレップ無しが普通。手が頭上に上がるか、胴が開くかを優先する。— 信頼度 **中**
9. **L の胴の向きを最優先の手がかりにする**: 胴が左へ 90° 以上開いたら CBL 系、右へ開いたら reverse 系。手首が上に返ったら回転あり。— 信頼度 **高**
10. **runner prompt での拍の書き方**: 「On2（ET2）: L は 7〜1 で左に開き、F は 2 で L の左を通過し、2-3-(4)-5 で左 1½（インサイドターン）」のように、**ブレイク拍（2/6）と回り終わり（5）を明示**する。拍に確信が無ければ「1×8 の前半 / 後半」で書く（既存 reference §1.5 と同じ方針）。— 信頼度 **中**
11. **流派の自動判定は保守的にする**: On2 の中の流派（ET2 / Power2）の差は CBL の見た目にほぼ出ない。踏む拍が取れたときだけ判定し、それ以外は `on2` とだけ書く。— 信頼度 **中**

---

## 出典一覧（URL 55 件。発信元は約 25 で、うち Dance Dojo が 18 件・ Salsaforums が 11 件を占める）

本文を確認したもの:
- https://thedancedojo.com/salsa-timing-on1-on2-on3/
- https://thedancedojo.com/salsa-timing/
- https://thedancedojo.com/blog/beginner-salsa-step-cross-body-lead/
- https://thedancedojo.com/blog/inside-outside-turns-salsa-bachata/
- https://thedancedojo.com/blog/salsa-timing-the-difference-between-salsa-on1-and-on2/
- https://thedancedojo.com/blog/salsa-timing-conventions/
- https://thedancedojo.com/blog/9-salsa-turns-and-how-to-use-them/
- https://thedancedojo.com/blog/beginner-salsa-step-outside-turn/
- https://thedancedojo.com/blog/beginner-salsa-step-inside-turn/
- https://thedancedojo.com/blog/7-salsa-inside-turn-variations-you-should-know/
- https://thedancedojo.com/blog/7-salsa-outside-turn-variations/
- https://thedancedojo.com/blog/cross-body-lead-open-break/
- https://thedancedojo.com/blog/how-to-do-the-reverse-cross-body-lead-right-side-pass/
- https://thedancedojo.com/blog/left-turn-checks/
- https://thedancedojo.com/blog/torso-lead-technique-salsa/
- https://thedancedojo.com/blog/how-to-lead-and-follow-salsa-6-signals-to-master/
- https://thedancedojo.com/blog/add-turns-to-cross-body-lead/
- https://thedancedojo.com/salsa-dance-terms/
- https://www.salsavida.com/sf/on-2-new-york-style-salsa
- https://www.salsavida.com/?p=26487
- https://www.salsavida.com/?p=568
- https://www.salsavida.com/salsa-dance-terms/
- https://www.salsavida.com/salsa-dance-terms/mambo
- https://www.salsavida.com/fr/instructors/eddie-torres/
- https://en.wikipedia.org/wiki/Glossary_of_dance_moves
- https://en.wikipedia.org/wiki/Direction_of_movement
- https://en.wikipedia.org/wiki/Mambo_(dance)
- https://en.wikipedia.org/wiki/Salsa_(dance)
- https://www.dance-forums.com/blog/salsa-on1-vs-on2-timing/
- https://tucsonsalsa.com/node/459
- https://www.dancesportstudio.com/mambo/
- https://dance.washington.edu/salsa-ii-placement-criteria
- https://de.wikibooks.org/wiki/Tanzen:_Salsa:_Der_Figuren-Spickzettel:_Mittelstufe
- https://en.wikibooks.org/wiki/Swing_Dancing/Lindy_Hop
- https://westiefied.com/west-coast-swing-definitions/
- https://rounddancing.net/dance/figures/salsa.html
- https://libraryofdance.org/dances/salsa
- https://libraryofdance.org/dances/salsa-shines
- https://www.lavozdelmambo.com/salsa-encyclopedia
- https://www.goandance.com/en/artist/766/super-mario
- https://app.punchpass.com/org/1281/classes/16569175 （On2 multiple spins drill。spotting・入りの重視）
- https://rfdance.com/blog/salsa-spin-master-5-vital-tricks-perfect-turns/ （低品質・不採用）
- https://rfdance.com/blog/salsa-dance-turns-step-by-step-guide-for-new-dancers/ （低品質・不採用）

検索の要約・抜粋だけで確認したもの（本文は 403 などで取得できず）:
- https://academic.oup.com/book/9865 （McMains, Spinning Mambo into Salsa）
- https://www.salsaforums.com/threads/prepping-for-spins-on-2.5191/post-52980
- https://www.salsaforums.com/threads/prepping-for-traveling-turns-on1-vs-on2.38239/
- https://www.salsaforums.com/threads/porting-over-on-1-patterns-to-on-2-et2.6078/
- https://www.salsaforums.com/threads/how-do-you-do-an-on2-cross-body-lead.12516/ ／ https://www.salsaforums.com/threads/leaders-how-do-you-lead-cross-body.18322/
- https://www.salsaforums.com/threads/what-is-the-eddie-torres-technique.24330/post-274986
- https://www.salsaforums.com/threads/beginners-corner.180/post-1166
- https://www.salsaforums.com/threads/trouble-with-the-copa.3407/ ／ https://www.salsaforums.com/threads/is-copa-a-position-or-not.22365/
- https://www.salsaforums.com/threads/halo-during-spins-turns.2650/
- https://reddit.birdcat.cafe/r/Salsa/comments/1jyoaw5/on_1_vs_on_2 （r/Salsa のミラー）

未達: Yamulee・ Salsa Crazy・ Dance Papi・ Frankie Martinez と YouTube の各レッスンページからは、カウントを書いた一次資料が取れなかった（YouTube の検索結果ページは本文が返らない。各スタジオのサイトにはカリキュラムの詳細が無い）。Eddie Torres 本人の資料も、略歴とクラス案内の範囲にとどまる。
