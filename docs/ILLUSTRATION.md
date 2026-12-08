# 《小鸡下蛋》H5 插画与动画

插画由内置 ImageGen 生成。风格采用手绘水粉绘本，画面中的账务信息、按钮和文字由页面渲染。原始场景缩放为 WebP，透明小鸡和收益蛋保留 alpha，三联人物图裁成独立头像。最终素材随仓库保存于 [`src/demo/art`](../src/demo/art)。

| 场景与素材 | 动作及触发 | 降动效状态 |
| --- | --- | --- |
| [小院](../src/demo/art/week-yard.webp)、[草窝](../src/demo/art/week-straw.webp)、[木牌](../src/demo/art/week-sign.webp)、`chick.webp` | 底画、草窝、木牌和小鸡分别定位。小鸡在买下时跳起、换货时探头、铺草时入窝，立牌、来客完成和合上图册时振翅。 | 保留已布置图层及结果文字。 |
| `market-stall-*.webp` | 小鸡赶集从第一件货开始，买下或换一件时下一件商品轻微上移并淡入。收摊后可逐件看回小票。 | 保留静态货品、购买确认、余额与小票，减少动效由系统或设置控制。 |
| [田园首页](../src/demo/art/pastoral-hero.webp) | 首页插图渐显，图层为不同宽度单独裁切。 | 同一画面静态显示，试玩按钮可直接操作。 |
| [集市与耳机](../src/demo/art/pastoral-market.webp)、[试用](../src/demo/art/pastoral-trial.webp)、[拼单](../src/demo/art/pastoral-group.webp) | 进入商品页、标记条款、打开纸质小票、重选时给出各自的状态反馈。 | 保留构图、条款选中态、扣款日历和小票内容。 |
| `map.webp`、`chick.webp` | 新开、提交选择、结算或重生后，小鸡沿路径移向当前节点，笔记和金额即时更新。 | 小鸡直接处于当前节点，按钮、日期和金额照常可查。 |
| `coop.webp`、`chick.webp` | 确认演练分配或已核实留存后，小鸡俯身或轻跳。鸡舍按核实留存展示空、已留、半程、达成。 | 保留当前状态、目标进度及金额文字。 |
| `coop.webp`、`egg.webp`、`chick.webp` | 模拟蛋落入窝中，选择孵化后分开的蛋壳和小鸡依次出现。真实鸡舍按已核实的到账或再投入出反馈，可只读回放。 | 按实际状态展示蛋或小鸡。账务回执按原编号查询。 |
| `father.webp`、`mother.webp`、`weasel.webp` | 老丈人和丈母娘只在已支持的角色节点出现。黄鼠狼用于标记过的可选消费。 | 同一份对白和判断结果可读。 |
| `care.webp` | 夜间暖灯始终静态，照护入口可直接打开。 | 保持同一画面和可用入口。 |

试玩通过浏览器本地偏好及系统设置关闭动效。真实工作台共用同一设备偏好。匿名试玩的公开图像纳入离线资源名单，个人账务响应不进入静态缓存。

游戏音效默认关闭。玩家开启后，选择、重生、孵化和获得印章时可听到原创的短提示音。进照护场景立即停声，照护既无通关声也无失败声。刷新、离线读档和打开旧局不播音。

## 内置生图的实际提示词

### 首周小院

内置 ImageGen 以水粉棉纸和暖砂、苔绿为主色。底画取木廊、茶山和开放的院地，给前景留下布置空间。另一幅透明图画扁椭圆草窝和单脚木牌，逐件裁切为带透明通道的 WebP。小鸡沿用原水粉剪影。游戏音效按买下、换货、铺窝、立牌、来客和图册分别合成短音色。

### 小鸡赶集货品图

内置 ImageGen 生成 3 列 2 行的原创干刷水粉静物图。使用暖浅棉纸、苔绿和陶土色，每格单独构图，物品保留四周留白。由左到右依次画青梅气泡饮、木刻小鸡印章、藤编野餐篮、陶土花盆、柿子桂花酱和小灯笼。画面统一暖光并保留颜料纹理，价格与操作提示在游戏界面实时生成。将图集逐格裁切为 512 × 512 的 WebP，并随本机公共游戏缓存安装。

### 田埂小集新增插画

四张图以 ImageGen 内置工具生成，再压缩成游戏使用的 WebP。主要构图提示如下。

- 田园首页取早晨茶山、柿子树与红巾小鸡。使用干刷手绘水粉、暖色棉纸和青绿丘陵。把建筑和小鸡放在右侧，左侧保留供网页标题用的浅天空。
- 集市和耳机取条纹棚布、木摊、耳机、包裹和小鸡。使用浅麦色、苔绿与赭色，重要物品在中部，适合宽横裁切。
- 剪辑试用取窗台、小鸡、无标摄影机和影片接触印样。用斜入窗光强调小鸡和摄影机，保持主要道具位于可裁切范围。
- 家庭拼单取暖橙色餐盒、包裹、柳编餐具和小鸡。水粉棚布和打包台延续集市配色，主要物品位于画面中间。

四张图均以无文字、金额、界面及水印的原画交付。

### 旧版开场村落

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: illustration-story. Production asset: wide game welcome illustration, 3:2 landscape with all the important artwork in the central 60% of the image height. A single iconic round golden chick with two small red-orange points on its comb, tiny dark eyes, golden cheeks, orange beak and a lightweight forest-green neckerchief runs toward a stone footpath in a tiny Chinese-inspired village of jade roofs and little persimmon trees. It holds no money. Side profile facing right, big character slightly left of center, cream clouds, soft jade terraces and a red-roof market on a distant hillside, sun on the ground, detailed wildflower shadows. Important chick within x=35–59% and y=30–70% for responsive crop. Strong illustration hierarchy and generous breathing room, gently lively, hand-painted full bleed.

### 发薪地图

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: illustration-story. Production asset: a horizontal village route backdrop for a playable salary-day map, wide 3:2 landscape prepared for a wide about 3:1 center crop. A single connected pale earthen path crosses from far left to far right across the lower-middle of the image, gentle curve, a visually clear continuous foreground surface for an animated tiny chick walking left to right. Four recognizable landmark silhouettes across x=13%, x=36%, x=62%, x=85% respectively, cozy home with sunrise, a jade-roof post office with empty wooden sign, a small red awning village market, a red flag overlooking the terraced hills. Keep all four recognizable landmarks and the route between 33% and 72% of image height so mobile and desktop crops work. Paint delicate red fruit and flowering weeds, soft green hills behind, tiny stepping stones, rich detailed composition, gentle early light. No chick or characters in the scene because game sprites will be laid on top. No text or controls.

### 愿望鸡舍

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: illustration-story. Production asset: wide wish-coop and hatching stage backdrop, 3:2 landscape with key content inside the central 60% height. An inviting miniature courtyard tucked into an old honey-colored timber coop, cream straw scattered on the ground, farmers' low wooden fence, green leaves and tiny meadow flowers, framed by a warm open-sided shed. A woven hollow nest near x=65% and y=58% but leave its interior empty for the game to place eggs. Make the lower central area broad and unobstructed, room for a tiny chick to feed left of the nest. Warm late afternoon, the soft layered textures of a high-end hand-illustrated game, earthy terracotta and moss green. Empty scene, no eggs, chicks, faces, signs, text or UI.

### 夜间照护

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: illustration-story. Production asset: a calm nighttime urgent-care interlude in a family game, 3:2 landscape prepared for a wide middle crop. Peaceful traditional neighborhood clinic entrance on a short stone path with a small welcoming amber lantern and one window lit from inside. No emergency symbols, no words, no people, no animals, no threat, no dramatic gestures. Blue-green indigo night shadows, sparse glimmering warm porch light, layered gentle hills and a tiny moon, restful, tactful, useful orientation rather than fantasy horror. House and path in the middle 55% width and height for responsive crop.

### 小鸡透明素材

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: stylized-concept. Production asset: a single character cutout for game animation, genuinely transparent background including between legs, no setting and no large unwanted shadow. A charming round buttery-golden baby chicken facing right in 3/4 profile, full body including both little orange feet, compact rounded silhouette, small warm red-orange two-point comb, bright tiny dark eye with a small white highlight, orange beak, two golden cheeks, tiny forest-green cloth neckerchief, a readable rounded wing, fluffy contour in confident earthy line and softly textured gouache. Centered with transparent padding on all sides, no fur outside silhouette, professionally polished. One character, no eggs, no extra drawings, no base platform. Clean alpha.

### 三位角色图集

Art direction for the same original cozy Chinese family budgeting game, 《小鸡下蛋》. Premium hand-painted gouache picture book meets hand-crafted game background, fine paper grain, rounded forms, luminous honey amber, warm cream, muted woodland jade, persimmon-red highlights, rich dark-olive ink shadows, adult-friendly warmth. Clearly composed silhouettes, painterly layered depth, no derivative IP. No text, no letters, no numerals, no logos, no watermarks, no UI. Use case: stylized-concept. Production asset: three individually separated transparent game portrait sprites laid out in one 3:2 sheet. One row of exactly three centered head-and-shoulders portraits, evenly spaced, each wholly in its own 1/3 wide column, with large fully transparent gutters and transparent area above and below. Left third: elderly Chinese father-in-law, round spectacles, gray hair side part, jade-green vest, alert eyes and an oversized small red pencil he lifts beside his face, kindly strict. Middle third: elderly Chinese mother-in-law, gray bun, moss-orange shawl, open kind smile, holding a small blank ivory receipt pad beside her face, warmly talkative. Right third: sly but friendly anthropomorphic reddish-brown weasel with cream cheeks, upright ears and one small blank paper coupon, clearly distinct from fox, lighthearted. All three at similar readable scale, no frames, no shadows outside silhouettes, no scene, no text, no marks, no overlap, true transparent alpha.

### 收益蛋透明素材

Use case: stylized-concept. Production asset: a single transparent full-body egg game sprite for 《小鸡下蛋》, matching a premium cozy Chinese financial game in hand-painted textured gouache, honey amber and muted jade storybook world. Only one vertical oval warm-cream chicken egg with a subtly triangular natural silhouette, tinged gold along the lower edge, sparse soft nut-brown speckles, upper left warm reflected daylight. Simple and recognizable from tiny 37 pixels wide, natural shading, gorgeous subtle brush texture like paint on paper. Isolated clean edge on truly transparent background, blank background alpha, no nest, no cracks, no text, no objects, no ground, no outer shadow, no frame, centered with narrow transparent padding.

### 15 万开局的三张主场景

使用内置 ImageGen 按三个独立提示词生成。共同提示为横版 3:2、手绘不透明水粉、浅奶油色、苔绿与暖木色，主体落在中央以适配手机横向裁切，画面无文字、商标、水印或界面。

- [主厨双人晚餐](../src/demo/art/ritual-dinner.webp)采用乡间餐厅的双人餐桌、两套陶瓷餐盘及一盏暖灯，重点表现被认真招待的一晚。
- [精品私教会馆](../src/demo/art/ritual-training.webp)采用山间晨光、木地板、长凳、哑铃和垫子，重点表现可重复进入的日常训练环境。
- [亲子成长中心](../src/demo/art/ritual-family.webp)采用软边积木、低书架、编织地毯和一对专心搭积木的家长与幼儿，重点表现共同注意的时刻。

首问前遮罩和小鸡跳入均为短动效。模拟账本返回初始到账回执后才播落币和纸钞，静音及减少动效时保留宣言和账本。三张插画与其他公共游戏外壳一起进入离线缓存。
